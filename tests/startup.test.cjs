'use strict';
// Run the real plugin entry point with Winc's framed input and a recording
// Session. No MATLAB process, project script or user workspace is accessed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {PassThrough} = require('node:stream');
const {setImmediate: turn} = require('node:timers/promises');
const {compileFunction} = require('node:vm');

const main = require.resolve('../plugins/matlab/main.cjs');
const load = createRequire(main);
const start = compileFunction(fs.readFileSync(main,'utf8'),['require','process'],{filename:main});
const project = path.dirname(__dirname);
const bridge = path.join(path.dirname(main),'matlab');
const script = path.join(project,'examples','demo.m');
const page = {page:'results',tab:1};

function fixture(t,follow=true) {
  const requests=[],errors=[];
  let session,beforeCd;
  let starts=0;
  class Session {
    state='off';
    constructor(output,onClose) { this.onClose=onClose; session=this; }
    async start() {
      starts++;
      this.state='ready';
      this.cwd=bridge;
    }
    async request(req) {
      // Match the Session wire format, including omission of undefined cwd.
      requests.push(JSON.parse(JSON.stringify(req)));
      if (beforeCd && (req.op==='run' || req.op==='eval')) {
        const failure=beforeCd;
        beforeCd=null;
        throw failure;
      }
      if (req.cwd) this.cwd=req.cwd;
      if (req.op==='eval' && req.code.startsWith('cd tests')) {
        this.cwd=path.join(this.cwd,'tests');
        if (req.code==="cd tests; error('after cd')") throw Error('after cd');
      }
      return req.op==='list' ? {variables:[]} : {};
    }
    stop() {
      if (this.state==='off') return;
      this.state='off';
      this.cwd=null;
      this.onClose('');
    }
  }
  const stdin=new PassThrough(), stdout=new PassThrough();
  function send(payload) {
    const data=Buffer.from(JSON.stringify({jsonrpc:'2.0',...payload}));
    stdin.write('Content-Length: '+data.length+'\r\n\r\n');
    stdin.write(data);
  }
  stdout.on('data',frame=>{
    const msg=JSON.parse(frame.subarray(frame.indexOf('\r\n\r\n')+4).toString());
    if (msg.method==='winc/focus') send({id:msg.id,result:{focused:true}});
    if (msg.method==='winc/notify' && msg.params.level==='error') errors.push(msg.params.message);
  });
  start(id=>id==='./session.cjs'?{Session}:load(id),{stdin,stdout,exit(){}});
  const notify=(method,params)=>send({method:'winc/'+method,params});
  t.after(()=>notify('exit'));
  notify('initialize',{workspace:{path:project},settings:{follow}});
  notify('pageOpened',{...page,path:script,width:800,height:900});
  async function dispatch(method,params,expectedErrors=[]) {
    notify(method,params);
    // All Session responses are already resolved. Let receive() and sync()
    // finish before issuing the next distinct user action.
    await turn();
    assert.deepEqual(errors.splice(0),expectedErrors);
    const batch=requests.splice(0);
    for (const req of batch) {
      if (req.op==='list') assert.ok(!Object.hasOwn(req,'cwd'),'Listing must not change directory');
    }
    return batch;
  }
  return {
    get starts() { return starts; },
    get cwd() { return session.cwd; },
    failBeforeCd(error) { beforeCd=error; },
    workspace:place=>dispatch('workspaceChanged',place),
    async stop() {
      await dispatch('click',{...page,id:'stop'});
      await dispatch('click',{...page,id:'confirm'});
    },
    refresh:()=>dispatch('click',{...page,id:'refresh'}),
    command:(value,errors)=>dispatch('submit',{...page,id:'command',value},errors),
    run:errors=>dispatch('action',{action:'run',context:{target:'file',path:script}},errors),
    setFollow:follow=>notify('settingsChanged',{settings:{follow}})
  };
}

test('a passive refresh keeps the startup directory until the first command',async t=>{
  const host=fixture(t);
  const refresh=await host.refresh();
  assert.ok(refresh.length && refresh.every(r=>r.op==='list'));
  const first=await host.command('a = 1;');
  assert.deepEqual(first.filter(r=>r.op==='eval'),[{op:'eval',code:'a = 1;',cwd:project}]);
  await host.refresh();
  const next=await host.command('b = a + 1;');
  assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'b = a + 1;'}]);
});

test('starting with a command applies the project root to eval only',async t=>{
  const first=await fixture(t).command('pwd');
  assert.equal(first[0].op,'list');
  assert.deepEqual(first.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:project}]);
});

