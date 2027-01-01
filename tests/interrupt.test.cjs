'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {render} = require('../plugins/matlab/views.cjs');

const flatten = nodes => nodes.flatMap(n=>[n,...flatten(n.children || [])]);

for (const mode of ['engine','batch']) {
  for (const phase of ['running','input','idle']) {
    const executing=phase!=='idle';
    const question=phase==='input' ? {prompt:'n = '} : null;
    const expected=question || (executing && mode==='engine') ? 'interrupt' : 'stop';
    test(`${mode} ${phase}: every pane offers exactly one ${expected} action`,()=>{
      const state={engine:{state:'ready',mode},vars:[],canvas:true,executing,question,
        busy:executing?'运行中…':''};
      for (const page of ['workspace','mat','lab','results','console']) {
        const view={page,width:page==='workspace'?320:800,height:900,fields:{},offset:0,vars:[],
          file:page==='mat'?'fixtures/test.mat':null,trusted:true};
        const ids=flatten(render(view,state)).map(n=>n.id).filter(Boolean);
        assert.equal(new Set(ids).size,ids.length,'duplicate control ID in '+page);
        assert.deepEqual(ids.filter(id=>id==='interrupt' || id==='stop'),[expected],page);
      }
    });
  }
}
