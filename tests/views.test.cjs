'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {render} = require('../plugins/matlab/views.cjs');
const desk = require('../plugins/matlab/desk.cjs');
const flatten = nodes => nodes.flatMap(n=>[n,...flatten(n.children||[])]);
const find = (nodes,id) => nodes.find(n=>n.id===id);
const longName = 'var'+'x'.repeat(150);
const sample = {name:longName, class:'double',size:'3×4',value:'[3×4 double]',bytes:96};
const A = {...sample,name:'A'};
const figPath = 'fixtures/plot.fig';
const columns = ['Name','Size','Class','Bytes','Value'];
const fields = ['Field','Size','Class','Value'];
const clean = row => row.children.flatMap(n=>n.spans).map(span=>span.text.trim());
function assertPrompt(nodes,output,command='') {
  const log=find(nodes,'log');
  const prompt=find(nodes,'command');
  assert.equal(log.type,'box');
  assert.equal(log.style,'card');
  assert.equal(log.click,true);
  assert.equal(log.children.length,output ? 2 : 1);
  if (output) {
    const transcript=log.children[0];
    assert.ok(transcript.type==='text' && transcript.mono);
    assert.equal(transcript.spans.map(s=>s.text??s).join(''),output);
  }
  assert.equal(log.children.at(-1),prompt,'Prompt must follow output inside the same card');
  assert.equal(prompt.type,'input');
  assert.equal(prompt.label,'>>');
  assert.equal(prompt.value,command);
  assert.ok(prompt.multiline && !prompt.disabled && !prompt.placeholder);
  assert.equal(prompt.submit,'enter');
  assert.deepEqual(prompt.keys||[],command.includes('\n') ? ['escape'] : ['up','down','tab','shift+tab','escape']);
  assert.ok(!find(nodes,'exec'));
}
function assertRecord(nodes,id,text,width,header,page) {
  const target = find(nodes,id);
  assert.equal(target?.type,'box',id+' should be a full clickable row');
  assert.equal(target.click,true);
  const first = target.children[0];
  assert.equal(first.type,'text');
  assert.equal(first.spans[0].text.trim(),text[0]);
  if (width>=510) {
    assert.equal(target.direction,'row');
    assert.ok(target.children.every(n=>n.type==='text'));
    assert.deepEqual(clean(target),text);
    const labels = nodes.find(n=>n.type==='box' && n.direction==='row' && n.style==='surface'
      && n.children[0]?.spans?.[0]?.text.trim()===header[0]);
    assert.ok(labels,'Missing header for '+id);
    assert.deepEqual(clean(labels),header);
    const groups = target.children.map(n=>n.spans.length);
    assert.deepEqual(labels.children.map(n=>n.spans.length),groups,'Headers and rows must share column groups');
    if (page==='results' && header===columns) {
      if (width>=830) assert.deepEqual(groups,[1,1,1,1,1]);
      else if (width>=680) assert.deepEqual(groups,[1,2,1,1]);
      else assert.equal(groups.length,3);
    }
  } else {
    const content = target.children.flatMap(n=>n.spans?.map(s=>s.text ?? s) ?? [n.text]).join(' ');
    for (const value of text) assert.ok(content.includes(value),'Missing compact row value '+value);
  }
}

