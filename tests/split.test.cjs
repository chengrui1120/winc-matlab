'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {metrics,panes,frame} = require('../plugins/matlab/split.cjs');

const mat = Object.freeze({type:'box',id:'matPane',gap:6,grow:true,drop:true,
  children:[{type:'text',text:'暂无变量'}]});
const tools = {type:'box',direction:'row',children:[
  {type:'text',text:'命令行'},{type:'button',id:'history',text:'历史'},{type:'button',id:'erase',text:'清屏'}
]};
const command = Object.freeze({type:'input',id:'command',label:'>>',multiline:true,minLines:1,submit:'enter'});
const empty = Object.freeze({type:'box',id:'log',style:'card',click:true,gap:0,maxHeight:120,
  children:Object.freeze([command])});
const consolePane = Object.freeze({type:'box',id:'consolePane',gap:6,grow:true,
  children:Object.freeze([tools,empty])});
const fresh = () => ({page:'results',width:740,height:900});
const state = {log:''};
const layout = (v,s=state) => panes(v,s,mat,consolePane);
const size = (v,s=state) => metrics(v,s);
const down = (y,clicks=1) => ({type:'down',button:'left',buttons:['left'],clicks,y});
const move = y => ({type:'move',buttons:['left'],y});
const up = y => ({type:'up',button:'left',buttons:[],y});
const key = (key,...modifiers) => ({type:'key',key,modifiers});
function send(v,...events) {
  const {result,changed} = frame(v,state,{id:'splitGrip',width:980,height:385,scale:1.75,events});
  assert.equal(typeof changed,'boolean');
  assert.ok(result.width>0 && result.width<=980 && result.height>0 && result.height<=385);
  const px = Buffer.from(result.data,'base64');
  assert.equal(px.length,result.width*result.height*4);
  assert.ok(px.every(n=>n===0),'the canvas must not cover its stationary handle');
  return changed;
}

test('divider drag, scroll, double-click, keyboard and resize preserve the split',()=>{
  const v = fresh(), initial = size(v);
  assert.deepEqual(initial,{mat:427,console:427});
  assert.equal(send(v),false);
  assert.equal(send(v,{type:'down',button:'right',y:300},move(240),up(240)),false);
  assert.equal(send(v,{type:'wheel',dy:20}),false);
  assert.equal(send(v,down(438)),true);
  assert.equal(send(v,move(460),move(468)),true);
  assert.deepEqual(size(v),{mat:457,console:397});
  const growing = layout(v);
  assert.equal(growing[1].children[0].height,479);
  assert.equal(send(v,move(470)),true);
  assert.equal(size(v).mat,459,'moves must use one stable origin across rerenders');
  assert.equal(send(v,up(470)),true);
  assert.equal(send(v,move(400)),false);
  assert.equal(size(v).mat,459);
  assert.equal(send(v,down(470,2),up(470)),true);
  assert.deepEqual(size(v),initial);
  assert.equal(send(v,down(438),move(490),{type:'cancel'}),true);
  assert.equal(send(v,move(505),up(505)),false);
  assert.equal(size(v).mat,479);
  send(v,key('Enter'));
  assert.deepEqual(size(v),initial);

  // If the user scrolled the frame before focusing it, the canvas coordinates
  // can be much smaller. Avoid a jump and restore bottom anchoring on release.
  const clip = layout(v)[1];
  send(v,down(31),move(40));
  assert.equal(size(v).mat,427);
  send(v,up(61));
  assert.equal(size(v).mat,457);
  assert.notEqual(clip.id,layout(v)[1].id);
  assert.equal(clip.backdrop.source,layout(v)[1].backdrop.source);
  send(v,key('Space'));
  assert.deepEqual(size(v),initial);
  send(v,key('ArrowUp'),key('ArrowDown','shift'));
  assert.equal(size(v).mat,447);
  send(v,key('End'));
  assert.equal(size(v).console,154);
  send(v,down(711),move(-500),up(-500));
  assert.equal(size(v).mat,154);
  send(v,down(165),up(9999));
  assert.equal(size(v).console,154);
  send(v,key('Home'));
  assert.equal(size(v).mat,154);
  send(v,key('Enter'),key('ArrowDown','shift'));
  const ratio = size(v).mat / 854;
  v.height = 1064;
  assert.equal(size(v).mat,Math.round(ratio*(1064-46)));
  assert.deepEqual(size(fresh()),initial,'a tab must not change its neighbors');
  v.zoom = 'mat';
  assert.equal(send(v,key('Home'),down(100),up(123)),false);
});

