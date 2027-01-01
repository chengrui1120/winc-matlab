'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {stage,overlay,parseBlock}=require('../plugins/matlab/drafts.cjs');

const req = (text,extra={})=>({
  name:'A',row:2,col:3,slice:1,expectedSize:'8×9×2×3',expectedClass:'double',text,...extra
});
function page(extra={}) {
  return {name:'A',path:'',row:3,col:4,slice:1,size:'8×9×2×3',class:'double',
    data:[['a','b','c'],['d','e','f']],raw:[['A','B','C'],['D','E','F']],...extra};
}
const clean = [[false,false,false],[false,false,false]];

test('paste accepts mixed line endings, a single final newline and per-line separators',()=>{
  assert.deepEqual(parseBlock('  1  2\r\n 3 \t 4 \r5   6\n'),[['1','2'],['3','4'],['5','6']]);
  assert.deepEqual(parseBlock('  1 2  \t 3 \r'),[['1 2','3']]);
  assert.deepEqual(parseBlock(' +.1e2   2. \n3.0  4 '),[['+.1e2','2.'],['3.0','4']]);
  for (const bad of ['',null,123,' ','\n','1\n\n','1\r\n\r\n2','2\t','\t2','1\t\t2','1\t  \t2','1\n2 3'])
    assert.throws(()=>parseBlock(bad));
});

test('per-paste limits match splitBlock',()=>{
  assert.deepEqual(parseBlock(' '.repeat(9999)+'1'),[['1']]);
  assert.throws(()=>parseBlock(' '.repeat(10000)+'1'),/10000/);
  assert.equal(parseBlock('1\n'.repeat(4096)).length,4096);
  assert.equal(parseBlock('1 '.repeat(4096))[0].length,4096);
  assert.throws(()=>parseBlock('1\n'.repeat(4097)),/4096/);
  assert.throws(()=>parseBlock('1 '.repeat(4097)),/4096/);
  assert.throws(()=>parseBlock(('1 '.repeat(65)+'\n').repeat(64)),/4096/);
});

test('fileBatch contains only original one-based requests, without UI or parsed fields',()=>{
  const edits=[];
  const original=req('+1.0e3\t-Inf\r\nNaN\t.5\r\n',{slice:6});
  const input={...original,ui:{selected:true},rows:[['discard']]};
  assert.deepEqual(stage(edits,input),{rows:2,cols:2});
  input.text='0';
  assert.deepEqual(JSON.parse(JSON.stringify(edits)),[original]);
  const exact='18446744073709551615';
  stage(edits,req(exact,{name:'B',expectedClass:'uint64',row:3,col:4}));
  const result=overlay(page({name:'B',class:'uint64'}),JSON.parse(JSON.stringify(edits)));
  assert.equal(result.data[0][0],exact);
  assert.equal(result.raw[0][0],exact);
});

test('invalid coordinates, sizes and values do not append partial changes',()=>{
  const edits=[];
  for (const invalid of [{row:0},{row:8},{row:1.5},{col:-1},{col:9},{slice:0},{slice:7},
    {slice:'1'},{expectedSize:'8×0'},{expectedSize:''},{expectedClass:''},{name:''}])
    assert.throws(()=>stage(edits,req('1 2\n3 4',invalid)));
  for (const bad of ['1+2','[1 2]','1;quit','1,2','Inf()','2ii','1 2\n3 disp(4)'])
    assert.throws(()=>stage(edits,req(bad)));
  assert.deepEqual(edits,[]);
  assert.deepEqual(stage(edits,req('1 2\n3 4',{row:7,col:8,slice:6})),{rows:2,cols:2});
});

test('later edits win across page boundaries while preserving unrelated raw values',()=>{
  const edits=[];
  stage(edits,req('1 2 3\n4 5 6\n7 8 9'));
  stage(edits,req('20',{row:3,col:5}));
  stage(edits,req('30 31\n32 33',{row:4,col:6}));
  const model=page();
  assert.equal(overlay(model,edits),model);
  assert.deepEqual(model.data,[['5','20','c'],['8','9','30']]);
  assert.deepEqual(model.raw,[['5','20','C'],['8','9','30']]);
  assert.deepEqual(model.dirty,[[true,true,false],[true,true,true]]);
  const next=overlay(page({row:5,col:7}),edits);
  assert.deepEqual(next.data,[['33','b','c'],['d','e','f']]);
  assert.deepEqual(next.dirty,[[true,false,false],[false,false,false]]);
  assert.deepEqual(overlay(page({row:7,col:7}),edits).dirty,clean);
});