test('workspace rows, FIG prompts, inline console and split panes at different widths',()=>{
  for (const width of [300,520,680,804,815,830,1100]) for (const page of ['workspace','lab','console','mat','results','fig']) {
    for (const ready of [false,true]) {
      const file = page==='mat'?'fixtures/test.mat':null;
      const state = {vars:ready?[sample,A]:[], engine:{state:'ready',release:'mock'}, log:'x'.repeat(28000),
        message:'workspace message'};
      const v = {width,height:900,page,file,offset:0,fields:{},trusted:ready,vars:ready?[sample,A]:[]};
      if (page==='fig') v.figPath=figPath;
      const view = render(v,state);
      const nodes = flatten(view);
      const ids = nodes.map(n=>n.id).filter(Boolean);
      assert.equal(ids.length,new Set(ids).size, 'duplicate control ID in '+page);
      assert.ok(ids.every(id=>id.length<=128));
      if (['lab','console','results'].includes(page)) {
        assert.equal(ids.filter(id=>id==='command').length,1);
        assertPrompt(nodes,state.log);
        assert.ok(!find(nodes,'running'));
        const empty=flatten(render(v,{...state,log:''}));
        assertPrompt(empty,'');
        const busy=flatten(render({...v,fields:{command:'next'}},{...state,busy:'运行中…'}));
        assertPrompt(busy,state.log,'next');
        assert.ok(find(busy,'running'));
      }
      if (file) {
        assert.ok(!nodes.some(n=>n.text==='workspace message'));
        assert.ok(nodes.some(n=>n.text===(ready?'2 个文件变量':'尚未读取')));
      }
      assert.ok(!nodes.some(n=>n.type==='image' || n.id==='figPane' || n.id==='outputToggle'));
      if (page==='results' || page==='lab') {
        const panes = view.filter(n=>n.grow);
        assert.deepEqual(panes.map(n=>n.id),['matPane','consolePane']);
        const upper=flatten(panes[0].children), lower=flatten(panes[1].children);
        for (const id of ['choose','more','zoomMat','refresh']) assert.ok(find(upper,id));
        if (ready) assert.ok(find(upper,'var:A'));
        for (const id of ['log','command','history','erase','stop']) assert.ok(find(lower,id));
        assert.equal(find(lower,'log').grow,true);
        const canvas=render({...v,fields:{command:'aa\nbb'}},{...state,canvas:true});
        assert.deepEqual(canvas.map(n=>n.id),['matPane','splitClip','consolePane']);
        assert.ok(find(flatten(canvas),'splitGrip'));
        assertPrompt(flatten(canvas),state.log,'aa\nbb');
        assert.equal(find(flatten(canvas),'log').anchor,'end');
      }
      if (page==='fig') {
        assert.ok(find(nodes,'figTrust'));
        assert.ok(nodes.some(n=>n.text===figPath));
        assert.equal(nodes.filter(n=>n.type==='button').length,1);
      }
      if (!ready || page==='fig' || page==='console') continue;
      assert.equal(v.names[0],longName);
      assert.equal(find(nodes,'varid:0')?.click,true);
      assertRecord(nodes,'var:A',['A','3×4','double','96','[3×4 double]'],width,columns,page);
      v.data = {class:'struct',name:'data',size:'1×1',path:'',links:[['.sensor','','','']],
        columns:['Field','Value','Size','Class'],data:[['sensor','[1×1 struct]','1×1','struct']]};
      const detail = flatten(render(v,state));
      assertRecord(detail,'link:0',['sensor','1×1','struct','[1×1 struct]'],width,fields,page);
      assert.equal(detail.filter(n=>n.id==='link:0').length,1,'No separate field button');
      Object.assign(v.data,{row:1,col:1,totalRows:5,totalCols:4,capacity:{rows:1,cols:2}});
      const firstPage=flatten(render(v,state));
      assert.ok(find(firstPage,'up')?.disabled && find(firstPage,'down')?.disabled===false);
      assert.ok(!find(firstPage,'right'),'All four field attributes already fit in a record');
      v.data.row=5;
      const lastPage=flatten(render(v,state));
      assert.ok(find(lastPage,'up')?.disabled===false && find(lastPage,'down')?.disabled);
      if (page==='results') {
        assert.ok(find(flatten(find(detail,'matPane').children),'link:0'));
        assert.ok(find(flatten(find(detail,'consolePane').children),'command'));
      }
    }
  }
});

test('draft summaries track undo, redo and sorting without affecting workspace values',()=>{
  // MAT rows should reflect the current file history, never the last disk value
  // or the same-named workspace variable. Sorting must ignore the dirty dot.
  for (const width of [300,680,850]) for (const page of ['results','mat']) {
    const scalar=Object.freeze({name:'peak',size:'1×1',class:'double',bytes:8,value:'1'});
    const other={...scalar,name:'peer',value:'2'};
    const vector={...scalar,name:'vec',size:'1×3',bytes:24,value:'[1 2 3]'};
    const nested={...scalar,name:'data',class:'struct',value:'[1×1 struct]'};
    const vars=Object.freeze([scalar,other,vector,nested,A]);
    const state={engine:{state:'ready'},vars:[scalar],canvas:true};
    const book={edits:[]};
    const v={page,width,height:900,file:'sample.mat',trusted:true,vars,fields:{},offset:0,last:'peak',book};
    const snapshot=()=>flatten(render(v,state));
    function check(name,value) {
      const row=find(snapshot(),'var:'+name);
      assert.equal(row.selected,name==='peak');
      assert.equal(row.children[0].spans[0].text,name);
      if (width<510) assert.equal(row.children.at(-1).text.split('   ·   ')[1],value);
      else assert.equal(clean(row).at(-1),value);
    }
    const edit=(x,text,path='')=>({name:x.name,expectedClass:x.class,expectedSize:x.size,
      row:1,col:1,slice:1,text,path});
    book.edits.push(edit(scalar,' 773\r\n'),edit(vector,'7\t8'),edit(A,'9'),edit(nested,'4','.field'));
    check('peak','● 773');
    check('vec','● [1×3 double]');
    check('A','● [3×4 double]');
    check('data','● [1×1 struct]');
    v.fields.filter='PE';
    v.order={key:'value',direction:1};
    snapshot();
    assert.deepEqual(v.names,['peer','peak']);
    book.edits.push(edit(scalar,'1'));
    check('peak','● 1');
    assert.deepEqual(v.names,['peak','peer']);
    const redo=book.edits.pop();
    check('peak','● 773');
    book.edits.push(redo);
    check('peak','● 1');
    if (page==='results') {
      const workspace=flatten(render({...v,file:null,book:null,savedMat:{file:v.file,book}},state));
      const row=find(workspace,'var:peak');
      assert.equal(width<510?row.children.at(-1).text:find(workspace,'quick:0').text,width<510?'8   ·   1':'1');
    }
    book.edits=[];
    v.fields.filter='';
    check('peak','1');
    check('vec','[1 2 3]');
    assert.ok(!find(snapshot(),'gridSave'));
  }
});

