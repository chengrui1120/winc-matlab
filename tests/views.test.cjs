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

// Exercise the real click and file handlers without MATLAB, disk or user drafts.
function matFixture() {
  const main=require.resolve('../plugins/matlab/main.cjs');
  const load=require('node:module').createRequire(main);
  const source=require('node:fs').readFileSync(main,'utf8');
  const start=require('node:vm').compileFunction(source+'\nreturn {click,receive,pages,state};',['require','process'],{filename:main});
  const writes=[],replies=[],dirty=[];
  const recovery={createRecovery:()=>({save:(file,version,edits)=>writes.push(edits.length)})};
  let version='v1';
  const matfile={stamp:()=>version,commit:async(file,expected,update)=>{
    assert.equal(expected,version);
    const result=await update('scratch.mat');
    version='v2';
    return {...result,version};
  }};
  const stdout={on(){},write(buf){
    const msg=JSON.parse(buf.subarray(buf.indexOf('\r\n\r\n')+4));
    if ('result' in msg) replies.push(msg.result);
    if (msg.method==='winc/setDirty') dirty.push(msg.params);
  }};
  const handlers=start(id=>id==='./recovery.cjs'?recovery:id==='./matfile.cjs'?matfile:load(id),{stdin:{on(){}},stdout});
  return {...handlers,writes,replies,dirty};
}

test('a standalone MAT conflict allows discarding an old draft only after confirmation',async()=>{
  const state={engine:{state:'off'},vars:[]};
  const file=require('node:path').resolve('fixtures/conflict.mat');
  const v={page:'mat',tab:1,width:320,file,boundFile:file,trusted:false,fields:{},vars:[]};
  const snapshot=()=>flatten(render(v,state));
  assert.ok(!find(snapshot(),'gridDiscard'));
  const book=v.book={version:'old',edits:[{name:'A',text:'12'}],redo:[]};
    state.error='文件已在外部更改，旧草稿未写入。请先核对修改。';
    assert.equal(snapshot().filter(n=>n.text?.includes('旧草稿未写入')).length,1);
  assert.ok(find(snapshot(),'gridDiscard'),'An untrusted standalone page has no More menu');
  assert.ok(!find(snapshot(),'gridSave'));

  const {click,writes}=matFixture();
  await click(v,'gridDiscard');
  assert.ok(find(snapshot(),'confirm') && find(snapshot(),'cancel'));
  await click(v,'cancel');
  assert.equal(book.edits.length,1);
  assert.deepEqual(writes,[]);
  await click(v,'gridDiscard');
  await click(v,'confirm');
  assert.deepEqual(writes,[0]);
  assert.ok(find(snapshot(),'trust') && !find(snapshot(),'gridDiscard'));
    assert.ok(!snapshot().some(n=>n.text?.includes('旧草稿未写入')));
});

function openEditedMat() {
  const fixture=matFixture();
  const {pages,state}=fixture;
  const file=require('node:path').resolve('fixtures/test.mat');
  const data={name:'A',class:'double',size:'2×1',row:1,col:1,slice:1,slices:1,gridReady:true,
    data:[['2'],['3']],raw:[['2'],['3']],links:[[''],['']],columns:['1'],editable:true,totalRows:2,totalCols:1};
  const edit={name:'A',row:1,col:1,slice:1,expectedSize:'2×1',expectedClass:'double',text:'2'};
  const book={key:file.toLowerCase(),version:'v1',file,edits:[edit],redo:[]};
  const page={page:'mat',tab:1};
  const v={...page,file,boundFile:file,trusted:'v1',book,width:850,height:500,data,fields:{gridValue:'33'},
    gridEditing:{r:1,c:0,data,file,version:'v1'},revision:1,trail:[],vars:[]};
  pages.set(page.tab,v);
  const requests=[];
  state.engine={state:'ready',request:async req=>{
    requests.push(req.op);
    if (req.op==='list') return {variables:[{...A,size:data.size}]};
    if (req.op==='page') return {...data,data:[['1'],['3']]};
    return {writtenRows:1,writtenCols:1,count:req.edits?.length};
  }};
  return {...fixture,v,page,file,requests};
}

