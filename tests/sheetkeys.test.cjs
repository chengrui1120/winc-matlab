'use strict';
// Only simulated messages. No Win32 calls, clipboard access or MATLAB session.
const assert = require('node:assert/strict');
const test = require('node:test');
const {createShortcuts} = require('../plugins/matlab/sheetkeys.cjs');
const view = (page='results',file='sample.mat')=>({page,file,data:{gridReady:true}});
const SHEET=['C','V','Z','Y','A','F2','Shift+F10'];
const PREVIEW=[...SHEET,'S'];

function fixture(t,options={}) {
  const bound=new Map(), ids=new Map(), queue=[], calls=[], actions=[];
  const api={
    hwnd:101n,
    foreground(){return this.hwnd;},
    bind(id,vk,flags) {
      const key=vk===0x71?'F2':vk===0x79?'Shift+F10':String.fromCharCode(vk);
      assert.equal(flags,key==='F2'?0x4000:key==='Shift+F10'?0x4004:0x4002);
      calls.push('bind '+key);
      ids.set(key,id);
      if (options.blocked?.includes(key)) return false;
      bound.set(id,key);
      return true;
    },
    release(id) {
      calls.push('release '+bound.get(id));
      bound.delete(id);
    },
    next(){return queue.shift() ?? null;}
  };
  let loads=0;
  const keys=createShortcuts((v,action)=>actions.push([v,action]),()=>{
    loads++;
    return options.load ? options.load() : api;
  });
  t.after(()=>keys.stop());
  function press(names) {
    for (const name of names) {
      assert.ok(ids.has(name),'Missing registration attempt for '+name);
      queue.push(ids.get(name));
    }
  }
  function expectBound(names) {
    assert.deepEqual([...bound.values()].sort(),[...names].sort());
  }
  return {api,keys,queue,calls,actions,press,expectBound,loads:()=>loads};
}

test('file grid dispatches C/V/S in order and keeps only S during text input',t=>{
  const {keys,press,actions,expectBound}=fixture(t);
  const v=view();
  keys.update(v,'sheet');
  expectBound(PREVIEW);
  press('VCS');
  keys.pump();
  assert.deepEqual(actions,[[v,'gridPaste'],[v,'gridCopy'],[v,'gridSave']]);
  actions.length=0;
  keys.update(v,'gridValue');
  expectBound('S');
  press(PREVIEW); // Late grid messages must not steal native field shortcuts.
  keys.pump();
  assert.deepEqual(actions,[[v,'gridSave']]);
  keys.update(v,'command');
  expectBound('');
});

test('preview keeps Ctrl+S across an editor → blank → grid handoff',t=>{
  const {keys,press,actions,expectBound}=fixture(t);
  const v=view();
  keys.update(v,'gridValue');
  press('S');
  keys.update(v,'matBlank');
  expectBound('S');
  keys.pump();
  assert.deepEqual(actions.splice(0),[[v,'gridSave']]);
  press('S'); // The blank is still focused while MATLAB validates the text.
  keys.pump();
  assert.deepEqual(actions.splice(0),[[v,'gridSave']]);
  press('S'); // Focus returns before the next 10 ms message poll.
  keys.update(v,'sheet');
  expectBound(PREVIEW);
  keys.pump();
  assert.deepEqual(actions.splice(0),[[v,'gridSave']]);
  keys.update(v,'matBlank');
  expectBound('S');
  press('S');
  keys.update(v,'command');
  expectBound('');
  keys.pump();
  assert.deepEqual(actions,[]);
  for (const other of [view('mat'),view('lab',null)]) {
    keys.update(other,'matBlank');
    expectBound('');
  }
});

test('pending save cannot cross a MAT file change in the same preview',t=>{
  const {keys,press,actions,expectBound}=fixture(t);
  const v=view();
  keys.update(v,'gridValue');
  press('S');
  v.file='next.mat';
  keys.update(v,'matBlank');
  keys.pump();
  assert.deepEqual(actions,[]);
  press('S');
  v.file='third.mat';
  keys.pump();
  expectBound('');
  assert.deepEqual(actions,[]);
});

test('workspace leaves Ctrl+S alone and re-evaluates changes on the same view',t=>{
  const {keys,expectBound}=fixture(t);
  const v=view('lab',null);
  keys.update(v,'sheet');
  expectBound(SHEET);
  keys.update(v,'gridValue');
  expectBound('');
  keys.update(v,'sheet');
  v.file='lab.mat';
  keys.update(v,'sheet');
  expectBound(PREVIEW);
  v.confirm={message:'Confirm'};
  keys.update(v,'sheet');
  expectBound('');
  v.confirm=null;
  v.data.gridReady=false;
  keys.update(v,'sheet');
  expectBound('');
});

