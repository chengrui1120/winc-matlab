'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { StringDecoder } = require('node:string_decoder');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline');

function frame(req) {
  const body = Buffer.from(JSON.stringify(req));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

function findMatlab(config) {
  const manual = (config || process.env.WINC_MATLAB || '').trim().replace(/^"|"$/g, '');
  if (manual) {
    if (!path.isAbsolute(manual) || !/^matlab\.exe$/i.test(path.basename(manual)) || !fs.existsSync(manual))
      throw Error('请在插件设置中填写 matlab.exe 的完整路径。');
    return manual;
  }
  const dirs = process.env.PATH.split(path.delimiter).map(p => p.replaceAll('"', '')).filter(p => path.isAbsolute(p));
  for (const base of new Set([process.env.ProgramFiles, 'C:\\Program Files', 'D:\\Program Files', 'E:\\Program Files'])) {
    if (!base) continue;
    const root = path.join(base, 'MATLAB');
    try {
      for (const dir of fs.readdirSync(root).filter(x => /^R\d{4}[ab]$/i.test(x)).sort().reverse())
        dirs.push(path.join(root, dir, 'bin'));
    } catch { /* Optional installation directory. */ }
  }
  for (const dir of dirs) {
    const exe = path.join(dir, 'matlab.exe');
    if (fs.existsSync(exe)) return exe;
  }
  throw Error('找不到 MATLAB，请在插件设置中指定 matlab.exe 的完整路径。');
}

// One parent, one MATLAB child and one in-flight request. Only the randomly
// authenticated loopback socket carries results. Script stdout is never RPC.
class Session {
  constructor(output, onClose = () => {}) {
    this.output = output;
    this.onClose = onClose;
    this.state = 'off';
    this.sequence = 0;
  }
  async start(config, preferEngine = false) {
    if (this.state === 'ready') return;
    if (this.state !== 'off') throw Error('MATLAB 正在启动或关闭。');
    const exe = findMatlab(config);
    this.fallbackReason = '';
    if (preferEngine) {
      try { return await this.launch(exe, 'engine'); }
      catch (e) {
        // launch rejects only before the hello handshake. Never replay a
        // failed user request, and do not restart an explicitly stopped child.
        if (e.code === 'SESSION_STOPPED' || this.state !== 'off') throw e;
        this.fallbackReason = e.message;
      }
    }
    return this.launch(exe, 'batch');
  }
  launch(exe, mode) {
    const token = randomBytes(32).toString('hex');
    const dir = path.join(__dirname, 'matlab');
    const engine = mode === 'engine';
    let root = path.dirname(path.dirname(exe));
    if (path.basename(root).toLowerCase() === 'bin') root = path.dirname(root);
    const script = path.join(__dirname,'engine.ps1');
    const native = path.join(root,'extern','bin','win64');
    const host = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    if (engine && (process.platform !== 'win32' || root.includes(';') ||
        !fs.existsSync(host) || !fs.existsSync(script) ||
        !fs.existsSync(path.join(native,'libMatlabEngine.dll')) ||
        !fs.existsSync(path.join(root,'extern','dotnet','netstandard2.0','MathWorks.MATLAB.Engine.dll'))))
      throw Error('未找到 Windows PowerShell 或对应版本的 .NET MATLAB Engine。');
    this.mode = mode;
    this.state = 'starting';
    this.tail = '';
    return new Promise((resolve, reject) => {
      this.initial = {resolve, reject};
      const server = this.server = net.createServer(socket => {
        socket.setTimeout(5000, () => socket.destroy());
        socket.on('error', () => socket.destroy());
        socket.on('close', () => {
          if (socket === this.socket) this.finish('MATLAB 连接已关闭。');
        });
        const lines = createInterface({input:socket, crlfDelay:Infinity});
        lines.on('error', () => socket.destroy());
        lines.on('line', line => {
          let msg;
          try { msg = JSON.parse(line); } catch { socket.destroy(); return; }
          if (socket !== this.socket) {
            if (this.server !== server || this.socket || msg?.hello !== token) return socket.destroy();
            this.socket = socket;
            socket.setTimeout(0);
            socket.setNoDelay(true);
            server.close();
            this.server = null;
            clearTimeout(this.deadline);
            this.pid = msg.pid;
            this.release = msg.release;
            this.state = 'ready';
            if (!engine) this.heartbeat = setInterval(() => {
              if (!this.pending && !socket.destroyed && socket.writable) socket.write(Buffer.alloc(4));
            }, 120);
            this.initial.resolve();
            this.initial = null;
            return;
          }
          if (msg.event==='input') {
            if (!this.pending?.id || this.question) return socket.destroy();
            this.readLog();
            const question=this.question={prompt:String(msg.prompt || ''),literal:!!msg.literal};
            this.keepWaiting=setInterval(()=>{
              if (this.question===question && socket.writable && !socket.destroyed) socket.write(Buffer.alloc(4));
            },180);
            if (!this.onQuestion || this.pending.interrupting) this.answer('',true);
            else this.onQuestion(question);
            return;
          }
          this.dropQuestion();
          const pending = this.pending;
          this.endLog();
          this.pending = null;
          if (!pending) return;
          this.cwd = msg.cwd || this.cwd;
          if (msg.ok) pending.resolve(msg.result || {});
          else pending.reject(Object.assign(Error(msg.error || 'MATLAB 执行失败'), {location:msg.location,code:msg.code}));
        });
      });
      server.on('error', e => { if (this.server === server) this.finish(e.message); });
      server.listen(0, '127.0.0.1', () => {
        if (this.server !== server) return server.close();
        const args = engine ? ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',script] :
          ['-wait','-sd',dir,'-batch','wm_session'];
        const child = this.child = spawn(engine ? host : exe, args, {
          cwd:engine ? native : dir, windowsHide:true, stdio:[engine ? 'pipe' : 'ignore','pipe','pipe'],
          env:{...process.env, WINC_ML_PORT:String(server.address().port), WINC_ML_NONCE:token,
            ...(engine ? {WINC_ML_ROOT:root} : {})}
        });
        if (engine) child.stdin.on('error', () => {
          if (this.child === child && this.state==='ready') this.finish('MATLAB Engine 管理通道已关闭。');
        });
        child.on('error', e => { if (this.child === child) this.finish(e.message); });
        child.on('close', code => {
          if (this.child === child) this.finish('MATLAB 已退出 (' + code + ')。' + (this.initial ? this.tail : ''));
        });
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8');
          stream.on('data', s => {
            if (this.child !== child) return;
            if (this.initial) this.tail = (this.tail+s).slice(-2000);
            else if (!this.log) this.output(s);
          });
        }
      });
      this.deadline = setTimeout(() => {
        if (this.server === server) {
          if (!engine) this.child?.kill();
          this.finish('MATLAB 连接超时，请检查启动路径与许可证。' + this.tail);
        }
      }, 150000);
    });
  }
  request(req) {
    if (this.state !== 'ready' || this.pending) return Promise.reject(Error('MATLAB 尚未就绪或正忙。'));
    const executable = req.op === 'eval' || req.op === 'run';
    if (executable && this.mode !== 'engine') {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'winc-ml-'));
      const file = path.join(dir,'output.txt');
      this.log = {dir,file,pos:0,decoder:new StringDecoder('utf8'),timer:setInterval(() => this.readLog(),150)};
      req = {...req,diaryPath:file};
    }
    return new Promise((resolve, reject) => {
      const bytes = frame(req);
      const id = executable ? ++this.sequence : 0;
      this.pending = {resolve, reject, id};
      this.socket.write(bytes);
      if (this.mode === 'engine') this.child.stdin.write(id ? 'R'+id+'\n' : 'D\n');
    });
  }
  dropQuestion() {
    clearInterval(this.keepWaiting);
    this.question=null;
  }
  answer(text,cancel=false) {
    if (!this.question || !this.pending || !this.socket?.writable) return false;
    const reply=frame({op:'answer',text:String(text),cancel});
    if (reply.length>4*1024*1024) throw Error('回答过长，请缩短后重试。');
    this.dropQuestion();
    this.socket.write(reply);
    return true;
  }
  interrupt() {
    if (this.question) return this.answer('',true);
    const pending = this.pending;
    if (this.mode !== 'engine' || !pending?.id || pending.interrupting || !this.child?.stdin?.writable) return false;
    pending.interrupting = true;
    this.child.stdin.write('C'+pending.id+'\n');
    return true;
  }
  readLog() {
    const log = this.log;
    if (!log) return;
    let fd;
    try {
      fd = fs.openSync(log.file,'r');
      const end = fs.fstatSync(fd).size;
      if (end - log.pos > 65536) {
        log.pos = end - 65536;
        this.output('\n… 已截断过长输出 …\n');
      }
      if (end > log.pos) {
        const bytes = Buffer.alloc(end - log.pos);
        const n = fs.readSync(fd,bytes,0,bytes.length,log.pos);
        log.pos += n;
        this.output(log.decoder.write(bytes.subarray(0,n)));
      }
    } catch { /* MATLAB creates the file on first write. */ }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  endLog() {
    const log = this.log;
    if (!log) return;
    clearInterval(log.timer);
    this.readLog();
    this.log = null;
    const tail = log.decoder.end();
    if (tail) this.output(tail);
    fs.unlink(log.file, () => fs.rmdir(log.dir, () => {}));
  }
  stop(force = false) {
    if (this.state === 'off') return;
    this.state = 'stopping';
    clearInterval(this.heartbeat);
    if (force && this.socket && Number.isSafeInteger(this.pid) && this.pid > 0) {
      try { process.kill(this.pid); } catch { /* already exited */ }
    } else if (this.mode === 'engine') {
      this.socket?.end();
    } else if (this.socket) {
      this.socket.end(frame({op:'exit'}));
    } else this.child?.kill();
    this.finish('MATLAB 会话已结束。');
  }
  finish(reason) {
    this.dropQuestion();
    if (this.state === 'off') return;
    const expected = this.state === 'stopping';
    const fallback = !expected && !!this.initial && this.mode==='engine';
    clearInterval(this.heartbeat);
    clearTimeout(this.deadline);
    this.endLog();
    this.server?.close();
    if (!expected) this.socket?.destroy();
    if (this.mode==='engine' && this.child?.stdin?.writable) this.child.stdin.end('X\n');
    const error = Error(reason);
    if (expected) error.code = 'SESSION_STOPPED';
    this.initial?.reject(error);
    this.pending?.reject(error);
    this.state = 'off';
    this.cwd = this.release = null;
    this.socket = this.child = this.server = this.pending = this.initial = this.pid = null;
    if (!fallback) this.onClose(expected ? '' : reason);
  }
}
module.exports = {Session, findMatlab};
