'use strict';
// A synthetic viewport and glyph atlas exercise only the canvas protocol.
const assert=require('node:assert/strict');
const test=require('node:test');
const grid=require('../plugins/matlab/grid.cjs');
const desk=require('../plugins/matlab/desk.cjs');

function view(extra={}) {
  const data={
    name:'A',class:'double',path:'',size:'9×10',slice:1,slices:1,
    row:1,col:1,totalRows:9,totalCols:10,editable:true,
    columns:['1','2','3','4'],
    data:[['1','4','7','10'],['2','5','8','11'],['3','6','9','12']],
    ...extra
  };
  return {data,fields:{}};
}
const pointer=(type,x,y,extra={})=>({type,x,y,button:'left',buttons:type==='up'?[]:['left'],...extra});
const down=(x,y,extra)=>pointer('down',x,y,extra);
const move=(x,y)=>pointer('move',x,y);
const up=(x,y)=>pointer('up',x,y);
const click=(x,y,extra)=>[down(x,y,extra),up(x,y)];
const hover=(x,y)=>pointer('move',x,y,{buttons:[]});
const key=(key,...modifiers)=>({type:'key',key,modifiers});
const wheel=(dy,dx=0,...modifiers)=>({type:'wheel',dy,dx,modifiers});
const params=(v,events,scale=1,width=642)=>({
  id:'sheet',format:'rgbaBase64',scale,width:Math.round(width*scale),
  height:Math.round(grid.node(v).height*scale),events
});
const replay=(v,...events)=>grid.replay(v,params(v,events));
function draw(v,events=[],scale=1,width=642) {
  const action=grid.frame(v,params(v,events,scale,width));
  const {result}=action, pixels=Buffer.from(result.data,'base64');
  assert.equal(pixels.length,result.width*result.height*4);
  return {...action,pixels,rgb:(x,y)=>pixels.readUIntBE((result.width*y+x)*4,3)};
}
function apply(v,action) {
  const {row,col,slice,range,drag}=action.scroll;
  v.data={...v.data,row,col,slice};
  v.range=grid.relative(v.data,range);
  v.drag=drag;
}
async function prepare(v) {
  await grid.prepare(v.data,async ({op,chars})=>{
    assert.equal(op,'glyphs');
    // All glyphs advance eight logical pixels at 100% zoom.
    const data=Buffer.alloc(chars.length*1280);
    for (let i=0;i<chars.length;i++) data.fill(255,i*1280+640,i*1280+656);
    return {widths:Array(chars.length).fill(16),data:data.toString('base64')};
  });
}

test('remember parent slice and absolute selection without retaining any cell contents',()=>{
  const v=view({name:'C',class:'cell',gridReady:true,row:2,col:3,slices:6,slice:5,sliceIndices:[2,2]});
  v.range=grid.selected(2,1);
  v.trail=[];
  const parent=desk.location(v);
  assert.equal(grid.address(v),'C(4,4,2,2)');
  assert.deepEqual(parent.selection,grid.selected(4,4));
  v.data={...v.data,path:'{391}',parent,dimensions:[9,10,3,2]};
  v.trail=['{391}'];
  v.range={r:0,c:1,y:1,x:2};
  desk.remember(v);
  const {at}=desk.tabs(v)[0];
  assert.equal(at.parent,parent);
  assert.ok(!('data' in at) && !('data' in parent));
  assert.equal(grid.address(v),'C{391}(2:3,4:5,2,2)');
  assert.deepEqual(desk.position(v.data,'2,4,2,2'),{row:2,col:4,slice:5});
  assert.throws(()=>desk.position(v.data,'2,4,1,3'),/越界/);
});
test('mixed cells use per-element text mode, with column metadata as a fallback',()=>{
  const {data}=view({class:'cell',literalColumns:[true,true],literalCells:[[true,false],[false,true]]});
  assert.equal(grid.literal(data,0,0),true);
  assert.equal(grid.literal(data,1,0),false);
  assert.equal(grid.literal(data,0,1),false);
  assert.equal(grid.literal(data,1,1),true);
  delete data.literalCells;
  assert.equal(grid.literal(data,0,1),true);
});
test('legacy 642-pixel canvas coordinates, focus and rectangular highlighting',async()=>{
  const v=view();
  await prepare(v);
  assert.equal(grid.node(v).height,121);
  assert.equal(grid.node(v).hover,true);
  const first=draw(v);
  const drag=draw(v,[down(104,45),move(414,75),up(414,75)]);
  assert.equal(grid.address(v),'A(1:2,1:3)');
  assert.equal(grid.copy(v),'1\t4\t7\r\n2\t5\t8');
  assert.equal(drag.rgb(215,73),0xeaf3ff);
  assert.equal(drag.rgb(520,73),first.rgb(520,73));
  assert.equal(drag.rgb(215,103),first.rgb(215,103));
  const dbl=draw(v,click(260,45,{clicks:2}),1.5);
  assert.equal(dbl.edit,true);
  assert.equal(grid.address(v),'A(1,2)');
  assert.equal(dbl.initial,'');
  assert.equal(v.drag,null);
});

