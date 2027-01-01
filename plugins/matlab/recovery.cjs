'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {stage} = require('./drafts.cjs');

const MAX_BYTES = 64*1024*1024;
const hash = value=>createHash('sha256').update(value).digest('hex');
const defaults = ()=>path.join(process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local'),
  'Winc','chengrui1120.matlab','recovery');

// Current-user DPAPI, with prompts disabled. Never write plaintext when
// the native library is unavailable. Load only when there is data to seal/open.
function dpapi() {
  if (process.platform!=='win32' || !['x64','arm64'].includes(process.arch))
    throw Error('暂存恢复需要 Windows 64 位环境。');
  const ffi=require('node:ffi');
  const dll=name=>path.join(process.env.SystemRoot || 'C:\\Windows','System32',name);
  const signature={return:'int32',arguments:['buffer','uint64','uint64','uint64','uint64','uint32','buffer']};
  const crypt=ffi.dlopen(dll('crypt32.dll'),{
    CryptProtectData:signature,CryptUnprotectData:signature
  });
  const memory=ffi.dlopen(dll('kernel32.dll'),{
    LocalFree:{return:'uint64',arguments:['uint64']}
  });
  return (bytes,open)=>{
    // DATA_BLOB on 64-bit Windows: DWORD length, padding, BYTE* pointer.
    const input=Buffer.alloc(16), output=Buffer.alloc(16);
    input.writeUInt32LE(bytes.length);
    input.writeBigUInt64LE(ffi.getRawPointer(bytes),8);
    const fn=open?crypt.functions.CryptUnprotectData:crypt.functions.CryptProtectData;
    // CRYPTPROTECT_UI_FORBIDDEN only. No machine-wide encryption.
    if (!fn(input,0n,0n,0n,0n,1,output)) throw Error('无法处理当前用户的加密草稿。');
    const address=output.readBigUInt64LE(8), size=output.readUInt32LE();
    try {
      if (!address || !size || size>MAX_BYTES) throw Error('草稿大小异常。');
      return ffi.toBuffer(address,size,true);
    } finally {
      memory.functions.LocalFree(address);
    }
  };
}

function keyOf(file) {
  // Never open, scan or even stat a MAT file here. Its stamp belongs to
  // the trusted host view, not to the path found in a recovery record.
  if (!path.isAbsolute(file) || !/\.mat$/i.test(file)) throw Error('需要 MAT 文件的完整路径。');
  return hash(path.resolve(file).toLowerCase());
}

function live(pid) {
  if (pid===process.pid) return true;
  try { process.kill(pid,0); return true; } // A zero signal only checks existence.
  catch (err) { return err.code!=='ESRCH'; }
}

function pending(edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length>1024)
    throw Error('草稿修改数量无效。');
  let length=0;
  return edits.map(edit=>{
    // Revalidate each block in isolation. An earlier edit may have resized
    // the character vector in a cell. MATLAB checks the full sequence.
    const clean=[];
    stage(clean,edit);
    length+=clean[0].text.length;
    if (length>1000000) throw Error('草稿文本超出限制。');
    return clean[0];
  });
}

function createRecovery({dir=defaults()}={}) {
  const owner=process.pid+'-'+randomUUID();
  const issued=new Map();
  let codec;
  function crypt(bytes,open) {
    if (!codec) {
      try { codec=dpapi(); }
      catch { throw Error('无法启用加密草稿恢复，请使用支持 node:ffi 的 64 位 Windows 版 Node.js。'); }
    }
    return codec(bytes,open);
  }
  function folder(create=false) {
    if (create) fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const st=fs.lstatSync(dir,{throwIfNoEntry:false});
    if (!st) return false;
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('恢复目录无效。');
    return true;
  }
  const local=key=>key+'-'+owner+'.draft';
  function save(file,version,edits) {
    if (Array.isArray(edits) && !edits.length) return clear(file);
    if (typeof version!=='string' || !version) throw Error('需要已确认的 MAT 文件版本。');
    const key=keyOf(file),id=local(key);
    const plain=Buffer.from(JSON.stringify({format:1,id,version,updated:Date.now(),edits:pending(edits)}));
    let bytes;
    try { bytes=crypt(plain,false); } finally { plain.fill(0); }
    folder(true);
    const tmp=path.join(dir,randomUUID()+'.tmp');
    const fd=fs.openSync(tmp,'wx',0o600);
    try {
      try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp,path.join(dir,id));
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* Keep the original failure. */ }
      throw err;
    }
  }
  function read(id) {
    const name=path.join(dir,id);
    const st=fs.lstatSync(name,{throwIfNoEntry:false});
    if (!st?.isFile() || st.nlink!==1 || !st.size || st.size>MAX_BYTES) return;
    return fs.readFileSync(name);
  }
  function find(file,version) {
    const key=keyOf(file);
    if (!folder()) return null;
    const pattern=new RegExp('^'+key+'-([1-9][0-9]{0,9})-([a-f0-9-]{36})\\.draft$');
    let latest=null, fingerprint;
    for (const id of fs.readdirSync(dir)) {
      const match=pattern.exec(id);
      if (!match || live(Number(match[1]))) continue;
      let plain;
      try {
        const bytes=read(id);
        if (!bytes) continue;
        plain=crypt(bytes,true);
        const data=JSON.parse(plain.toString('utf8'));
        if (data.format!==1 || data.id!==id || data.version!==version ||
            !Number.isSafeInteger(data.updated) || data.updated<=(latest?.updated || 0)) continue;
        latest={id,version,updated:data.updated,edits:pending(data.edits)};
        fingerprint=hash(bytes);
      } catch (error) {
        // Do not auto-delete a corrupt record or let it hide an older draft.
        if (!codec || error.code && error.code!=='ENOENT') throw error;
      } finally { plain?.fill(0); }
    }
    if (latest) issued.set(latest.id,fingerprint);
    return latest;
  }
  function clear(file,id) {
    const key=keyOf(file);
    if (!folder()) return false;
    if (id===undefined) id=local(key);
    else {
      // A previous process's draft may be removed only by its explicit
      // find() handle, and only if no one replaced it since that call.
      if (!issued.has(id) || !id.startsWith(key+'-')) return false;
      const bytes=read(id);
      if (!bytes || hash(bytes)!==issued.get(id)) return false;
    }
    try { fs.unlinkSync(path.join(dir,id)); }
    catch (err) { if (err.code==='ENOENT') return false; throw err; }
    issued.delete(id);
    return true;
  }
  return {save,find,clear};
}

module.exports={createRecovery};