test('only matching variables and slices are overlaid without a known column mapping',()=>{
  const edits=[];
  stage(edits,req('1',{row:3,col:4}));
  stage(edits,req('2',{row:3,col:4,slice:3}));
  stage(edits,req('3',{row:3,col:4,name:'T',expectedSize:'8×9',expectedClass:'table'}));
  assert.equal(overlay(page(),edits).data[0][0],'1');
  assert.equal(overlay(page({slice:3}),edits).data[0][0],'2');
  assert.equal(overlay(page({name:'T',class:'table',size:'8×9'}),edits).data[0][0],'3');
  for (const extra of [{name:'B'},{slice:2},{name:'T',path:'.Score',size:'8×1'}]) {
    const model=page(extra);
    overlay(model,edits);
    assert.deepEqual(model,{...page(extra),dirty:clean});
  }
  assert.deepEqual(overlay(page({data:[],raw:[]}),[]).dirty,[]);
});

test('literal TSV keeps spaces and empty cells without shifting columns',()=>{
  const text='  alpha beta \t2027-01-01 12:00\r\n甲  乙\t  007  \r';
  const values=[['  alpha beta ','2027-01-01 12:00'],['甲  乙','  007  ']];
  assert.deepEqual(parseBlock(text,true),values);
  assert.deepEqual(parseBlock('1  2',true),[['1  2']]);
  assert.deepEqual(parseBlock('',true),[['']]);
  assert.deepEqual(parseBlock('a\n\n',true),[['a'],['']]);
  assert.deepEqual(parseBlock('\r\n',true),[['']]);
  assert.deepEqual(parseBlock('\r\n\r\n',true),[[''],['']]);
  assert.deepEqual(parseBlock('甲\r\n\r\n',true),[['甲'],['']]);
  assert.deepEqual(parseBlock('a\t\tb\r\n\t \t\r\n',true),[['a','','b'],['',' ','']]);
  for (const bad of ['a\tb\nc','\n\ttext',null,42]) assert.throws(()=>parseBlock(bad,true));
  assert.throws(()=>parseBlock('x\n'.repeat(4097),true),/4096/);
  assert.throws(()=>parseBlock('a'.repeat(10001),true),/10000/);
  const edits=[];
  const original=req(text,{row:3,col:4,path:'.sensor(12).raw[2]{4}',expectedClass:'string',literal:true});
  assert.deepEqual(stage(edits,{...original,extra:1}),{rows:2,cols:2});
  assert.deepEqual(edits,[original]);
  const result=overlay(page({class:'string',path:original.path}),JSON.parse(JSON.stringify(edits)));
  assert.deepEqual(result.data,[[...values[0],'c'],[...values[1],'f']]);
  assert.deepEqual(result.raw,[[...values[0],'C'],[...values[1],'F']]);
  assert.deepEqual(result.dirty,[[true,true,false],[true,true,false]]);
  stage(edits,{...original,text:'\t '});
  const empty=overlay(page({class:'string',path:original.path}),edits);
  assert.deepEqual(empty.data[0],['',' ','c']);
  assert.deepEqual(empty.raw[0],['',' ','C']);
  const chars=[];
  stage(chars,req(' ',{row:3,col:4,expectedClass:'char',literal:true}));
  assert.equal(overlay(page({class:'char'}),chars).data[0][0],' ');
});

test('numeric mode preserves logical and complex spelling without accepting expressions',()=>{
  const edits=[];
  const text='true FALSE -2i\n1e-2+3.14e+4j -i +.5-i';
  stage(edits,req(text,{row:3,col:4}));
  assert.deepEqual(overlay(page(),edits).data,[['true','FALSE','-2i'],['1e-2+3.14e+4j','-i','+.5-i']]);
  for (const bad of ['true+1','1+2+3i','1+-2i','complex(1,2)','false()','1j;quit','2*j'])
    assert.throws(()=>stage(edits,req(bad)));
  assert.equal(edits.length,1);
});