test('single-column TSV preserves empty cells at the end of a selection',()=>{
  const v=view({class:'string',raw:[['甲'],[''],['']]});
  v.range={r:2,c:0,y:0,x:0};
  assert.equal(grid.copy(v),'甲\r\n\r\n\r\n');
  v.range=grid.selected(1,0);
  assert.equal(grid.copy(v),'\r\n');
});

test('local coordinates round-trip offscreen and reverse selections',()=>{
  const v=view({row:5,col:6,path:'.raw',slices:2,slice:2});
  const selection={r:9,c:10,y:1,x:1};
  v.range=grid.relative(v.data,selection);
  assert.deepEqual(v.range,{r:4,c:4,y:-4,x:-5});
  assert.deepEqual(grid.absolute(v),selection);
  assert.equal(grid.address(v),'A.raw(1:9,1:10,2)');
  assert.throws(()=>grid.copy(v),/选区/);
  const middle=draw(v);
  assert.equal(middle.rgb(65,45),0xeaf3ff);
  assert.equal(middle.rgb(520,103),0xeaf3ff);
  assert.equal(middle.rgb(43,45),0xeaf3ff,'No artificial left border inside a larger selection');
});

test('arrows, Home, End and Shift extend across both viewport boundaries',()=>{
  const v=view();
  v.range=grid.selected(2,3);
  let a=replay(v,key('ArrowDown','shift'),key('ArrowRight','shift'));
  assert.deepEqual(a.scroll,{row:2,col:2,slice:1,range:{r:3,c:4,y:4,x:5},drag:null});
  apply(v,a);
  assert.equal(grid.address(v),'A(3:4,4:5)');
  a=replay(v,key('End','shift'));
  assert.equal(a.scroll.col,7);
  apply(v,a);
  assert.equal(v.range.c,-3);
  assert.equal(grid.address(v),'A(3:4,4:10)');
  apply(v,replay(v,key('Home')));
  assert.equal(grid.address(v),'A(4,1)');
  assert.equal(replay(v,key('ArrowLeft')).scroll,null);
  apply(v,replay(v,key('ArrowUp'),key('ArrowUp'),key('ArrowUp')));
  assert.equal(grid.address(v),'A(1,1)');
  assert.equal(replay(v,key('ArrowUp','shift')).changed,false);
});

test('PageDown and PageUp move one viewport, clamping at the final row',()=>{
  const v=view();
  v.range=grid.selected(1,0);
  for (const [row,end] of [[4,5],[7,8]]) {
    const a=draw(v,[key('PageDown','shift')]);
    assert.equal(a.scroll.row,row);
    apply(v,a);
    assert.deepEqual(grid.absolute(v),{r:2,c:1,y:end,x:1});
  }
  assert.equal(replay(v,key('PageDown','shift')).scroll,null);
  assert.equal(grid.address(v),'A(2:9,1)');
  apply(v,replay(v,key('PageUp')));
  assert.equal(v.data.row,4);
  assert.equal(grid.address(v),'A(6,1)');
});

