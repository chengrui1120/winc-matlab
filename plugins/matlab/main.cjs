'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { Session } = require('./session.cjs');
const { render, ROWS, COLS, NAMES } = require('./views.cjs');
const { program } = require('./editor.cjs');
const grid = require('./grid.cjs');
const split = require('./split.cjs');
const desk=require('./desk.cjs');
const {complete,signature}=require('./command.cjs');
const recovery=require('./recovery.cjs').createRecovery();
const historyByName=new Map();
function history(name) {
  if (!historyByName.has(name)) historyByName.set(name,{undo:[],redo:[]});
  return historyByName.get(name);
}
function track(name,token) {
  if (!token) return historyByName.delete(name);
  const h=history(name);
  h.redo=[];
  h.undo.push(token);
  if (h.undo.length>50) h.undo.shift();
}
const {stamp,commit}=require('./matfile.cjs');
const {stage,overlay,parseBlock}=require('./drafts.cjs');
const {createShortcuts}=require('./sheetkeys.cjs');
const shortcuts=createShortcuts((v,id)=>{
  if (pages.get(v.tab)!==v || !v.data?.gridReady || v.confirm) return;
  click(v,id).catch(report);
});

let seq = 0, exiting = false, dirty, buffer = Buffer.alloc(0);
const pending = new Map(), pages = new Map();
const state = {
  settings:{}, vars:[], log:'', prompts:[], history:[], busy:'', root:os.homedir(), hasRun:false,
  engine:new Session(append, reason => {
    if (state.question) endQuestion();
    state.hasRun = false;
    state.vars = [];
    historyByName.clear();
    state.message = state.error = state.location = null;
    for (const v of pages.values()) {
      v.savedBase = v.zoom = null;
      v.variableTabs=[];
      v.notice = v.confirm = null;
      if (!v.file) { resetDraft(v); v.data = null; }
    }
    if (reason && !state.busy) report(Error(reason));
    redraw();
  })
};

// A MATLAB input() request borrows the existing prompt. Never interpret the
// answer as another top-level command or add it to command history.
const hasPrompt=v=>['results','lab','console','workspace'].includes(v.page);
state.engine.onQuestion=question=>{
  if (![...pages.values()].some(hasPrompt)) {
    state.engine.answer('',true);
    return;
  }
  state.question=question;
  for (const v of pages.values()) if (hasPrompt(v)) {
    v.savedCommand=v.fields.command || '';
    field(v,'command','');
  }
  redraw();
  const targets=[...pages.values()].reverse().filter(hasPrompt);
  for (const x of targets) {
    if (x.zoom) {x.zoom=null;show(x);}
    focusCommand(x);
  }
};
function endQuestion() {
  state.question=null;
  for (const v of pages.values()) if (hasPrompt(v)) {
    field(v,'command',v.savedCommand || '');
    delete v.savedCommand;
  }
}
function answerQuestion(text,cancel=false) {
  const previous=state.question;
  if (!previous || !state.engine.answer(text,cancel)) return;
  endQuestion();
  append((previous.prompt || '? ')+(cancel?'[已取消]':text)+'\n');
  redraw();
}
function writeRpc(message) {
  if (exiting) return;
  const body = Buffer.from(JSON.stringify({jsonrpc:'2.0',...message}));
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: '+body.length+'\r\n\r\n'),body]));
}
function send(method,params,id) {writeRpc({method:'winc/'+method,params,id});}
function ask(method,params) {
  return new Promise((resolve,reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('等待 Winc 响应超时。'));
    },method==='getEditor' ? 15000 : ['runCommand','focus'].includes(method) ? 2500 : 180000);
    pending.set(id,{resolve,reject,timer});
    send(method,params,id);
  });
}
const address = v => ({page:v.page,tab:v.tab});
function focusCommand(v) {
  // Winc rejects this when the user already moved to another pane.
  if (pages.get(v.tab)===v && !v.zoom)
    ask('focus',{...address(v),id:'command',at:'end'}).catch(()=>{});
}
function show(v,redrawGrid=true) {
  if (pages.get(v.tab) !== v) return;
  if (!v.data?.gridReady || v.confirm) shortcuts.update(v,null);
  if (v.data && !v.quick) desk.remember(v);
  const wide = ['results','lab'].includes(v.page) || v.data?.columns?.length>5;
  send('render',{...address(v),...(wide ? {width:'wide'} : {}),nodes:render(v,state)});
  if (redrawGrid && v.data?.gridReady && !v.quick) send('redrawCanvas',{...address(v),id:'sheet'});
}
function redraw() {
  clearTimeout(dirty); dirty = null;
  if (exiting) return;
  for (const v of pages.values()) show(v);
  const live = state.engine.state === 'ready';
  send('setStatus',{id:'session',text:state.busy || (live?'MATLAB R'+state.engine.release:null),
    tooltip:(live ? (state.engine.mode==='engine'?'Engine':'批处理')+' · ' : '')+'单击定位到命令行'});
}
function clearTranscript() {
  state.log='';
  state.prompts=[];
}
function append(s,prompt=false) {
  const part=s.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
  if (prompt) {
    const start=state.log.length+part.indexOf('>> ');
    state.prompts.push({start,end:state.log.length+part.trimEnd().length});
  }
  const combined=state.log+part, skip=combined.length-28000;
  state.log=combined.slice(-28000);
  if (skip>0) state.prompts=state.prompts.filter(p=>p.end>skip)
    .map(p=>({start:Math.max(0,p.start-skip),end:p.end-skip}));
  if (!dirty) dirty = setTimeout(redraw,160);
}
function report(err) {
  if (exiting || err.code==='SESSION_STOPPED' || err.reported) return;
  if (err instanceof Error) err.reported=true;
  const message = String(err.message || err).trim();
  state.error = message;
  state.location = err.location;
  append('\n'+message+'\n');
  send('notify',{level:'error',message:message.split('\n').slice(0,2).join(' ').slice(0,240)});
  redraw();
}
function field(v,id,value) {
  v.fields[id] = value;
  send('setInput',{...address(v),id,value});
}
function resetDraft(v) {
  v.quick = null;
  v.gridEditing = v.drag = v.range = null;
  delete v.fields.gridValue;
  for (const id of ['cell','position']) {
    if (v.fields[id] && v.data) field(v,id,'');
    delete v.fields[id];
  }
}
function create(p) {
  const v = {page:p.page,tab:p.tab,width:p.width,height:p.height,document:p.preview?.document,fields:{},vars:[],offset:0,trail:[],
    script:p.page==='results' && !p.remote && p.path && /\.m$/i.test(p.path) ? p.path : null,
    figPath:p.page==='fig' && !p.remote && p.path && /\.fig$/i.test(p.path) ? p.path : null,
    file:p.page==='mat' && !p.remote && p.path && /\.mat$/i.test(p.path) ? p.path : null};
  if (pages.has(p.tab)) shortcuts.update(pages.get(p.tab),null);
  pages.set(p.tab,v);
  if (v.page==='mat' && v.file) v.boundFile=v.file;
  // Winc can recreate a script's preview after switching tabs. Keep the
  // unsaved file reachable without retaining a hidden canvas or reading it.
  if (v.script) {
    const script=fileKey(v.script);
    for (const book of books.values()) {
      if (!book.edits.length || book.preview?.script!==script) continue;
      v.savedMat={file:book.preview.file,book,trusted:book.version,reload:true,
        vars:[],data:null,trail:[],offset:0,tsv:false,filter:''};
    }
  }
  show(v);
  if (v.page==='results' && state.promptTarget!=null && v.document===state.promptTarget) {
    state.promptTarget=null;
    focusCommand(v);
  }
}
// Only retain navigation for the workspace. Commands can replace variables
// while the MAT tab is active, so read the current slice when returning.
function rememberBase(v) {
  if (v.file || !['results','lab'].includes(v.page)) return;
  const {data,trail,offset,last,tsv}=v;
  const at=data && desk.location(v);
  v.savedBase={name:data?.name,at,trail,offset,last,tsv,filter:v.fields.filter || ''};
}
async function workspace(v) {
  if (!v.file) return;
  const saved=v.savedBase;
  source(v,null);
  if (!saved) return;
  const {name,at,trail,offset,last,tsv,filter}=saved;
  Object.assign(v,{offset,last});
  field(v,'filter',filter);
  if (name && state.vars.some(x=>x.name===name)) {
    await work('读取 '+name+'…',async()=>{
      try {
        await detail(v,name,trail,at);
        v.tsv=tsv;
      } catch (error) {
        // A script can replace a struct or shrink an array while on the MAT tab.
        if (state.engine.state!=='ready' || (!trail.length && at.row===1 && at.col===1 && at.slice===1)) throw error;
        await detail(v,name,[],{});
      }
    });
  } else show(v);
}
function source(v,file) {
  // Remember only the last confirmed file and its visible page. No arrays
  // are loaded into MATLAB's base workspace when toggling this view.
  if (file) rememberBase(v);
  else v.savedBase=null;
  if (['results','lab','mat'].includes(v.page) && v.file && v.trusted && v.file!==file) {
    const {file:previous,trusted,vars,data,trail,offset,last,tsv,range} = v;
    v.savedMat = {file:previous,trusted,book:v.book,vars,data,trail,offset,last,tsv,range,filter:v.fields.filter || ''};
  }
  resetDraft(v);
  if (v.fields.filter) field(v,'filter','');
  Object.assign(v,{file,book:null,trusted:false,vars:[],data:null,trail:[],offset:0,tsv:false,last:null,notice:null,confirm:null});
  show(v);
}
function resumeMat(v) {
  if (!['results','lab','mat'].includes(v.page) || v.file || !v.savedMat) return;
  const {filter,reload,...saved} = v.savedMat;
  v.savedMat = null;
  let unchanged = false;
  try { unchanged = stamp(saved.file)===saved.trusted; }
  catch { /* Moved or unavailable files must also lose their trusted state. */ }
  if (!unchanged) return source(v,saved.file);
  rememberBase(v);
  resetDraft(v);
  Object.assign(v,saved,{notice:null,confirm:null});
  field(v,'filter',filter);
  if (reload) return work('读取变量…',()=>refresh(v));
  show(v);
}
function trusted(v) {
  if (!v.file) return;
  if (!v.trusted || v.trusted !== stamp(v.file)) {
    if (v.book?.edits.length) throw Error('原文件已在外部更改，未覆盖。可在“更多”中放弃修改。');
    source(v,v.file);
    throw Error('MAT 文件已更改，请重新确认来源。');
  }
  return v.file;
}
// A newly typed character can require a MATLAB font request. Serialize that
// with edits and commands: the worker has one request slot.
let queue=Promise.resolve();
function query(req) {
  const run=queue.then(()=>state.engine.request(req));
  queue=run.catch(()=>{});
  return run;
}