test('nested paths are tokenized and checked before accepting an edit',()=>{
  const edits=[];
  for (const path of [null,1,{},'.','field','..a','.a(0)','.a(-1)','[01]','{1,2}','(1:2)',
    '[]','{2]','[name]','.a*2','.x;quit','.a\n.b','{9007199254740992}','.x'.repeat(2049)])
    assert.throws(()=>stage(edits,req('1',{path})),/路径/);
  for (const literal of ['false',1,null]) assert.throws(()=>stage(edits,req('1',{literal})));
  assert.deepEqual(edits,[]);
  stage(edits,req('1',{path:'',literal:false}));
  assert.deepEqual(edits,[req('1')]);
});

test('sibling paths have independent shapes and revisions with ordered undo',()=>{
  const edits=[];
  const path='.sensor(1).raw';
  const other='.sensor(2).raw';
  const write=(text,extra)=>stage(edits,req(text,{row:3,col:4,path,...extra}));
  write('11');
  write('22',{path:other,expectedClass:'int32',expectedSize:'9×9'});
  write('33',{path:''});
  write('44');
  assert.equal(overlay(page({path}),edits).data[0][0],'44');
  assert.equal(overlay(page({path:other,class:'int32',size:'9×9'}),edits).data[0][0],'22');
  assert.equal(overlay(page(),edits).data[0][0],'33');
  assert.deepEqual(overlay(page({path:'.sensor(1).raw2'}),edits).dirty,clean);
  assert.throws(()=>write('55',{expectedClass:'int32'}),/大小或类型/);
  assert.throws(()=>overlay(page({path,size:'9×9'}),edits),/大小或类型/);
  edits.pop();
  assert.equal(overlay(page({path}),edits).data[0][0],'11');
});

test('table and direct column views share later changes, including paged and nested tables',()=>{
  for (const type of ['table','timetable']) {
    const edits=[];
    const parent=()=>page({path:'.T',class:type,size:'8×9',columns:['Notes','Score','带空格 列']});
    const column=field=>page({path:'.T'+field,col:1,size:'8×1',data:[['a'],['b']],raw:[['a'],['b']]});
    const parentEdit=req('two words\t21\t31\nother\t22\t32',{row:3,col:4,path:'.T',
      expectedSize:'8×9',expectedClass:type,literal:true});
    stage(edits,parentEdit,parent());
    assert.deepEqual(JSON.parse(JSON.stringify(edits)),[parentEdit],'No column metadata sent to MATLAB');
    assert.deepEqual(overlay(column('.Score'),edits).data,[['21'],['22']]);
    assert.deepEqual(overlay(column('[6]'),edits).data,[['31'],['32']]);
    assert.deepEqual(overlay(column('.Unknown'),edits).dirty,[[false],[false]]);
    const child={row:4,col:1,expectedSize:'8×1'};
    stage(edits,req('99',{...child,path:'.T.Score'}));
    stage(edits,req('77',{...child,path:'.T[6]'}));
    assert.deepEqual(overlay(parent(),edits).data,[['two words','21','31'],['other','99','77']]);
    assert.deepEqual(overlay(column('.Score'),edits).data,[['21'],['99']]);
    stage(edits,{...parentEdit,row:4,col:5,text:'100'},parent());
    assert.deepEqual(overlay(column('.Score'),edits).raw,[['21'],['100']]);
    assert.deepEqual(overlay(column('[6]'),edits).raw,[['31'],['77']]);
    assert.deepEqual(overlay({...column('.Score'),size:'8×2'},edits.slice(0,1)).dirty,[[false],[false]]);
  }
});

test('a dotted column label never aliases a deeper field with the same spelling',()=>{
  const edits=[];
  const parent=()=>page({name:'T',class:'table',size:'8×9',columns:['a.b','a','ab']});
  const column=path=>page({name:'T',path,col:1,size:'8×1',data:[['old']],raw:[['old']]});
  stage(edits,req('12',{name:'T',expectedSize:'8×9',expectedClass:'table',row:3,col:4}),parent());
  assert.deepEqual(overlay(column('[4]'),edits).data,[['12']]);
  assert.deepEqual(overlay(column('.a.b'),edits).dirty,[[false]]);
  stage(edits,req('100',{name:'T',row:3,col:1,path:'.a.b',expectedSize:'8×1'}));
  stage(edits,req('101',{name:'T',row:3,col:1,path:'.ab',expectedSize:'8×1'}));
  assert.deepEqual(overlay(parent(),edits).data[0],['12','b','101']);
});