test('wheel deltas accumulate in logical pixels and do not move selection',()=>{
  const v=view();
  const original=grid.absolute(v);
  assert.equal(replay(v,wheel(8)).scroll,null);
  assert.equal(replay(v,wheel(11)).scroll,null);
  const a=draw(v,[wheel(11)],1.5);
  assert.equal(a.scroll.row,2);
  apply(v,a);
  apply(v,replay(v,wheel(60,0,'shift')));
  assert.equal(v.data.col,3);
  apply(v,replay(v,wheel(0,-30)));
  assert.equal(v.data.col,2);
  assert.deepEqual(grid.absolute(v),original);
  assert.equal(draw(v).rgb(65,45),0xffffff,'No paint from an offscreen selection');
  const typing=replay(v,key('7'));
  assert.equal(typing.initial,'7');
  assert.equal(typing.edit,true);
  apply(v,typing);
  assert.deepEqual(v.range,grid.selected());
  apply(v,replay(v,wheel(5000)));
  assert.equal(v.data.row,7);
  assert.equal(replay(v,wheel(100)).scroll,null);
  apply(v,replay(v,wheel(-5000)));
  assert.equal(v.data.row,1);
});

test('headers select full logical rows, columns and slice outside the page',()=>{
  const v=view({row:5,col:4});
  replay(v,...click(17,45));
  assert.equal(grid.address(v),'A(5,1:10)');
  replay(v,...click(17,103,{modifiers:['shift']}));
  assert.equal(grid.address(v),'A(5:7,1:10)');
  replay(v,...click(260,15));
  assert.equal(grid.address(v),'A(1:9,5)');
  replay(v,...click(520,15,{modifiers:['shift']}));
  assert.equal(grid.address(v),'A(1:9,5:7)');
  replay(v,...click(17,15));
  assert.equal(grid.address(v),'A(1:9,1:10)');
  assert.deepEqual(grid.absolute(v),{r:1,c:1,y:9,x:10});
});

test('one-row matrices can scroll horizontally with a vertical mouse wheel',()=>{
  const v=view({data:[['1','2','3','4']],size:'1×10',totalRows:1});
  assert.equal(grid.node(v).height,96);
  apply(v,replay(v,wheel(48)));
  assert.equal(v.data.col,2);
  apply(v,replay(v,wheel(1000)));
  assert.equal(v.data.col,7);
  assert.equal(grid.address(v),'A(1,1)');
  apply(v,replay(v,wheel(-48)));
  assert.equal(v.data.col,6,'Outward residuals must not delay a reverse scroll');
});

test('drag to the corner keeps extending after page loads and stops on release',()=>{
  const v=view();
  const first=draw(v,[down(260,75),move(640,120)]);
  assert.deepEqual(first.scroll.range,{r:2,c:2,y:4,x:5});
  apply(v,first);
  const next=draw(v);
  assert.deepEqual(next.scroll.range,{r:2,c:2,y:5,x:6});
  apply(v,next);
  const released=replay(v,up(640,120));
  assert.equal(released.scroll,null);
  assert.equal(v.drag,null);
  assert.equal(draw(v).scroll,null);
  assert.equal(grid.address(v),'A(2:5,2:6)');
  const reverse=replay(v,down(260,75),move(40,28));
  apply(v,reverse);
  assert.deepEqual(grid.absolute(v),{r:4,c:4,y:2,x:2});
  replay(v,{type:'cancel'});
  assert.equal(v.drag,null);
  assert.equal(draw(v).scroll,null);
});

test('right button preserves an interior selection and selects an exterior target',()=>{
  const v=view();
  replay(v,down(104,45),up(260,75));
  const right=(x,y)=>replay(v,down(x,y,{button:'right'}),up(x,y,{button:'right'}));
  assert.equal(right(104,45).context,true);
  assert.equal(grid.address(v),'A(1:2,1:2)');
  assert.equal(right(520,103).context,true);
  assert.equal(grid.address(v),'A(3,4)');
  assert.equal(v.drag,null);
});

test('editing a cell at the end of a Shift-selection reveals it after viewport scrolling',()=>{
  const v=view();
  apply(v,replay(v,wheel(90)));
  replay(v,...click(260,75,{modifiers:['shift']}));
  assert.equal(grid.address(v),'A(1:5,1:2)');
  apply(v,replay(v,wheel(-90)));
  const action=replay(v,key('Enter'));
  assert.ok(action.edit);
  apply(v,action);
  assert.equal(grid.address(v),'A(5,2)');
  assert.equal(v.range.y,2);
});