test('standalone MAT tab uses Winc native save except during cell input',t=>{
  const {keys,expectBound,press,actions}=fixture(t);
  const v=view('mat');
  keys.update(v,'sheet');
  expectBound(SHEET);
  keys.update(v,'gridValue');
  expectBound('S');
  press('S');
  keys.pump();
  keys.update(v,'sheet');
  expectBound(SHEET);
  press('SCV');
  keys.pump();
  assert.deepEqual(actions,[[v,'gridSave'],[v,'gridCopy'],[v,'gridPaste']]);
});

test('duplicate focus is a no-op, unrelated blur is ignored, active blur releases all keys',t=>{
  const {keys,press,calls,actions,expectBound,loads}=fixture(t);
  const v=view();
  keys.update(v,'sheet');
  const registered=calls.slice();
  press('C');
  keys.update(v,'sheet');
  keys.update(view(),null);
  assert.deepEqual(calls,registered);
  keys.pump();
  assert.deepEqual(actions,[[v,'gridCopy']]);
  keys.update(v,null);
  expectBound('');
  assert.equal(calls.length,2*PREVIEW.length);
  keys.stop();
  keys.stop();
  assert.equal(calls.length,2*PREVIEW.length);
  assert.equal(loads(),1);
});

test('switching grids or closing a page discards queued messages despite reused hotkey IDs',t=>{
  const {keys,press,actions,queue,expectBound}=fixture(t);
  const old=view(), current=view('lab','second.mat');
  keys.update(old,'sheet');
  press('VSC');
  keys.update(current,'sheet');
  assert.equal(queue.length,0);
  queue.push(123456); // Unknown message is ignored.
  press('V');
  keys.pump();
  assert.deepEqual(actions,[[current,'gridPaste']]);
  press('S');
  keys.update(current,null);
  expectBound('');
  assert.equal(queue.length,0);
  keys.update(old,'sheet');
  keys.pump();
  assert.equal(actions.length,1);
});

test('only a foreground Winc window can bind or dispatch, including HWND changes',t=>{
  const {api,keys,press,queue,actions,expectBound}=fixture(t);
  const v=view();
  api.hwnd=null;
  keys.update(v,'sheet');
  expectBound('');
  api.hwnd=101n;
  keys.update(v,'sheet');
  expectBound(PREVIEW);
  press('S');
  api.hwnd=102n;
  keys.pump();
  expectBound('');
  assert.equal(queue.length,0);
  keys.update(v,'sheet');
  expectBound(PREVIEW);
  press('V');
  api.hwnd=null;
  keys.pump();
  expectBound('');
  assert.deepEqual(actions,[]);
});

test('each action rechecks the foreground after reading a queued message',t=>{
  const {api,keys,press,actions,expectBound}=fixture(t);
  keys.update(view(),'sheet');
  press('S');
  const next=api.next;
  api.next=()=>{api.hwnd=103n;return next();};
  keys.pump();
  assert.deepEqual(actions,[]);
  expectBound('');
});

test('busy shortcuts never dispatch and never unregister another owner’s keys',t=>{
  for (const blocked of [PREVIEW.filter(name=>name!=='V'),PREVIEW]) {
    const {keys,press,calls,actions,expectBound}=fixture(t,{blocked});
    const v=view();
    keys.update(v,'sheet');
    const all=blocked===PREVIEW;
    expectBound(all?'':'V');
    press(PREVIEW);
    keys.pump();
    assert.deepEqual(actions,all?[]:[[v,'gridPaste']]);
    keys.stop();
    assert.deepEqual(calls.filter(s=>s.startsWith('release')),all?[]:['release V']);
  }
});

test('Ctrl+Z/Y/A, plain F2, Shift+F10 only dispatch on a focused grid',t=>{
  const {keys,press,actions,expectBound}=fixture(t);
  for (const v of [view(),view('mat'),view('lab',null)]) {
    const gridKeys=['Z','Y','A','F2','Shift+F10'];
    keys.update(v,'sheet');
    expectBound(v.page==='results'?PREVIEW:SHEET);
    press(gridKeys);
    keys.pump();
    assert.deepEqual(actions.splice(0),[
      [v,'gridUndo'],[v,'gridRedo'],[v,'gridSelectAll'],[v,'gridF2'],[v,'gridMenu']
    ]);
    for (const field of ['gridValue','command',null]) {
      keys.update(v,field);
      expectBound(field==='gridValue' && v.file?'S':'');
      press(gridKeys);
      keys.pump();
      assert.deepEqual(actions,[]);
    }
  }
});

test('unsupported platform and missing node:ffi gracefully disable grid shortcuts',t=>{
  for (const load of [()=>null,()=>{throw Error('unavailable');}]) {
    const {keys,calls,actions,loads}=fixture(t,{load});
    const v=view();
    keys.update(v,'command');
    assert.equal(loads(),0);
    keys.update(v,'sheet');
    keys.update(v,'gridValue');
    keys.pump();
    keys.stop();
    assert.equal(loads(),1);
    assert.deepEqual(calls,[]);
    assert.deepEqual(actions,[]);
  }
});