test('scalar cell paths use MATLAB linear indices across page and slice boundaries',()=>{
  const edits=[];
  const parent=()=>page({class:'cell',path:'.samples',slice:2});
  const scalar=()=>page({path:'.samples{108}',class:'string',size:'1×1',row:1,col:1,
    data:[['old']],raw:[['old']]});
  // 108 = 8*9 + 4*8 + 4, or row 4, column 5, slice 2.
  const block=req('a\tb\nc\ttwo words',{row:3,col:4,slice:2,path:'.samples',expectedClass:'cell',literal:true});
  stage(edits,block);
  assert.deepEqual(overlay(scalar(),edits).raw,[['two words']]);
  assert.deepEqual(overlay({...scalar(),path:'.samples{36}'},edits).dirty,[[false]]);
  assert.deepEqual(overlay({...scalar(),size:'1×2'},edits).dirty,[[false]]);
  stage(edits,req('new text',{row:1,col:1,path:'.samples{108}',literal:true,expectedSize:'1×1',expectedClass:'string'}));
  assert.deepEqual(overlay(parent(),edits).data,[['a','b','c'],['c','new text','f']]);
  assert.deepEqual(overlay({...parent(),slice:1},edits).dirty,clean);
  assert.deepEqual(overlay(scalar(),edits).data,[['new text']]);
  stage(edits,{...block,text:'last',row:4,col:5});
  assert.deepEqual(overlay(scalar(),edits).data,[['last']]);
  const siblings=[];
  stage(siblings,req('33',{row:1,col:1,path:'.samples{108}.field',expectedSize:'1×1'}));
  stage(siblings,req('44',{row:1,col:1,path:'.samples{107}',expectedSize:'3×4'}));
  assert.deepEqual(overlay(parent(),siblings).dirty,clean);
});

test('a longer char row can be opened and edited again without replaying an outdated parent value',()=>{
  const edits=[];
  const child=(n,text)=>req(text,{row:1,col:n,expectedSize:'1×'+n,expectedClass:'char',path:'{1}',literal:true});
  const parent=req('Hello',{row:1,col:1,expectedSize:'1×1',expectedClass:'cell',literal:true});
  stage(edits,child(2,'x'));
  stage(edits,parent);
  const row=page({path:'{1}',size:'1×5',class:'char',row:1,col:1,data:[Array.from('Hello')],raw:[Array.from('Hello')]});
  assert.throws(()=>stage(edits,child(5,'!'),row),/大小或类型/);
  row.editsApplied=true;
  stage(edits,child(5,'!'),row);
  assert.deepEqual(overlay(row,edits,2).raw,[Array.from('Hell!')]);
  const box=page({size:'1×1',class:'cell',row:1,col:1,data:[['Hell!']],raw:[['Hell!']],editsApplied:true});
  assert.deepEqual(overlay(box,edits,3).raw,[['Hell!']]);
  assert.deepEqual(box.dirty,[[true]]);
});

test('changes to size or class are rejected before modifying any visible cell',()=>{
  const edits=[];
  stage(edits,req('1',{row:3,col:4}));
  for (const mismatch of [{expectedSize:'9×9×2×3'},{expectedClass:'single'}]) {
    const stale=req('2',{...mismatch,slice:2});
    assert.throws(()=>stage(edits,stale),/大小或类型/);
    assert.equal(edits.length,1);
    const model=page();
    assert.throws(()=>overlay(model,[...edits,stale]),/大小或类型/);
    assert.deepEqual(model,page());
  }
});

test('batch limits permit hundreds of edits and cap total text and operation count',()=>{
  const edits=[];
  for (let i=0;i<1024;i++) stage(edits,req(String(i),{row:3,col:4}));
  assert.equal(overlay(page(),edits).data[0][0],'1023');
  assert.throws(()=>stage(edits,req('1')),/1024/);
  assert.equal(edits.length,1024);
  const large=[];
  for (let i=0;i<100;i++) stage(large,req(' '.repeat(9999)+'1'));
  assert.throws(()=>stage(large,req('2')),/1000000/);
  assert.equal(large.length,100);
  assert.ok(Buffer.byteLength(JSON.stringify({op:'fileBatch',edits:large}))<64*1024*1024);
});
