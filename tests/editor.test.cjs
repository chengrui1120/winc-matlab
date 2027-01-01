'use strict';
// Verify the requests sent to MATLAB without starting it or reading a script.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {program} = require('../plugins/matlab/editor.cjs');

const file = path.join(__dirname,'fixtures','example.m');
const context = {path:file,target:'editor'};
const point = (line,column=1)=>({line,column});
const document = (text,...selections)=>({path:file,text,selections,modified:true});

test('run follows the script directory only when enabled and requires a saved editor',()=>{
  const doc = document('A = 1;');
  assert.throws(()=>program('run',context,doc,true),/Ctrl\+S/);
  doc.modified=false;
  assert.deepEqual(program('run',context,doc,true),{op:'run',file,cwd:path.dirname(file)});
  assert.equal(program('run',context,doc,false).cwd,undefined);
  assert.throws(()=>program('run',context,{...doc,path:file+'.m'},true),/活动文件已更改/);
});

test('reject remote files, non-scripts and empty selections',()=>{
  const doc = document('x=1;');
  for (const change of [{remote:true},{path:file+'at'},{path:'relative.m'}]) {
    assert.throws(()=>program('run',{...context,...change},doc,true),/本地 MATLAB 脚本/);
  }
  assert.throws(()=>program('selection',context,doc,false),/选中/);
});

test('Unicode columns and disjoint selections are read from the unsaved buffer',()=>{
  const prefix = "disp('🧪测试'); ";
  const first = Array.from(prefix).length+1;
  const doc = document(prefix+'x=1; skipped;\r\ny=x+2;\r\nz=y+3; skipped;',
    {start:point(1,first),end:point(1,first+4)},
    {start:point(2),end:point(3,7)});
  assert.deepEqual(program('selection',context,doc,true),
    {op:'eval',code:'x=1;\ny=x+2;\nz=y+3;',cwd:path.dirname(file)});
});

test('section boundaries respect the active selection end and nested block comments',()=>{
  const section=['%% 计算','%{','%{','%% 注释','%}','%}','x=1;'];
  const doc=document(['%% 开始','a=1;',...section,'%% 下一节','b=2;'].join('\r\n'),
    {start:point(3),end:point(10)});
  assert.equal(program('section',context,doc,false).code,'%% 下一节\nb=2;');
  doc.selections[0].reversed=true;
  assert.equal(program('section',context,doc,false).code,section.join('\n'));
});