test('panel and canvas sizes remain bounded across narrow, short and large windows',()=>{
  for (const width of [230,320,510,830,1200]) for (const height of [180,415,900,1500,3000,9800]) {
    for (const verbose of [false,true]) {
      const page = {...fresh(),width,height,fields:{command:verbose?'a=1;\n'.repeat(16):''}};
      const s = verbose ? {log:'A = 42\n'.repeat(150),error:'执行失败'} : state;
      for (const action of ['Enter','Home','End']) {
        frame(page,s,{events:[key(action)]});
        const [top,grip,bottom] = layout(page,s);
        const dims = size(page,s), [scroll,spacer] = top.children;
        assert.ok(dims.mat>=44 && dims.console>=90);
        assert.equal(dims.mat+dims.console,height-46,'subtract only the grip and its two native gaps');
        assert.deepEqual(dims,size(page),'output length must not move the split');
        assert.equal(top.id,'matPane');
        assert.equal(top.grow,false);
        assert.equal(top.direction,'row');
        assert.equal(top.drop,true);
        assert.equal(scroll.id,'matScroll');
        assert.equal(scroll.grow,false);
        assert.equal(scroll.maxHeight,dims.mat);
        assert.deepEqual(scroll.children,mat.children);
        assert.equal(spacer.type,'svg');
        assert.equal(spacer.width,1);
        assert.equal(spacer.height,dims.mat);
        assert.equal(top.maxHeight,dims.mat);
        assert.equal(grip.anchor,'end');
        assert.equal(grip.maxHeight,22);
        assert.equal(grip.backdrop.type,'svg');
        assert.ok(grip.backdrop.source.includes('<rect'));
        const canvas = grip.children[0];
        assert.equal(canvas.type,'canvas');
        assert.equal(canvas.id,'splitGrip');
        assert.equal(canvas.version,1);
        assert.deepEqual(canvas.formats,['rgbaBase64']);
        assert.ok(canvas.label.includes('命令行'));
        if (height>=270) assert.equal(canvas.height-grip.maxHeight,dims.mat);
        assert.ok(canvas.height>=96 && canvas.height<=4096);
        assert.equal(bottom.id,'consolePane');
        assert.equal(bottom.anchor,'end');
        assert.equal(bottom.children.length,2,'the prompt must not be a separate footer');
        const [toolbar,log] = bottom.children;
        assert.equal(toolbar,tools);
        assert.equal(log.id,'log');
        assert.equal(log.anchor,'end');
        assert.equal(log.gap,0);
        assert.equal(log.style,'card');
        assert.equal(log.click,true);
        assert.deepEqual(log.children,[command],'an empty log should begin with the live prompt');
        assert.equal(log.grow,bottom.grow);
        if (bottom.grow) {
          assert.equal(log.maxHeight,undefined);
          assert.deepEqual(bottom.children.filter(n=>n.grow),[log]);
        } else {
          assert.equal(log.maxHeight,64);
          assert.ok(dims.console<110);
        }
      }
    }
  }
});

function confirmation() {
  const busy = {...fresh(),confirm:{message:'确认操作？'}};
  const problem = {log:'error\n'.repeat(10),error:'执行失败',location:{line:9}};
  return {busy,problem};
}

test('a tall confirmation keeps the prompt visible',()=>{
  const initial = size(fresh());
  const {busy,problem} = confirmation();
  assert.ok(size(busy,problem).mat<size(busy).mat);
  assert.ok(size(busy).mat<initial.mat);
  const tiny = layout({...busy,height:170},problem).at(-1);
  assert.equal(tiny.grow,false,'a very tall confirmation should not erase the whole console');
  assert.equal(tiny.children[1].maxHeight,64);
  assert.deepEqual(tiny.children.at(-1).children,[command]);
  assert.deepEqual(size(fresh(),{log:problem.log,error:problem.error}),initial);
});

test('the prompt follows the transcript without mutating the caller’s log',()=>{
  const {busy,problem} = confirmation();
  for (const count of [1,80]) for (const draft of ['disp(42)','a=1;\n'.repeat(16)]) {
    const logs = Array.from({length:count},(_,i)=>({type:'text',mono:true,spans:['>> disp('+i+')\n'+i]}));
    const input = {...command,value:draft};
    const scroll = {...empty,gap:8,children:[...logs,input]};
    const ui = {...consolePane,children:[tools,scroll]};
    for (const page of [fresh(),{...busy,height:170}]) {
      const [, , pane] = panes(page,problem,mat,ui);
      assert.equal(pane.children.length,2);
      const log = pane.children.at(-1);
      assert.equal(log.gap,0);
      assert.equal(log.children.at(-1),input);
      assert.equal(log.children.at(-1).label,'>>');
      assert.deepEqual(log.children.slice(0,-1),logs);
      assert.equal(log.children.filter(n=>n.type==='input').length,1);
      assert.equal(scroll.gap,8,'do not mutate the caller’s transcript');
    }
  }
  assert.equal(consolePane.children[1].maxHeight,120,'the caller owns its nodes');
});