test('a release queued while the next page loads finishes the drag on that page',()=>{
  const v=view();
  const a=draw(v,[down(260,45),move(260,119)]);
  v.moving=true;
  const events=[move(260,75),up(260,75)];
  const busy=grid.frame(v,params(v,events),true);
  assert.equal(busy.scroll,null);
  apply(v,a);
  replay(v,...events);
  v.moving=false;
  assert.equal(grid.address(v),'A(1:3,2)');
  assert.equal(v.drag,null);
  assert.equal(draw(v).scroll,null);
});

test('text keys retain event order, while host modifiers and unknown keys are ignored',()=>{
  const v=view();
  const a=replay(v,key('A','shift'),key('2'),key('Space'),key('甲'));
  assert.equal(a.edit,true);
  assert.equal(a.initial,'A2 甲');
  assert.equal(replay(v,key('c','ctrl'),key('Alt'),key('Tab'),key('F9')).edit,false);
  assert.equal(replay(v,key('Enter')).edit,true);
  assert.equal(grid.frame(v,params(v,[key('1')]),true).edit,false);
});

test('column separators resize at logical coordinates, persist on paging and never hide the last column',()=>{
  const v=view();
  replay(v,...click(260,75));
  draw(v,[down(192,14),move(250,14)],1.5);
  assert.equal(grid.address(v),'A(2,2)');
  draw(v,[up(250,14)],1.5);
  replay(v,...click(215,45));
  assert.equal(grid.address(v),'A(1,1)');
  replay(v,...click(265,45));
  assert.equal(grid.address(v),'A(1,2)');
  v.data={...v.data,row:4};
  replay(v,...click(215,45));
  assert.equal(grid.address(v),'A(4,1)');
  draw(v,[down(250,14),move(1400,40),up(1400,40)]);
  replay(v,...click(625,75));
  assert.equal(grid.address(v),'A(5,4)');
  draw(v,[down(522,14),move(-200,50),up(-200,50)]);
  replay(v,...click(65,75));
  assert.equal(grid.address(v),'A(5,1)');
  v.data={...v.data,name:'B'};
  replay(v,...click(95,75));
  assert.equal(grid.address(v),'B(5,1)');
});

test('double-clicking a boundary fits the widest visible label and does not edit a cell',async()=>{
  const v=view();
  v.data.data[1][0]='x'.repeat(30);
  await prepare(v);
  const a=draw(v,click(192,12,{clicks:2}));
  assert.equal(a.edit,false);
  assert.equal(v.drag,null);
  replay(v,...click(300,45));
  assert.equal(grid.address(v),'A(1,1)');
  replay(v,...click(310,45));
  assert.equal(grid.address(v),'A(1,2)');
  replay(v,...click(625,75));
  assert.equal(grid.address(v),'A(2,4)');
});

test('hover previews clipped cells without painting onto selected cells or editors',async()=>{
  const v=view();
  v.data.data[1][0]='long text '.repeat(3);
  await prepare(v);
  const plain=draw(v);
  const preview=draw(v,[hover(100,75)]);
  assert.ok(preview.hover);
  assert.notDeepEqual(preview.pixels,plain.pixels);
  assert.equal(plain.rgb(65,45),preview.rgb(65,45));
  assert.deepEqual(draw(v).pixels,plain.pixels);
  v.gridEditing={oldSelected:true};
  v.fields.gridValue='1234';
  const highlighted=draw(v,[hover(100,75)]);
  assert.ok(!highlighted.hover);
  assert.equal(highlighted.rgb(60,42),0x286acb);
  v.gridEditing.oldSelected=false;
  const caret=draw(v);
  assert.equal(caret.rgb(60,42),0xffffff);
  v.fields.gridValue='';
  assert.notDeepEqual(draw(v).pixels,caret.pixels);
});

test('narrow hover previews wrap and use only the header when the entire grid is selected',async()=>{
  const v=view();
  v.data.data[0][0]='ABCDEFGHIJ'.repeat(5);
  await prepare(v);
  const wrapped=draw(v,[hover(64,45)],1,240);
  assert.ok(wrapped.hover);
  assert.equal(wrapped.rgb(5,66),0xf4f9ff);
  assert.equal(wrapped.rgb(5,90),0xf4f9ff);
  replay(v,...click(12,12));
  const before=draw(v,[],1,240);
  const selected=draw(v,[hover(64,45)],1,240);
  assert.ok(selected.hover);
  const body=30*240*4;
  assert.deepEqual(selected.pixels.subarray(body),before.pixels.subarray(body));
});