async function work(label,run) {
  if (state.busy) throw Error('MATLAB 正在执行任务，请等待完成。');
  state.busy = state.engine.state==='off' ? '正在启动 MATLAB…' : label;
  state.error = state.message = state.location = null;
  for (const v of pages.values()) v.confirm = v.notice = null;
  redraw();
  try {
    if (state.engine.state === 'off') {
      await state.engine.start(state.settings.executable,state.settings.useEngine===true);
      if (state.engine.fallbackReason)
        append('Engine 未能启动，已切换到批处理模式。结束会话会清空工作区。\n');
      // A project folder can shadow MATLAB functions. Leave MATLAB in the
      // bridge folder for every passive operation, including the first list.
      state.hasRun = false;
      state.vars = (await query({op:'list',nativeFigures:state.settings.nativeFigures!==false})).variables;
      state.busy = label;
      redraw();
    }
    await run();
  } finally {
    state.busy = '';
    redraw();
  }
}
async function sync() {
  state.vars = (await query({op:'list'})).variables;
  for (const v of pages.values()) if (!v.file) desk.prune(v,state.vars);
  for (const v of pages.values()) if (!v.file && v.data) {
    if (!state.vars.some(x => x.name === v.data.name)) { resetDraft(v); v.data = null; continue; }
    try { await detail(v); }
    catch { resetDraft(v); v.data = null; }
  }
}
async function detail(v,name=v.data.name,trail=v.trail,at=v.data || {}) {
  const interactive = state.canvas && v.page!=='workspace' && !v.plain;
  const edits=v.book?.edits.filter(edit=>edit.name===name);
  const size=interactive?desk.extent(v,state,at):{rows:ROWS,cols:COLS};
  const prev=v.data, oldFile=v.file;
  const data = await query({op:'page',name,file:trusted(v),path:trail.join(''),
    ...(edits?.length ? {edits} : {}),
    row:at.row || 1,col:at.col || 1,slice:at.slice || 1,...size});
  if (v.file!==oldFile || prev!==v.data) return;
  data.capacity=size;
  if (trail.length) data.parent=at.parent ??
    (prev?.name===name && prev.path===data.path ? prev.parent : undefined);
  if (!v.data || ['name','path','slice','size','class','row','col'].some(k=>v.data[k]!==data[k])) resetDraft(v);
  if (v.book) applyPage(data,v.book);
  if (interactive) {
    try { await grid.prepare(data,query); }
    catch (err) { append('\n交互表格不可用，已切换到标准表格。'+err.message.slice(0,120)+'\n'); }
  }
  if (v.gridEditing) {
    v.gridEditing=null;
    delete v.fields.gridValue;
  }
  v.data = data; v.trail = trail; v.last = name;
  if (data.gridReady && at.selection && at.slice===data.slice)
    v.range=grid.relative(data,at.selection);
  if (v.range && !desk.validRange(data,v.range)) v.range=null;
}
async function refresh(v) {
  if (v.file) {
    v.vars = (await query({op:'list',file:trusted(v)})).variables;
    desk.prune(v,v.vars);
    if (v.data) await detail(v);
  } else await sync();
}
function setWorkspace(place) {
  const folder=place?.path;
  state.root=!place?.remote && typeof folder==='string' && path.isAbsolute(folder) ? folder : os.homedir();
  // A notification changes the next execution's default, never MATLAB's cwd.
  state.hasRun=false;
}
// File dialogs and completions should never start in the bridge folder.
function workingFolder() {
  return (state.hasRun && state.engine.cwd) || state.root;
}
// The system picker remembers unrelated folders. Offer files next to this
// script first. Listing collects names only. Opening still requires trust.
async function chooseData(v,ext) {
  const folder = v.script ? path.dirname(v.script) : workingFolder();
  const suffix = '.'+ext;
  const title = '打开 '+ext.toUpperCase();
  const names = [];
  if (folder && path.isAbsolute(folder) && (v.script || folder!==os.homedir())) {
    try {
      const entries = await fs.promises.opendir(folder);
      for await (const file of entries) {
        if (file.isFile() && file.name.toLowerCase().endsWith(suffix)) names.push(file.name);
        if (names.length>=998) break;
      }
    } catch { /* Still offer the native picker if the source folder moved. */ }
  }
  if (pages.get(v.tab)!==v) return;
  names.sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
  const items = names.map(label=>({label,detail:folder}));
  items.push({label:'浏览其他位置…'},{label:'输入文件路径…'});
  const {index} = await ask('showPick',{title,placeholder:'按文件名筛选，Enter 选择',items});
  if (!Number.isInteger(index) || pages.get(v.tab)!==v) return;
  if (names[index]) return path.join(folder,names[index]);
  if (index===names.length+1) {
    const {value} = await ask('showInput',{title:title+' · 完整路径',placeholder:'选择本地 '+suffix+' 文件'});
    if (!value?.trim()) return;
    const file = value.trim().replace(/^"|"$/g,'');
    if (!path.isAbsolute(file) || !file.toLowerCase().endsWith(suffix)) throw Error('请输入本地 '+suffix+' 文件的完整路径。');
    return file;
  }
  const {paths} = await ask('chooseFile',{title,extensions:[ext],multiple:false});
  return paths?.[0];
}
async function openNative(v,file) {
  if (!file || !path.isAbsolute(file) || !/\.fig$/i.test(file)) throw Error('请选择本地 FIG 文件。');
  await work('打开图窗…',async()=>{
    const result=await query({op:'figNative',file});
    state.message=result.message;
    if (v.page==='fig') v.notice=state.message;
    await sync();
  });
}
async function chooseFigure(v,file) {
  file ||= await chooseData(v,'fig');
  if (file && pages.get(v.tab)===v)
    confirm(v,'FIG 可能执行代码。信任并在 MATLAB 中打开 '+file+'？',()=>openNative(v,file));
}
async function more(v) {
  const d = v.data, file=v.file;
  const options=[];
  if (v.trusted && v.book?.edits.length) options.push(['gridSave','保存 MAT   Ctrl+S'],['gridUndo','撤销上次修改'],['gridDiscard','放弃全部修改']);
  if (v.trusted && v.book?.redo?.length) options.push(['gridRedo','重做   Ctrl+Y']);
  if (d?.gridReady) {
    if (!file) {
      const h=history(d.name);
      if (h.undo.length) options.push(['gridUndo','撤销   Ctrl+Z']);
      if (h.redo.length) options.push(['gridRedo','重做   Ctrl+Y']);
    }
    const {r,c}=grid.bounds(v);
    const token=d.links[r]?.[c];
    if (token) options.push(['link:'+[...new Set(d.links.flat().filter(Boolean))].indexOf(token),
      ['table','timetable'].includes(d.class) && !token.endsWith('}')?'打开列 '+d.columns[c]:'展开所选内容']);
    options.push(['gridCopy','复制   Ctrl+C']);
    if (grid.editable(v)) options.push(['gridPaste','粘贴   Ctrl+V'],['gridF2','编辑原值   F2'],['matrix:fill','填充选区…']);
    if (!file && !d.path && d.slices===1 && /^(u?int(8|16|32|64)|double|single|logical)$/.test(d.class)) {
      options.push(['matrix:insertRows','在上方插入行'],['matrix:insertCols','在左侧插入列'],
        ['matrix:deleteRows','删除所选行'],['matrix:deleteCols','删除所选列'],['matrix:transpose','转置']);
    }
    if (d.totalRows>d.data.length || d.totalCols>d.columns.length || d.slices>1 || d.row>1 || d.col>1)
      options.push(['position','跳转到…']);
    options.push(['tsv',v.tsv?'收起文本':'查看 TSV']);
    if (file && !d.path && !v.book?.edits.length) options.push(['gridDuplicate','编辑工作区副本']);
    if (!file && !d.path && d.slices===1 && /^(u?int(8|16|32|64)|double|single|logical)$/.test(d.class))
      options.push(['plot','绘图']);
  }
  if (file) {
    if (v.trusted && v.vars.length && !v.book?.edits.length) options.push(d?['loadOne','载入 '+d.name+' 到工作区']:['load','全部载入工作区']);
    if (v.page!=='mat') options.push(['choose','切换 MAT…']);
  }
  if (!file && d && !d.path) options.push(['rename','重命名'],['csv','导出 CSV'],['saveOne','另存变量为 MAT'],['clear','删除变量']);
  if (!file && state.vars.length) options.push(['save','另存工作区为 MAT']);
  options.push(['figChoose','打开 FIG…']);
  if (!file && state.vars.length) options.push(['clearAll','清空工作区']);
  const {index}=await ask('showPick',{title:'更多操作',items:options.map(([,label])=>({label}))});
  if (Number.isInteger(index) && options[index] && pages.get(v.tab)===v && d===v.data && file===v.file)
    return click(v,options[index][0]);
}
async function execute(req,label,root=state.root) {
  await work('运行中…', async () => {
    if (root!==state.root) throw Error('项目已切换，请在当前项目中重新运行。');
    historyByName.clear();
    for (const v of pages.values()) {
      if (!v.file && v.data && v.fields.cell) field(v,'cell','');
    }
    if (req.op==='eval' && /^\s*clc\s*;?\s*$/.test(req.code)) clearTranscript();
    else {
      state.log=state.log.trimEnd();
      append((state.log?'\n':'')+'>> '+label+'\n',true);
    }
    const start = Date.now();
    state.executing=true;
    redraw();
    const before=state.engine.cwd;
    if (!state.hasRun && !req.cwd) req={...req,cwd:fs.existsSync(root) ? root : os.homedir()};
    let completed=false;
    try { await query(req); completed=true; }
    catch (err) {
      if (err.code!=='INTERRUPTED') throw err;
      state.message='已中断';
      append('\n已中断。\n');
      return;
    } finally {
      if (state.question) endQuestion();
      state.executing=false;
      if (state.engine.state==='ready') {
        // A failed or interrupted initial cd must not strand later commands
        // in the bridge. Keep a user's own cd even if their code then threw.
        if (root===state.root && (completed || state.engine.cwd!==before)) state.hasRun=true;
        await sync();
      }
    }
    const msg = '完成 · '+((Date.now()-start)/1000).toFixed(2)+' s';
    state.message = msg;
    if (![...pages.values()].some(v=>v.page==='results') && (!pages.size || req.op === 'run'))
      send('notify',{message:msg+'   点击状态栏数据库图标查看工作台'});
  });
}
async function splitEditor(doc) {
  const split = () => ask('runCommand',{command:'showPreviewSplit'}).catch(()=>null);
  let result = await split();
  // Winc keeps focus on the tree after a double-click. Re-activate the
  // already open text tab without a cursor jump, never an unrelated file.
  if (result?.ran===false) {
    const active = await ask('getEditor',{text:false}).catch(()=>null);
    if (active && !active.remote && active.path===doc.path &&
        active.document===doc.document && active.revision===doc.revision) {
      send('openFile',{path:doc.path,view:'text'});
      result = await split();
    }
  }
  if (!result?.ran) send('notify',{message:'点代码区后按 Shift+Alt+2，或点击标签栏的分层图标查看结果。'});
}
async function showPrompt() {
  const visible=[...pages.values()].reverse().filter(x=>['results','lab','console'].includes(x.page));
  for (const x of visible) {
    if (x.gridEditing || x.applying) await finishCell(x);
    if (x.zoom) {x.zoom=null;show(x);}
    try {
      const result=await ask('focus',{...address(x),id:'command',at:'end'});
      if (result?.focused!==false) return;
    } catch {}
  }
  const doc=await ask('getEditor',{text:false}).catch(()=>null);
  if (doc?.path && !doc.remote && /\.m$/i.test(doc.path)) {
    state.promptTarget=doc.document;
    const timeout=setTimeout(()=>{if(state.promptTarget===doc.document) state.promptTarget=null;},3000);
    timeout.unref();
    await splitEditor(doc);
    return;
  }
  send('notify',{message:'请用 Ctrl+Alt+M 打开 MATLAB 工作台。'});
}
async function action(p) {
  if (p.action==='command') return showPrompt();
  if (!['run','selection','section'].includes(p.action)) return;
  const root=state.root;
  for (const v of pages.values()) if (v.gridEditing || v.applying) await finishCell(v);
  const disk = p.action==='run' && p.context?.target==='file' && p.context.path;
  const doc = disk ? null : await ask('getEditor',{text:p.action!=='run'});
  const req = program(p.action,p.context||{},doc,state.settings.follow!==false);
  if (state.busy) throw Error('MATLAB 正在执行任务，请等待完成。');
  if (state.settings.autoSplit!==false && doc?.path && !doc.remote &&
      path.resolve(doc.path).toLowerCase()===path.resolve(p.context?.path || doc.path).toLowerCase()) {
    await splitEditor(doc);
  }
  for (const v of pages.values()) if (v.page==='results' && doc && (!v.document || v.document===doc.document)) {
    v.zoom = null;
    if (v.file && !v.gridEditing) source(v,null);
  }
  await execute(req,req.file ? path.basename(req.file) : req.code,root);
}
function fillCommand(v,code,cursor=null,hint=signature(code)) {
  v.completion=cursor;
  v.commandHint=hint;
  field(v,'command',code);
  show(v,false);
  focusCommand(v);
}
function recall(v,key) {
  if (!state.history.length || /[\r\n]/.test(v.fields.command || '')) return;
  if (!v.recall) {
    if (key!=='up') return;
    v.recall={index:-1,draft:v.fields.command || '',items:state.history.filter(x=>!/[\r\n]/.test(x))};
  }
  const cursor=v.recall;
  cursor.index=Math.min(cursor.items.length-1,cursor.index+(key==='up'?1:-1));
  if (cursor.index<0) v.recall=null;
  fillCommand(v,v.recall ? cursor.items[cursor.index] : cursor.draft);
}
async function command(code,v) {
  if (v) focusCommand(v);
  if (!code?.trim() || state.busy) return;
  if (v) { v.recall=v.completion=null;v.commandHint='';field(v,'command',''); }
  state.history = [code,...state.history.filter(x=>x!==code)].slice(0,100);
  await execute({op:'eval',code},code);
}
async function change(req,afterSync) {
  await work('处理中…',async () => {
    const result = await query(req);
    if (req.history || req.op==='matrix') track(req.name,result.token);
    if (['clearAll','clear','rename','load'].includes(req.op)) historyByName.clear();
    state.message = result.message;
    await sync();
    afterSync?.(result);
  });
}
function confirm(v,message,fn) {
  v.confirm = {message,fn};
  show(v);
}
function focusGrid(v,id='sheet') {
  if (pages.get(v.tab)===v && v.data?.gridReady)
    ask('focus',{...address(v),id,at:'end'}).catch(()=>{});
}
function beginEdit(v,initial='',preserve=false) {
  const d=v.data;
  if (!d?.gridReady || state.busy || v.confirm) return;
  const {r,c}=grid.bounds(v);
  if (!grid.editable(v,c,r)) {
    const link=d.links[r]?.[c];
    if (link) return click(v,'link:'+[...new Set(d.links.flat().filter(Boolean))].indexOf(link));
    return send('notify',{message:'此单元格只读，可框选复制。'});
  }
  if (v.file) trusted(v);
  v.range=grid.selected(r,c);
  if (preserve) {
    initial=(d.raw || d.data)[r][c];
    if (/[\r\n\t]/.test(initial)) throw Error('多行值请在命令行修改。');
  }
  v.fields.gridValue=initial;
  v.gridEditing={data:d,r,c,file:v.file,version:v.trusted,oldSelected:!initial,preserve,initial};
  show(v);
  field(v,'gridValue',initial);
  focusGrid(v,'gridValue');
}
function duplicateForEdit(v) {
  const d=v.data, file=trusted(v), range=v.range;
  if (!file || !d || d.path) return;
  confirm(v,'将 '+d.name+' 完整载入工作区副本进行编辑？同名变量会保留，原 MAT 不会被写入。',async()=>{
    if (d!==v.data || file!==trusted(v)) return;
    await work('创建可编辑副本…',async()=>{
      const result=await query({op:'duplicate',file,name:d.name});
      await sync();
      if (pages.get(v.tab)!==v) return;
      source(v,null);
      await detail(v,result.name,[],d);
      v.range=range;
      state.message=result.message;
    });
  });
}
// Buffers belong to a file version, not to a particular variable or viewport.
const books=new Map();
const fileKey=file=>file && path.resolve(file).toLowerCase();
function bindBook(v) {
  const key=fileKey(v.file);
  let book=books.get(key);
  if (book && book.version!==v.trusted && !book.edits.length) book=null;
  if (!book) {
    book={key,version:v.trusted,edits:[],redo:[],file:v.file};
    try {
      const prior=recovery.find(v.file,v.trusted);
      if (prior) {
        book.edits=prior.edits;
        if (v.script) book.preview={script:fileKey(v.script),file:v.file};
        recovery.save(v.file,book.version,book.edits);
        recovery.clear(v.file,prior.id);
        send('notify',{message:'已恢复 '+book.edits.length+' 处未保存的 MAT 修改。Ctrl+S 写回文件。'});
      }
    } catch (err) {send('notify',{level:'warning',message:'读取恢复草稿失败。'+err.message});}
    books.set(key,book);
  }
  v.book=book;
  if (book.version!==v.trusted) {
    v.trusted=false;
    throw Error('文件已在外部更改，旧草稿未写入。请先核对修改。');
  }
}
function persistBook(book) {
  try {
    recovery.save(book.file,book.version,book.edits);
    book.unprotected=false;
  } catch (err) {
    if (!book.unprotected) send('notify',{level:'warning',message:book.edits.length?
      '草稿仅保存在内存，请及时按 Ctrl+S。'+err.message:'清理旧草稿失败。'+err.message});
    book.unprotected=true;
  }
}
function nativeDirty(v,dirty) {
  if (v.page!=='mat' || !v.boundFile) return;
  // Winc accepts a save response only for the revision it requested. A
  // blur during that same save is included in the batch being committed.
  if (v.hostSave) { v.hostSave.changed=true; return; }
  v.revision=(v.revision || 0)+1;
  send('setDirty',{...address(v),version:v.revision,dirty,edits:[]});
}
function applyPage(data,book) {
  if (!data || !book || data.class==='struct') return;
  // A freshly expanded container already reflects its descendants. Replaying
  // older parent text over it would hide later edits to individual characters.
  if (!data.original) data.original={data:data.data,raw:data.raw,applied:data.editsApplied?book.edits.length:0};
  data.data=data.original.data.map(row=>row.slice());
  data.raw=data.original.raw?.map(row=>row.slice());
  overlay(data,book.edits,data.original.applied);
}
function reflectBook(book,native=true) {
  for (const other of pages.values()) {
    if (other.book===book) applyPage(other.data,book);
    if (other.savedMat?.book===book) applyPage(other.savedMat.data,book);
    if (native && fileKey(other.boundFile)===book.key && other.book===book)
      nativeDirty(other,book.edits.length>0);
  }
}
async function acceptFileEdit(v,req,clipboard) {
  const {book,data}=v,file=trusted(v);
  if (!book || v.trusted!==book.version) throw Error('请先刷新 MAT 文件。');
  await work('更新中…',async()=>{
    if (clipboard) req.text=(await query({op:'gridPaste',preview:true})).text;
    const next=book.edits.slice();
    const size=stage(next,req,data);
    // Editing a cell may resize text or turn [] into a typed scalar. Validate
    // both the container and its child against the current unsaved contents.
    const priorEdits=['cell','table','timetable'].includes(req.expectedClass) || req.path?.endsWith('}')
      ? book.edits.filter(e=>e.name===req.name) : undefined;
    const validation=await query({...req,op:'fileValidate',file,priorEdits});
    if (validation.writtenRows!==size.rows || validation.writtenCols!==size.cols)
      throw Error('粘贴范围不一致，请检查行列。');
    if (v.book!==book || v.data!==data || file!==trusted(v))
      throw Error('选区已变化，未应用本次修改。');
    book.edits=next;
    book.redo=[];
    persistBook(book);
    if (v.script) book.preview={script:fileKey(v.script),file};
    const r=req.row-data.row,c=req.col-data.col;
    v.range={r,c,y:r+size.rows-1,x:c+size.cols-1};
    v.gridEditing=null;
    delete v.fields.gridValue;
    reflectBook(book);
    if (/[^\x00-\x7f]/.test(req.text)) await grid.prepare(data,query).catch(()=>{});
  });
}
async function saveBook(v,host=false) {
  const {book}=v;
  if (!v.file || !book?.edits.length) return;
  const file=trusted(v),version=book.version,edits=book.edits;
  const active=()=>pages.get(v.tab)===v && v.book===book && v.file===file &&
    v.trusted===version && book.edits===edits && !exiting;
  if (!active()) throw Error('请先刷新 MAT 文件。');
  await work('保存 MAT…',async()=>{
    const saved=await commit(file,version,async target=>{
      const result=await query({op:'fileBatch',file,target,edits});
      const last=parseBlock(edits.at(-1).text,edits.at(-1).literal);
      if (result.count!==edits.length || result.writtenRows!==last.length || result.writtenCols!==last[0].length)
        throw Error('写入范围与修改不一致，原文件未修改。');
      return result;
    },active);
    book.version=saved.version;
    book.edits=[];
    book.redo=[];
    persistBook(book);
    delete book.preview;
    state.message='已保存 '+path.basename(file);
    for (const other of pages.values()) {
      if (other.savedMat?.book===book) {
        // Its old page is no longer authoritative. Reload it on return.
        other.savedMat.reload=true;
        other.savedMat.trusted=saved.version;
      }
      if (other.book!==book || other.trusted!==version) continue;
      other.trusted=saved.version;
      if (other.page==='mat' && !(host && other===v)) nativeDirty(other,false);
      const editing=other.gridEditing,value=other.fields.gridValue;
      try {
        await refresh(other);
        if (editing && other.data) {
          other.gridEditing={...editing,data:other.data,version:saved.version};
          other.fields.gridValue=value || '';
        }
      } catch (err) {
        source(other,file);
        send('notify',{message:'已保存，请重新打开文件。'+err.message});
      }
    }
  });
  if (!host) focusGrid(v);
}
async function undoBook(v,all=false,host=false,redo=false) {
  const book=v.book;
  if (!book || !(redo?book.redo.length:book.edits.length)) return;
  if (state.busy) throw Error('操作尚未完成。');
  if (!all) trusted(v);
  const edit=all ? null : (redo ? book.redo : book.edits).at(-1);
  if (all) {book.edits=[];book.redo=[];}
  else if (redo) {book.redo.pop();book.edits=[...book.edits,edit];}
  else {book.redo.push(edit);book.edits=book.edits.slice(0,-1);}
  persistBook(book);
  if (book.edits.length && v.script) book.preview={script:fileKey(v.script),file:v.file};
  if (!book.edits.length) delete book.preview;
  reflectBook(book,!host);
  if (all) {
    let current=false;
    try { current=v.trusted && stamp(v.file)===book.version; }
    catch { /* The file may have been moved or removed since editing. */ }
    if (!current) return source(v,v.file);
  }
  // A parent struct or cell can summarize edits in descendants. Its
  // original snapshot is refreshed after undo, including in other tabs.
  const affected=[];
  for (const other of pages.values()) {
    if (other.savedMat?.book===book) other.savedMat.reload=true;
    if (other.book===book && other.data && !other.gridEditing && other.trusted) affected.push(other);
  }
  if (affected.length) return work('读取变量…',async()=>{
    for (const other of affected) await detail(other);
    // History is file-wide. Keep the current tab and identify an off-tab edit.
    if (edit && v.data && edit.name!==v.data.name) {
      state.message=(redo?'已重做 ':'已撤销 ')+edit.name;
      if (v.page==='mat') v.notice=state.message;
    }
  });
  redraw();
}
async function hostFileAction(id,v,method,p) {
  try {
    if (!v || v.page!=='mat' || !v.file || !v.trusted || p.remote ||
        fileKey(v.file)!==fileKey(p.path) || fileKey(v.file)!==fileKey(v.boundFile) ||
        p.version!==v.revision) throw Error('请在当前 MAT 文件中保存，不支持另存覆盖。');
    if (v.hostSave) throw Error('正在保存，请稍后重试。');
    if (method==='winc/save') {
      const pending=v.hostSave={changed:false};
      try { await queueGrid(v,()=>saveBook(v,true)); }
      finally {
        v.hostSave=null;
        if (pending.changed && v.book?.edits.length && pages.get(v.tab)===v) nativeDirty(v,true);
      }
    } else {
      // Winc has confirmed a revert. Closing this page must not submit the
      // current input again or recreate the discarded recovery record.
      if (state.busy || v.applying || v.moving) throw Error('操作尚未完成，请稍后重试。');
      resetDraft(v);
      await undoBook(v,true,true);
    }
    writeRpc({id,result:true});
  } catch (err) {
    writeRpc({id,result:false});
    send('notify',{level:'error',message:err.message.split('\n')[0]});
  }
}
// Multiple shortcuts can arrive in one Windows message poll. Keep the
// newest promise visible to blur, pointer, tab and save handlers until
// the whole sequence completes. A failed edit cancels dependent actions.
function trackGrid(v,operation) {
  const task=operation.finally(()=>{
    if (v.applying===task) v.applying=null;
  });
  v.applying=task;
  return task;
}
function queueGrid(v,action) {
  const {file,book}=v;
  const previous=finishCell(v);
  const run=async()=>{
    if (exiting || pages.get(v.tab)!==v || v.file!==file || v.book!==book)
      throw Error('页面或文件已切换，已取消后续表格操作。');
    return action();
  };
  return trackGrid(v,previous?previous.then(run):run());
}
// One operation owns the input. A blur and a save can refer to the same cell.
function finishCell(v,step=0,focus=false) {
  if (v.applying) return v.applying;
  if (!v.gridEditing) return;
  if (state.busy || v.confirm) throw Error('正在处理上一项操作。');
  const draft=v.gridEditing;
  return trackGrid(v,gridAction(v,'gridApply',step,focus).catch(err=>{
    if (v.gridEditing===draft) {
      v.range=grid.selected(draft.r,draft.c);
      focusGrid(v,'gridValue');
    }
    throw err;
  }));
}