test('closing a reverted MAT tab cannot resurrect its unfinished cell as a draft',async()=>{
  const {receive,writes,replies,v,page,file,requests}=openEditedMat();
  const revert=version=>receive({id:version+1,method:'winc/revert',params:{...page,path:file,version}});
  await revert(0);
  assert.deepEqual(replies,[false]);
  assert.deepEqual(writes,[]);
  assert.ok(v.gridEditing && v.fields.gridValue==='33');
  await revert(1);
  assert.deepEqual(replies,[false,true]);
  assert.deepEqual(writes,[0]);
  await receive({method:'winc/pageClosed',params:page});
  assert.deepEqual(writes,[0],'A confirmed discard must remain final after pageClosed');
  assert.ok(!requests.includes('fileValidate'));
  assert.ok(!v.gridEditing && !('gridValue' in v.fields));
});

test('a native save includes the inline edit without invalidating the host revision',async()=>{
  const {receive,writes,replies,v,page,file,requests,dirty}=openEditedMat();
  await receive({id:5,method:'winc/save',params:{...page,path:file,version:1}});
  assert.deepEqual(replies,[true]);
  assert.deepEqual(writes,[2,0]);
  assert.ok(requests.includes('fileBatch'));
  assert.equal(v.trusted,'v2');
  assert.equal(v.revision,1);
  assert.deepEqual(dirty,[],'setDirty before the reply would make Winc consider this save stale');
});

test('a rejected native save retains both edits and signals a new dirty revision',async()=>{
  const {receive,writes,replies,v,page,file,state,dirty}=openEditedMat();
  const request=state.engine.request;
  state.engine.request=async req=>{
    if (req.op==='fileBatch') throw Error('save rejected');
    return request(req);
  };
  await receive({id:5,method:'winc/save',params:{...page,path:file,version:1}});
  assert.deepEqual(replies,[false]);
  assert.deepEqual(writes,[2]);
  assert.deepEqual(v.book.edits.map(edit=>edit.text),['2','33']);
  assert.equal(v.trusted,'v1');
  assert.deepEqual(dirty.map(d=>[d.version,d.dirty]),[[2,true]]);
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

test('split preview leaves room for save and keeps nested dimensions beside the selection',()=>{
  const trail=['{4}','.sensor','.raw'];
  const data={...preview.data,name:'C',class:'double',path:trail.join(''),size:'3×4',gridReady:true,col:1};
  for (const width of [460,480,520]) for (const dirty of [false,true]) {
    const file='fixtures/实验观测数据样例041.mat';
    const book={edits:dirty?[{name:'C'}]:[]};
    const nodes=flatten(render({...preview,width,file,book,trail,data},detailState));
    const tab=find(nodes,'matActive');
    assert.equal(tab.text.startsWith('● '),dirty);
    assert.ok(Array.from(tab.text.replace(/^● /,'')).length<=10 && tab.text.endsWith('.mat'));
    assert.ok(tab.tooltip.includes('实验观测数据样例041.mat'));
    assert.equal(!!find(nodes,'gridSave'),dirty);
    assert.ok(find(nodes,'more').subtle && find(nodes,'zoomMat').subtle);
    assert.equal(find(nodes,'more').text,'更多');
    assert.equal(find(nodes,'zoomMat').text,'放大');
    const path=find(nodes,'breadcrumbs');
    assert.deepEqual(path.spans.filter(x=>x.link).map(x=>x.text.trim()),['变量','C','{4}','sensor','raw']);
    assert.equal(path.spans.at(-1).link,'crumb:3');
    assert.match(find(nodes,'selection').text,/^3×4 double\s+\(1,1\) = 甲$/);
  }
});

test('narrow 4D path keeps the hidden ancestor picker and dimensions',()=>{
  const trail=['(4)','.probe','{8}'];
  const data={...preview.data,name:'panel',class:'single',path:trail.join(''),size:'3×4×2×3',
    slices:6,slice:6,gridReady:true,col:1};
  const nodes=flatten(render({...preview,width:520,trail,data},detailState));
  const links=find(nodes,'breadcrumbs').spans.map(s=>s.link).filter(Boolean);
  assert.ok(links.includes('crumb:more') && !links.includes('crumb:1'));
  assert.equal(links.at(-1),'crumb:3');
  assert.ok(find(nodes,'selection').text.startsWith('3×4×2×3 single'));
});

test('starting MATLAB does not label a pending MAT read as an empty file',()=>{
  const v={...preview,vars:[],data:null,page:'mat'};
  const nodes=flatten(render(v,{...detailState,busy:'正在启动 MATLAB…'}));
  assert.ok(nodes.some(x=>x.text==='正在更新变量…'));
  assert.ok(!nodes.some(x=>x.text==='文件内没有变量'));
  assert.ok(flatten(render(v,detailState)).some(x=>x.text==='文件内没有变量'));
});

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