test('script follow takes precedence and later commands keep the active directory',async t=>{
  const host=fixture(t);
  const first=await host.run();
  assert.equal(first[0].op,'list');
  assert.deepEqual(first.filter(r=>r.op==='run'),[{op:'run',file:script,cwd:path.dirname(script)}]);
  const after=await host.command('pwd');
  assert.deepEqual(after.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd'}]);
  host.setFollow(false);
  const next=await host.run();
  assert.deepEqual(next.filter(r=>r.op==='run'),[{op:'run',file:script}]);
});

test('follow disabled starts in the project and does not reset subsequent scripts',async t=>{
  const host=fixture(t,false);
  const first=await host.run();
  assert.deepEqual(first.filter(r=>r.op==='run'),[{op:'run',file:script,cwd:project}]);
  const next=await host.run();
  assert.deepEqual(next.filter(r=>r.op==='run'),[{op:'run',file:script}]);
});

test('a manual cd persists until a fresh session starts',async t=>{
  const host=fixture(t);
  const move=await host.command('cd tests');
  assert.deepEqual(move.filter(r=>r.op==='eval'),[{op:'eval',code:'cd tests',cwd:project}]);
  const after=await host.command('pwd');
  assert.deepEqual(after.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd'}]);
  assert.equal(host.starts,1);
  await host.stop();
  const restarted=await host.command('pwd');
  assert.equal(host.starts,2);
  assert.equal(restarted[0].op,'list');
  assert.deepEqual(restarted.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:project}]);
});

test('a failed first script directory change leaves the first command pending',async t=>{
  const host=fixture(t);
  host.failBeforeCd(Error('script directory no longer exists'));
  const failed=await host.run(['script directory no longer exists']);
  assert.deepEqual(failed.filter(r=>r.op==='run'),[{op:'run',file:script,cwd:path.dirname(script)}]);
  assert.equal(host.cwd,bridge);
  const retry=await host.command('pwd');
  assert.deepEqual(retry.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:project}]);
  assert.equal(host.cwd,project);
});

test('interrupting before cd does not strand subsequent commands in the bridge',async t=>{
  const host=fixture(t);
  host.failBeforeCd(Object.assign(Error('cancelled'),{code:'INTERRUPTED'}));
  const cancelled=await host.command('pause(5)');
  assert.deepEqual(cancelled.filter(r=>r.op==='eval'),[{op:'eval',code:'pause(5)',cwd:project}]);
  assert.equal(host.cwd,bridge);
  const next=await host.command('pwd');
  assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:project}]);
  assert.equal(host.cwd,project);
});

test('a command which changes directory before throwing keeps that directory',async t=>{
  const host=fixture(t);
  await host.command("cd tests; error('after cd')",['after cd']);
  assert.equal(host.cwd,__dirname);
  const next=await host.command('pwd');
  assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd'}]);
  assert.equal(host.cwd,__dirname);
});

// Winc passes a place directly to workspaceChanged. Only initialize wraps
// it in a workspace field. Closing the primary folder sends null.
test('switching folders defers the new root until the next command',async t=>{
  const host=fixture(t);
  await host.command('pwd');
  assert.deepEqual(await host.workspace({path:__dirname,remote:null}),[]);
  await host.refresh();
  assert.equal(host.cwd,project);
  const next=await host.command('pwd');
  assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:__dirname}]);
  assert.equal(host.cwd,__dirname);
});

test('a workspace change during launch cannot redirect a pending command',async t=>{
  const host=fixture(t);
  const [start,changed]=await Promise.all([
    host.command('pwd',['项目已切换，请在当前项目中重新运行。']),
    host.workspace({path:__dirname,remote:null})
  ]);
  assert.ok([...start,...changed].every(r=>r.op==='list'));
  assert.equal(host.cwd,bridge);
  const next=await host.command('pwd');
  assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:__dirname}]);
});

for (const [name,place] of [['closed',null],['remote',{path:null,remote:{host:'test',path:'/project'}}]]) {
  test(name+' workspace does not keep the previous project root',async t=>{
    const host=fixture(t);
    await host.refresh();
    assert.deepEqual(await host.workspace(place),[]);
    assert.equal(host.cwd,bridge);
    const next=await host.command('pwd');
    assert.deepEqual(next.filter(r=>r.op==='eval'),[{op:'eval',code:'pwd',cwd:os.homedir()}]);
  });
}