// Read the next window without starting a separate busy/refresh cycle.
// Keep the anchor in MATLAB coordinates while new pointer events arrive.
async function slide(v,target) {
  const d=v.data;
  if (!d?.gridReady || v.gridEditing || state.busy) return false;
  const size=desk.extent(v,state,d);
  const at={...target,slices:d.slices,slice:target.slice || d.slice};
  at.row=Math.min(Math.max(1,d.totalRows-size.rows+1),Math.max(1,at.row));
  at.col=Math.min(Math.max(1,d.totalCols-size.cols+1),Math.max(1,at.col));
  const range=target.range || grid.absolute(v);
  if (d.row!==at.row || d.col!==at.col || d.slice!==at.slice ||
      d.capacity?.rows!==size.rows || d.capacity?.cols!==size.cols) {
    await detail(v,d.name,v.trail,at);
    if (v.data===d || v.data?.name!==d.name || !v.data.gridReady) return false;
  }
  const local=grid.relative(v.data,range);
  v.range=desk.validRange(v.data,local)?local:grid.selected();
  v.drag=target.drag || null;
  return true;
}
function resizeSheet(v) {
  clearTimeout(v.reflow);
  v.reflow=setTimeout(async()=>{
    if (pages.get(v.tab)!==v || !v.data?.gridReady || v.moving || v.gridEditing || v.applying || state.busy) return;
    const d=v.data;
    try {
      if (await slide(v,d) && v.data!==d) show(v);
    } catch (err) {report(err);}
  },120);
}
function geometryOnly(p) {
  const {width,height,scale,events}=p;
  return {width,height,scale,events};
}
async function actOnFrame(v,response) {
  if (response.hover) {
    clearTimeout(v.hoverTimer);
    const d=v.data;
    v.hoverTimer=setTimeout(()=>{
      if (pages.get(v.tab)===v && v.data===d && !v.gridEditing)
        send('redrawCanvas',{...address(v),id:'sheet'});
    },2200);
    v.hoverTimer.unref();
  }
  if (response.scroll) {
    const queued=v.queued=[];
    v.moving=(async()=>{
      let action=response;
      do {
        if (action.scroll && !await slide(v,action.scroll)) return;
        if (pages.get(v.tab)!==v || !v.data?.gridReady || state.busy) return;
        if (!queued.length || action.edit || action.context) break;
        const last=queued.at(-1);
        action=grid.replay(v,{...last,events:queued.splice(0).flatMap(f=>f.events)});
      } while (action.scroll || queued.length);
      show(v);
      if (action.edit) return beginEdit(v,action.initial);
      if (action.context) return more(v);
    })().finally(()=>{v.moving=null;v.queued=null;});
    return v.moving;
  }
  if (response.edit) return beginEdit(v,response.initial);
  if (response.changed) show(v,false);
  if (response.context) return more(v);
}
async function revealCell(v,row,col,range=grid.selected(row,col)) {
  const d=v.data;
  const r=Math.max(1,row-d.data.length+1,Math.min(row,d.row));
  const c=Math.max(1,col-d.columns.length+1,Math.min(col,d.col));
  if (r!==d.row || c!==d.col) await slide(v,{row:r,col:c,range});
  else v.range=grid.relative(d,range);
}
async function advanceCell(v,step,row,col) {
  const d=v.data;
  if (step==='down') {
    await revealCell(v,Math.min(d.totalRows,row+1),col);
    return;
  }
  let index=(row-1)*d.totalCols+col-1;
  // Bound traversal through very wide read-only containers.
  for (let n=0;n<Math.min(96,d.totalRows*d.totalCols);n++) {
    index+=step;
    if (index<0 || index>=d.totalRows*d.totalCols) return;
    const r=Math.floor(index/d.totalCols)+1,c=index%d.totalCols+1;
    await revealCell(v,r,c);
    if (grid.editable(v)) {beginEdit(v);return;}
  }
}
async function undoWorkspace(v,redo) {
  if (!v.data || v.file) return;
  const name=v.data.name,h=history(name);
  const from=redo?h.redo:h.undo,to=redo?h.undo:h.redo;
  const token=from.at(-1);
  if (!token) return;
  await change({op:redo?'redo':'undo',name,token},()=>{
    from.pop();to.push(token);
  });
}
async function matrix(v,action) {
  const d=v.data,req=desk.selectRect(v);
  if (action==='fill') {
    const {value}=await ask('showInput',{title:'填充 '+grid.address(v),value:''});
    if (!value || /[\t\r\n]/.test(value) || v.data!==d || pages.get(v.tab)!==v) return;
    if (v.file) {
      if (req.rows*req.cols>4096 || (value.length+1)*req.rows*req.cols>10001)
        throw Error('请缩小填充范围，一次最多 4096 格、10000 字符。');
      const text=Array(req.rows).fill(Array(req.cols).fill(value).join('\t')).join('\n');
      await acceptFileEdit(v,{...req,text,literal:true},false);
      return focusGrid(v);
    }
    req.value=value;
  } else if (v.file || d.path) return;
  const run=async()=>{
    if (v.data!==d || v.file) return;
    await change({...req,op:'matrix',action},()=>{
      if (action!=='fill') v.range=grid.selected();
    });
    focusGrid(v);
  };
  if (action.startsWith('delete')) return confirm(v,'删除 '+d.name+' 中选定的'+(action==='deleteRows'?'行':'列')+'？',run);
  return run();
}
async function openVariable(v,name,item,quick=false) {
  v.tsv=false;
  await work('读取 '+name+'…',async()=>{
    try {await detail(v,name,item?.trail || [],item?.at || {});}
    catch (err) {
      if (!item?.trail.length) throw err;
      await detail(v,name,[],{});
    }
    if (quick && v.data?.gridReady && v.data.size==='1×1' && grid.editable(v)) v.quick=name;
  });
  if (v.quick) return beginEdit(v);
  if (v.data?.gridReady) focusGrid(v);
}
async function navigatePath(v,target) {
  const d=v.data;
  if (!d || v.quick || state.busy || v.confirm) return;
  if (target==='list') {
    resetDraft(v);
    v.data=null;v.trail=[];v.tsv=false;
    return show(v);
  }
  let depth;
  if (target==='more') {
    const items=[d.name,...v.trail].map((part,i)=>({
      label:part.replace(/^\./,''),detail:String(i+1)+' / '+(v.trail.length+1)
    }));
    const {index}=await ask('showPick',{title:'跳转到',items,selected:v.trail.length});
    if (v.data!==d || pages.get(v.tab)!==v || state.busy) return;
    depth=index;
  } else if (/^(0|[1-9]\d*)$/.test(target)) depth=Number(target);
  const dest=desk.ancestor(v,depth);
  if (!dest) return;
  const same=depth===v.trail.length;
  await work(same?'刷新数据…':'读取数据…',async()=>{
    await detail(v,d.name,dest.trail,dest.at);
    if (!same) v.tsv=false;
  });
  focusGrid(v);
}
async function tabChange(v,p,item) {
  const tabs=desk.tabs(v);
  if (state.busy || pages.get(v.tab)!==v) return show(v);
  if (item && !tabs.includes(item)) return show(v);
  if (p.property==='close' && item) {
    tabs.splice(tabs.indexOf(item),1);
    if (v.data?.name!==item.name) return show(v);
    const next=tabs[Math.min(tabs.length-1,p.value-1)];
    resetDraft(v);v.data=null;v.trail=[];
    if (next) return openVariable(v,next.name,next);
  } else if (item) return openVariable(v,item.name,item);
  resetDraft(v);v.data=null;v.trail=[];
  show(v);
}

