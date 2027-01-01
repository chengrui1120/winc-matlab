'use strict';

// Winc 0.4 doesn't forward Ctrl combinations or F-keys to canvasFrame. Ask Windows
// for these shortcuts only while Winc reports focus on this grid. Never
// bind them in plugin.json for .m files: that would override the editor.
const HOTKEY = 0x312, REMOVE = 1, NO_REPEAT = 0x4000, CTRL = 2, SHIFT = 4;
const sheet = {
  gridCopy:[0x43,CTRL], gridPaste:[0x56,CTRL], gridSelectAll:[0x41,CTRL],
  gridUndo:[0x5a,CTRL], gridRedo:[0x59,CTRL],
  gridF2:[0x71,0], gridMenu:[0x79,SHIFT]
};
const keys = {...sheet,gridSave:[0x53,CTRL]};
// The Windows launcher passes the original host PID. Direct Node launches
// still use the parent, including local plugin development in Winc.
const hostPid = Number(/^--winc-host-pid=(\d+)$/.exec(process.argv[2])?.[1] ?? process.ppid);
function win32() {
  if (process.platform!=='win32' || !['x64','arm64'].includes(process.arch)) return null;
  const {dlopen}=require('node:ffi');
  const i='int32',u='uint32',h='uint64',buf='buffer';
  const sig=(ret,...args)=>({return:ret,arguments:args});
  const {lib,functions:f}=dlopen('user32.dll',{
    GetForegroundWindow:sig(h), GetWindowThreadProcessId:sig(u,h,buf),
    RegisterHotKey:sig(i,h,i,u,u), UnregisterHotKey:sig(i,h,i),
    PeekMessageW:sig(i,buf,h,u,u,u)
  });
  const message=Buffer.alloc(48),pid=Buffer.alloc(4);
  return {
    lib,
    foreground(){
      const hwnd=f.GetForegroundWindow();
      return hwnd && f.GetWindowThreadProcessId(hwnd,pid) && pid.readUInt32LE()===hostPid ? hwnd : null;
    },
    bind(id,vk,flags){return !!f.RegisterHotKey(0n,id,flags,vk);},
    release(id){f.UnregisterHotKey(0n,id);},
    next(){return f.PeekMessageW(message,0n,HOTKEY,HOTKEY,REMOVE)?message.readUInt32LE(16):null;}
  };
}

function createShortcuts(run,load=win32) {
  let api, focus, target, timer;
  const registered=new Map();
  function stop() {
    clearInterval(timer);
    timer=focus=target=null;
    for (const id of registered.keys()) api.release(id);
    registered.clear();
    if (api) while (api.next()!==null) {} // forget queued events from the old grid
  }
  function pump() {
    try {
      if (!focus || focus.view.file!==focus.file || target!==api.foreground()) return stop();
      let id;
      while (focus && (id=api.next())!==null) {
        const action=registered.get(id);
        if (target!==api.foreground()) return stop();
        if (action) run(focus.view,action);
      }
    } catch { stop(); }
  }
  function update(view,control) {
    if (!control && focus?.view!==view) return;
    const actions=[];
    const active=view?.data?.gridReady && !view.confirm;
    if (active && control==='sheet') actions.push(...Object.keys(sheet));
    // A standalone MAT tab participates in Winc's own dirty/save protocol.
    if (active && (control==='sheet' || control==='gridValue' || control==='matBlank') && view.file &&
        (view.page!=='mat' || control==='gridValue')) actions.push('gridSave');
    const sameFile=focus && focus.view===view && focus.file===view.file;
    if (sameFile && focus.control===control && focus.actions===actions.join()) return;
    if (!actions.length) return stop();
    try {
      if (api===undefined) api=load();
      const hwnd=api?.foreground();
      // While MATLAB validates an edit the blank canvas briefly owns focus.
      // Keep the save-only binding and any queued save for this same file.
      const keepSave=sameFile && target===hwnd && focus.actions==='gridSave' && actions.includes('gridSave');
      if (!keepSave) stop();
      if (!hwnd) return;
      target=hwnd;
      focus={view,file:view.file,control,actions:actions.join()};
      for (const action of actions) {
        const [vk,modifiers]=keys[action], id=0x4500+vk;
        if (registered.has(id)) continue;
        if (api.bind(id,vk,NO_REPEAT|modifiers)) registered.set(id,action);
      }
      if (!registered.size) return stop();
      timer ??= setInterval(pump,10);
      timer.unref();
    } catch { stop(); api=null; } // Older Node versions retain the More menu.
  }
  return {update,stop,pump};
}
module.exports={createShortcuts};