const detailState = {engine:{state:'ready',release:'mock'},vars:[A],log:'ok'};
const preview = {page:'results',file:'fixtures/test.mat',trusted:true,width:850,height:900,
  vars:[A],offset:0,fields:{},data:{name:'T',class:'table',size:'1×2',path:'',row:1,
    columns:['Group','Score'],data:[['甲','86']],links:[['.Group','.Score']]}};

test('nested breadcrumbs, overflow, compound table links and ancestor locations',()=>{
  const trail=['{4}','.sensor','.raw'];
  const data={...preview.data,name:'C',class:'double',path:trail.join(''),size:'3×4'};
  for (const page of ['results','lab','mat','workspace']) {
    const nodes=flatten(render({...preview,trail,data,page},detailState));
    const path=find(nodes,'breadcrumbs');
    assert.equal(path.type,'text');
    assert.ok(!path.mono);
    assert.deepEqual(path.spans.filter(x=>x.link).map(x=>[x.text.trim(),x.link]),[
      ['变量','crumb:list'],['C','crumb:0'],['{4}','crumb:1'],['sensor','crumb:2'],['raw','crumb:3']
    ]);
    assert.equal(path.spans.filter(x=>x.bold).map(x=>x.text).join(''),'raw');
    assert.ok(!find(nodes,'back'));
    assert.ok(path.spans.at(-1).text.includes('3×4 double'));
  }
  const deep=Array(90).fill('.deep').concat('.raw');
  const view=flatten(render({...preview,width:320,trail:deep,data:{...data,path:deep.join('')}},detailState));
  const parts=find(view,'breadcrumbs').spans.filter(x=>x.link);
  assert.deepEqual(parts.slice(0,3).map(s=>s.link),['crumb:list','crumb:0','crumb:more']);
  assert.equal(parts.at(-1).link,'crumb:91');
  assert.equal(parts.at(-1).text,'raw');
  assert.ok(parts.length<10);
  const parent={row:4,col:1,slice:2};
  for (const field of ['.values','[3]']) {
    const child=desk.child({data:{...data,row:7,col:3,slice:1,parent},trail:['{4}']},field+'{12}');
    assert.deepEqual(child.trail,['{4}',field,'{12}']);
    const nested={data:{...data,...child.at},trail:child.trail};
    assert.equal(desk.ancestor(nested,2).at.row,12);
    assert.equal(desk.ancestor(nested,1).at.col,3);
    assert.equal(desk.ancestor(nested,0).at,parent);
    for (const bad of [-1,4,1.5,'1',NaN]) assert.equal(desk.ancestor(nested,bad),null);
  }
});

function renderDetail(v) {
  const nodes = flatten(render(v,detailState));
  const ids = nodes.map(n=>n.id).filter(Boolean);
  assert.equal(new Set(ids).size,ids.length);
  for (const id of ['zoomMat','choose','base','loadOne','more'])
    assert.ok(find(nodes,id),'Missing MAT detail action '+id);
  assert.equal(find(nodes,'link:0').text,'查看 Group 列');
  assert.equal(find(nodes,'link:1').text,'查看 Score 列');
  const grid = nodes.find(n=>n.type==='table');
  assert.deepEqual(grid.head[0].map(s=>s.trim()),['#','Group','Score']);
  assert.deepEqual(grid.body[0].slice(1),['甲','86']);
  for (const id of ['consolePane','command','erase','history','log']) assert.equal(!!find(nodes,id),!v.zoom);
  assert.ok(!find(nodes,'edit') && !find(nodes,'cell'),'Fallback MAT table remains read-only');
  if (!v.zoom) assertPrompt(nodes,detailState.log);
  return grid.head[0][1].length;
}

test('read-only MAT fallback and zoom preserve controls and table headers',()=>{
  assert.ok(renderDetail({...preview,zoom:'mat'})>renderDetail(preview));
  renderDetail({...preview,width:320});
});

test('command prompts and errors keep their formatting across transcript lines',()=>{
  const error='测试错误';
  const output='>> disp(123)\n   123\n\n>> error("测试错误")\n'+error;
  const prompts=['>> disp(123)','>> error("测试错误")'].map(t=>({start:output.indexOf(t),end:output.indexOf(t)+t.length}));
  const log=find(flatten(render(preview,{...detailState,log:output,error,prompts})),'log').children[0];
  assert.equal(log.spans.map(s=>s.text??s).join(''),output);
  assert.deepEqual(log.spans.filter(s=>s.bold===true).map(s=>s.text),['>> disp(123)','>> error("测试错误")']);
  assert.equal(log.spans.at(-1).fg,'ansi:red');
  const multiline='>> a=1;\ndisp(a)';
  const multi=find(flatten(render(preview,{...detailState,log:multiline+'\n>> plain text',
    prompts:[{start:0,end:multiline.length}]})),'log').children[0];
  assert.equal(multi.spans[0].text,multiline);
  assert.equal(multi.spans[1],'\n>> plain text');
});