async function gridAction(v,id,step=0,focus=true) {
  const d=v.data;
  if (!d?.gridReady || state.busy || v.confirm) return;
  const draft=v.gridEditing;
  if (id==='gridCancel') {
    if (draft) v.range=grid.selected(draft.r,draft.c);
    v.gridEditing=null;
    delete v.fields.gridValue;
    if (v.quick) {resetDraft(v);v.data=null;return show(v);}
    show(v);
    return focusGrid(v);
  }
  if (id==='gridSelectAll') {
    v.range=grid.relative(d,{r:1,c:1,y:d.totalRows,x:d.totalCols});
    return show(v);
  }
  if (id==='gridMenu') return more(v);
  if (['gridEdit','gridF2','gridPaste'].includes(id)) {
    const {row,col}=desk.selectRect(v);
    await revealCell(v,row,col);
    if (id!=='gridPaste') return beginEdit(v,'',id==='gridF2');
    if (v.data!==d) return gridAction(v,id);
  }
  if (id==='gridDuplicate') return duplicateForEdit(v);
  if (id==='gridCopy') {
    if (v.file) trusted(v);
    const region=desk.selectRect(v);
    await work('复制选区…',async()=>{
      const edits=v.book?.edits.filter(e=>e.name===d.name);
      const {tsv:text}=await query({...region,op:'range',file:trusted(v),...(edits?.length?{edits}:{})});
      await query({op:'gridCopy',text});
      state.message='已复制 '+grid.address(v);
      if (v.file && v.page!=='results') v.notice=state.message;
    });
    return focusGrid(v);
  }
  if (!['gridApply','gridPaste'].includes(id)) return;
  if (id==='gridApply' && draft?.data!==d) return;
  const {r,c}=draft || grid.bounds(v);
  if (!grid.editable(v,c,r)) throw Error('请从可编辑的单元格开始粘贴。');
  const req={name:d.name,row:d.row+r,col:d.col+c,slice:d.slice,expectedSize:d.size,expectedClass:d.class};
  if (d.path) req.path=d.path;
  if (grid.literal(d,r,c) || d.literalColumns?.some(Boolean) && (id==='gridPaste' || /[\t\r\n]/.test(v.fields.gridValue)))
    req.literal=true;
  const clipboard=id==='gridPaste';
  if (!clipboard) req.text=v.fields.gridValue;
  const quick=v.quick;
  if (!clipboard && ((!req.text && (!draft.preserve || !req.literal)) || (!req.literal && !req.text.trim()) || (draft.preserve && draft.initial===req.text))) {
    if (step==='down') step=0;
    v.gridEditing=null;
    delete v.fields.gridValue;
  } else if (v.file) {
    await acceptFileEdit(v,req,clipboard);
    if (v.range.r!==v.range.y || v.range.c!==v.range.x) step=0;
  } else {
    req.op=clipboard?'gridPaste':'paste';
    req.history=true;
    await change(req,({writtenRows:nr,writtenCols:nc})=>{
      if (!v.data?.gridReady || v.data.name!==d.name) return;
      const full={r,c,y:r+nr-1,x:c+nc-1};
      state.message='已写入 '+grid.address({...v,range:full});
      v.range=full;
      if (nr*nc>1) step=0;
    });
  }
  if (quick) {resetDraft(v);v.data=null;v.trail=[];return show(v);}
  if (v.data?.gridReady && v.data.name===d.name) {
    if (step) {
      await advanceCell(v,step,req.row,req.col);
      if (v.gridEditing) return;
    }
    show(v);
    if (focus) focusGrid(v);
  }
}
async function moveAfterEdit(v,p) {
  // Reply to canvasFrame immediately. Queue only pointer geometry and
  // events, never Winc's temporary output file or a previous bitmap.
  const {width,height,scale,events}=p;
  const step={width,height,scale,events};
  if (v.deferred) {
    v.deferred.push(step);
    return;
  }
  const frames=v.deferred=[step], current=v.data;
  try {
    await finishCell(v);
    if (pages.get(v.tab)!==v || !v.data?.gridReady || v.gridEditing ||
        ['name','path','row','col','slice','size'].some(k=>v.data[k]!==current[k])) return;
    const action=grid.replay(v,{...frames.at(-1),events:frames.flatMap(f=>f.events)});
    show(v);
    await actOnFrame(v,action);
  } finally {v.deferred=null;}
}
function canvasFrame(id,v,p) {
  let response;
  const defer=p.id==='sheet' && p.events?.length && (v?.deferred ||
    (v?.gridEditing || v?.applying) && p.events.some(e=>e.type==='down' || e.type==='wheel'));
  try {
    if (!v || p.page!==v.page) throw Error('页面已关闭。');
    if (p.id==='splitGrip' && ['results','lab'].includes(v.page) && !v.zoom) response=split.frame(v,state,p);
    else if (p.id==='matBlank') response={result:{width:1,height:1,data:'AAAAAA=='}};
    else if (p.id==='sheet' && v.data?.gridReady) response=grid.frame(v,p,!!state.busy || !!defer || !!v.moving);
    else if (!p.initial) response={result:{unchanged:true}};
    else throw Error('当前视图已切换。');
  } catch (err) {
    return writeRpc({id,error:{code:-32603,message:err.message}});
  }
  writeRpc({id,result:response.result});
  if (p.id==='matBlank' && p.events?.some(e=>e.type==='down' && e.button==='left')) {
    return Promise.resolve(finishCell(v)).then(()=>focusGrid(v));
  }
  if (p.id==='splitGrip') {
    if (response.changed) {show(v,false);resizeSheet(v);}
    return;
  }
  if (p.id!=='sheet') return;
  if (v.moving) {
    if (p.events?.length) v.queued.push(geometryOnly(p));
    return;
  }
  if (defer) return moveAfterEdit(v,p);
  return actOnFrame(v,response);
}
async function userPath(v,op,name) {
  const ext = op==='csv'?'.csv':'.mat';
  const folder = workingFolder();
  const {value} = await ask('showInput',{title:op==='csv'?'导出 CSV · 新文件路径':'另存 MAT · 新文件路径',
    value:path.join(folder,(name || 'workspace')+ext)});
  if (!value || pages.get(v.tab)!==v) return;
  const file = value.trim().replace(/^"|"$/g,'');
  if (!path.isAbsolute(file)) throw Error('请填写完整的文件路径。');
  await change({op,file,name});
}
async function click(v,id) {
  if (typeof id!=='string') return;
  if (v.moving) await v.moving;
  if (id.startsWith('crumb:') || id==='back') {
    const {name,path}=v.data || {};
    const target=id==='back' ? (v.trail.length?String(v.trail.length-1):'list') : id.slice(6);
    return queueGrid(v,()=>{
      // A blur may replace the page while committing an edit. Only follow
      // the link if it still belongs to this variable and path.
      if (v.data?.name===name && v.data?.path===path) return navigatePath(v,target);
    });
  }
  if (id==='gridSave') return queueGrid(v,()=>saveBook(v));
  if (id==='gridCopy' || id==='gridPaste' || id==='gridUndo' || id==='gridRedo')
    return queueGrid(v,async()=>{
      if (state.busy) throw Error('请等待当前操作完成。');
      if (id==='gridCopy' || id==='gridPaste') return gridAction(v,id);
      if (v.file) await undoBook(v,false,false,id==='gridRedo');
      else await undoWorkspace(v,id==='gridRedo');
      focusGrid(v);
    });
  if (id==='gridApply') return finishCell(v,0,true);
  if (id!=='gridCancel' && (v.gridEditing || v.applying)) {
    await finishCell(v);
    if (pages.get(v.tab)!==v) return;
  }
  if (id==='log') return focusCommand(v);
  if (id==='zoomMat' && state.question) return focusCommand(v);
  if (id==='matPane' || id==='matScroll') return;
  if (id==='gridDiscard') return confirm(v,'放弃此 MAT 的所有未保存修改？',()=>undoBook(v,true));
  if (['results','lab'].includes(v.page) && id==='zoomMat') {
    v.zoom=v.zoom?null:'mat';
    resizeSheet(v);
    return show(v);
  }
  const d = v.data;
  if (id==='cancel') { v.confirm = null; return show(v); }
  if (id==='confirm' && v.confirm) {
    const task = v.confirm.fn;
    v.confirm = null;
    show(v);
    return task();
  }
  if (id==='interrupt') {
    if (state.question) return answerQuestion('',true);
    if (state.executing && state.engine.interrupt()) {
      state.busy='正在中断…';
      redraw();
    }
    return;
  }
  if (id==='stop') {
    if (state.engine.state==='off') return;
    return confirm(v,'结束插件的 MATLAB 会话？未保存的工作区变量和图窗将丢失。',() => {
      state.engine.stop(!!state.busy);
      state.message = '会话已结束。';
      redraw();
    });
  }
  if (id==='jump' && state.location) return send('openFile',{...state.location,column:1,view:'text'});
  if (id==='erase') {
    state.error = state.location = state.message = null;
    clearTranscript();
    redraw();
    return focusCommand(v);
  }
  if (id==='history') {
    if (state.question) return;
    if (!state.history.length) return send('notify',{message:'执行一条 MATLAB 命令后，可在此调出历史。'});
    const history = state.history.slice();
    const {index} = await ask('showPick',{title:'命令历史',items:history.map(x=>({label:x.replace(/\s+/g,' ').slice(0,180)}))});
    if (Number.isInteger(index) && history[index] && pages.get(v.tab)===v) {
      v.recall=null;
      fillCommand(v,history[index]);
    }
    return;
  }
  if (state.busy) return send('notify',{message:'请等待当前操作完成。'});
  if (id.startsWith('grid')) return gridAction(v,id);
  if (id.startsWith('matrix:') && d?.gridReady) return matrix(v,id.slice(7));
  if (id.startsWith('sort:')) {
    const key=id.slice(5);
    v.order={key,direction:v.order?.key===key?-v.order.direction:1};
    v.offset=0;
    return show(v);
  }
  if (id.startsWith('quick:') && !v.file && !v.data) {
    const name=v.names?.[Number(id.slice(6))];
    if (name) return openVariable(v,name,null,true);
    return;
  }
  if (id==='more') return more(v);
  if (id==='figTrust' && v.page==='fig') return openNative(v,v.figPath);
  if (id==='figChoose') return chooseFigure(v);
  if (id==='choose') {
    const file = await chooseData(v,'mat');
    if (file && pages.get(v.tab)===v) source(v,file);
    return;
  }
  if (id==='base') return workspace(v);
  if (id==='resumeMat') return resumeMat(v);
  if (id==='baseActive' || id==='matActive') {
    if (!d) return;
    resetDraft(v);
    v.data=null;
    v.trail=[];
    return show(v);
  }
  if (id==='trust' || id==='refresh') {
    if (id==='trust') {
      if (!v.file || !/\.mat$/i.test(v.file)) throw Error('仅支持 MAT 文件。');
      v.trusted = stamp(v.file);
      bindBook(v);
      if (v.book.edits.length) nativeDirty(v,true);
    }
    return work('读取变量…',() => refresh(v));
  }
  if (id==='load' || id==='loadOne') {
    if (v.book?.edits.length) return send('notify',{message:'请先保存 MAT 修改。'});
    const file = trusted(v);
    const name = id==='loadOne'?d.name:undefined;
    const load = async () => {
      if (file !== trusted(v)) return;
      await change({op:'load',file,name});
      if (v.page!=='mat') source(v,null);
      else {v.notice = state.message;show(v);}
    };
    return confirm(v,'将'+(name || '所有变量')+'完整载入内存？如有同名变量将停止载入。',load);
  }
  if (id==='clearAll') return confirm(v,'清空插件工作区的全部变量？此操作不能撤销。',()=>change({op:'clearAll'}));
  if (id==='save') return userPath(v,'save');
  if (['prevVars','nextVars'].includes(id)) {
    v.offset = Math.max(0,v.offset+(id==='nextVars'?NAMES:-NAMES));
    return show(v);
  }
  if (id.startsWith('var:') || id.startsWith('varid:')) {
    const name = id.startsWith('var:') ? id.slice(4) : v.names?.[Number(id.slice(6))];
    if (!(v.file?v.vars:state.vars).some(x=>x.name===name)) return;
    v.tsv = false;
    return openVariable(v,name);
  }
  if (!d) return;
  if (id==='tsv') {v.tsv = !v.tsv;return show(v);}
  if (id.startsWith('link:')) {
    const link = [...new Set(d.links.flat().filter(Boolean))][Number(id.slice(5))];
    if (!link) return;
    const {trail,at}=desk.child(v,link);
    await work('展开字段…',()=>detail(v,d.name,trail,at));
    return focusGrid(v);
  }
  const {rows,cols}=d.capacity || {rows:ROWS,cols:COLS};
  const delta = {up:[-rows,0,0],down:[rows,0,0],left:[0,-cols,0],right:[0,cols,0],minus:[0,0,-1],plus:[0,0,1]}[id];
  if (delta || id==='position' || id==='sliceAt') {
    let at;
    if (delta) at = {row:Math.max(1,d.row+delta[0]),col:Math.max(1,d.col+delta[1]),slice:d.slice+delta[2]};
    else {
      let position=v.fields.position;
      if (d.gridReady) {
        const multi=d.sliceIndices?.length>1;
        const {value}=await ask('showInput',{title:multi?'跳转到行、列及各维下标':'跳转到行、列、切片',
          value:[d.row,d.col,...(multi?d.sliceIndices:[d.slice])].join(',')});
        if (!value || pages.get(v.tab)!==v || v.data!==d) return;
        position=value;
      }
      at=desk.position(d,position);
      if (!d.gridReady) field(v,'position','');
    }
    await work('读取切片…',()=>detail(v,d.name,v.trail,{...at,slices:d.slices}));
    if (v.data?.gridReady) focusGrid(v);
    return;
  }
  if (v.file || d.path) return;
  const name = d.name;
  switch (id) {
    case 'plot':
      return change({op:'plot',name});
    case 'saveOne': return userPath(v,'save',name);
    case 'csv': return userPath(v,'csv',name);
    case 'clear': return confirm(v,'从插件工作区删除 '+name+'？',()=>change({op:'clear',name}));
    case 'rename': {
      const {value} = await ask('showInput',{title:'重命名 '+name,value:name});
      if (value && value!==name) return change({op:'rename',name,newName:value.trim()});
      return;
    }
    case 'edit': {
      const m = (v.fields.cell || '').match(/^\s*(\d+)\s*[,，]\s*(\d+)\s*=\s*(\S+)\s*$/);
      if (!m || !d.editable) throw Error('请按 行,列 = 数值 填写，例如 1,2 = 42。');
      await change({op:'edit',name,slice:d.slice,row:+m[1],col:+m[2],value:m[3]});
      field(v,'cell','');
    }
  }
}
function shutdown() {
  if (exiting) return;
  exiting = true;
  shortcuts.stop();
  clearTimeout(dirty);
  for (const p of pending.values()) clearTimeout(p.timer);
  state.engine.stop(!!state.busy);
  process.stdin.pause();
  setTimeout(()=>process.exit(0),500).unref();
}
async function receive({id,method,params:p={},result,error}) {
  if (exiting) return;
  if (!method && pending.has(id)) {
    const q = pending.get(id); pending.delete(id); clearTimeout(q.timer);
    if (error) q.reject(Error(error.message)); else q.resolve(result);
    return;
  }
  const v = pages.get(p?.tab);
  switch (method) {
    case 'winc/canvasFrame': return canvasFrame(id,v,p);
    case 'winc/focused':
      if (v && v.page===p.page) {
        const previous=v.focused;
        v.focused=p.id;
        shortcuts.update(v,p.id);
        // A canvas down carries the new selection. Keep a same-grid click
        // ordered with it even when Windows announces focus first.
        if (previous==='gridValue' && !['gridValue','sheet','matBlank'].includes(p.id) && v.gridEditing && !v.applying)
          return finishCell(v);
      }
      return;
    case 'winc/save': case 'winc/revert': return hostFileAction(id,v,method,p);
    case 'winc/exit': return shutdown();
    case 'winc/initialize':
      state.canvas=p.capabilities?.canvas?.version===1;
      setWorkspace(p.workspace);
      if (p.settings) state.settings = p.settings;
      return;
    case 'winc/settingsChanged':
      if (p.settings) state.settings = p.settings;
      return;
    case 'winc/workspaceChanged': return setWorkspace(p);
    case 'winc/statusClicked': return showPrompt();
    case 'winc/action': return action(p);
    case 'winc/pageOpened': return create(p);
    case 'winc/pageClosed':
      if (state.question && ![...pages.values()].some(x=>x!==v && hasPrompt(x))) answerQuestion('',true);
      if (v) {shortcuts.update(v,null);clearTimeout(v.hoverTimer);clearTimeout(v.reflow);}
      if (v && (v.gridEditing || v.applying)) {
        const pending=finishCell(v);
        pages.delete(p.tab);
        return pending;
      }
      pages.delete(p.tab); return;
    case 'winc/pageMoved':
      if (v && v.page!=='mat' && v.page!=='fig') return show(v);
      return create({...p,page:p.page || v?.page});
    case 'winc/pageResized':
      if (v && p.width) {v.width = p.width;v.height = p.height || v.height;show(v);resizeSheet(v);}
      return;
  }
  // Unknown notifications are ignored. An RPC request must get a response
  // even when no editor page is open or the request has no tab.
  if (id!==undefined && typeof method==='string')
    return writeRpc({id,error:{code:-32601,message:'Method not found'}});
  if (!v || p.page!==v.page) return;
  if (method==='winc/change' && p.id==='variables') {
    const item=desk.tabs(v)[p.value-1];
    return queueGrid(v,()=>tabChange(v,p,item));
  }
  if (method==='winc/key' && p.id==='command') {
    if (state.question) {
      if (p.key==='escape') return answerQuestion('',true);
      return;
    }
    if (['up','down'].includes(p.key)) return recall(v,p.key);
    if (p.key==='escape') {
      v.recall=null;
      return fillCommand(v,'');
    }
    if (['tab','shift+tab'].includes(p.key)) {
      const result=complete({code:v.fields.command || '',vars:state.vars,cwd:workingFolder()},
        v.completion,p.key==='shift+tab');
      if (result.cursor) {
        v.recall=null;
        fillCommand(v,result.code,result.cursor,result.hint);
      }
      return;
    }
  }
  if (method==='winc/key' && p.id==='gridValue' && v.gridEditing) {
    if (p.key==='escape') return gridAction(v,'gridCancel');
    if (p.key==='tab' || p.key==='shift+tab') return finishCell(v,p.key==='tab'?1:-1,true);
  }
  if (method==='winc/drop' && ['results','lab'].includes(v.page)) {
    if (v.gridEditing || v.applying) await finishCell(v);
    if (state.busy || pages.get(v.tab)!==v) return;
    const file = p.paths?.[0];
    if (p.paths?.length!==1 || !file || !path.isAbsolute(file)) throw Error('请一次拖入一个本地 MAT 或 FIG 文件。');
    if (p.id==='matPane' && /\.mat$/i.test(file)) return source(v,file);
    if (p.id==='matPane' && /\.fig$/i.test(file)) return chooseFigure(v,file);
    throw Error('请拖入本地 MAT 或 FIG 文件。');
  }
  if (method==='winc/input' || method==='winc/submit') {
    if (p.id==='gridValue' && !v.gridEditing) return;
    const before = v.fields[p.id] || '';
    v.fields[p.id] = p.value;
    if (p.id==='command' && state.question) {
      if (method==='winc/submit') return answerQuestion(p.value);
      return;
    }
    if (p.id==='command' && before!==p.value) {
      v.recall=v.completion=null;
      const next=signature(p.value);
      const changed=next!==(v.commandHint || '');
      v.commandHint=next;
      // Keep arrow keys available for cursor movement in a multiline draft.
      if (changed || /[\r\n]/.test(before)!==/[\r\n]/.test(p.value)) show(v,false);
    }
    if (p.id==='gridValue' && v.gridEditing) {
      if (before!==p.value) v.gridEditing.oldSelected=false;
      if (method==='winc/submit') return finishCell(v,'down',true);
      if (v.quick) return;
      const text=grid.prepareText(p.value,query);
      if (text) text.then(()=>{
        if (pages.get(v.tab)===v && v.gridEditing) send('redrawCanvas',{...address(v),id:'sheet'});
      }).catch(()=>{});
      return send('redrawCanvas',{...address(v),id:'sheet'});
    }
    if (p.id==='filter') {
      v.offset=0;
      show(v);
      if (method==='winc/submit' && !v.data && v.names?.length && (!v.file || v.trusted))
        return click(v,'varid:0');
      return;
    }
    if (method==='winc/submit' && p.id==='command') {
      if (v.gridEditing || v.applying) await finishCell(v);
      if (state.busy) return send('notify',{message:'正在运行，命令已保留。'});
      return command(p.value,v);
    }
    if (method==='winc/submit') return click(v,({cell:'edit',position:'position'})[p.id]);
  }
  if (method==='winc/click' || method==='winc/activate') return click(v,p.id);
}
process.stdin.on('data',chunk => {
  buffer = Buffer.concat([buffer,chunk]);
  while (buffer.length) {
    const split = buffer.indexOf('\r\n\r\n');
    if (split===-1) return;
    const m = /^Content-Length:\s*(\d+)\s*$/im.exec(buffer.toString('ascii',0,split));
    if (!m || +m[1]>128*1024*1024) return shutdown();
    const end = split+4+Number(m[1]);
    if (buffer.length<end) return;
    const body = buffer.toString('utf8',split+4,end);
    buffer = buffer.subarray(end);
    try {receive(JSON.parse(body)).catch(report);} catch (err) {report(err);}
  }
});
process.stdin.on('end',shutdown);
process.stdout.on('error',shutdown);
