'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const io=fs.promises;
const backups=new Map();

function stamp(file) {
  const st=fs.statSync(file,{bigint:true});
  if (!st.isFile()) throw Error('请选择本地 MAT 文件。');
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('-');
}

// Keep one independent, byte-for-byte backup for each chain of edits in
// this session. Neither a pre-existing backup nor a user file is recycled.
async function backup(file,expected) {
  const previous=backups.get(file);
  if (previous?.version===expected) {
    try { if (stamp(previous.path)===previous.original) return previous; }
    catch { /* A removed backup must be replaced before the next edit. */ }
  }
  let dest=file+'.bak';
  try { await io.copyFile(file,dest,fs.constants.COPYFILE_EXCL); }
  catch (error) {
    if (error.code!=='EEXIST') throw error;
    dest=file+'.'+randomUUID().slice(0,8)+'.bak';
    await io.copyFile(file,dest,fs.constants.COPYFILE_EXCL);
  }
  return {path:dest,original:stamp(dest)};
}

// MATLAB edits a private sibling only. A failed validation or closed
// editor must leave the original untouched. Never fall back to truncate.
async function commit(file,expected,update,active) {
  const check=()=>{
    if (!active() || stamp(file)!==expected)
      throw Error('文件或选区已变化，请刷新后重试。');
  };
  check();
  const info=fs.lstatSync(file);
  if (!/^[a-z]:[\\/]/i.test(file) || !/\.mat$/i.test(file) || !info.isFile() ||
      info.isSymbolicLink() || info.nlink!==1) throw Error('只支持编辑本机独立的 MAT 文件。');
  await io.access(file,fs.constants.W_OK);
  const temp=path.join(path.dirname(file),'.winc-'+randomUUID()+'.mat');
  await io.copyFile(file,temp,fs.constants.COPYFILE_EXCL);
  let installed=false;
  try {
    check();
    const result=await update(temp);
    const edited=fs.lstatSync(temp);
    if (!edited.isFile() || edited.nlink!==1 || !edited.size ||
        !Number.isSafeInteger(result?.writtenRows) || result.writtenRows<1 ||
        !Number.isSafeInteger(result?.writtenCols) || result.writtenCols<1)
      throw Error('写入校验失败，原文件未修改。');
    check();
    const copy=await backup(file,expected);
    check();
    // Same-directory replacement is atomic. Keep the last check and rename
    // in one turn, without yielding to tab changes or another command.
    fs.renameSync(temp,file);
    installed=true;
    copy.version=stamp(file);
    backups.set(file,copy);
    return {...result,version:copy.version,backup:copy.path};
  } finally {
    if (!installed) await io.unlink(temp).catch(()=>{});
  }
}
module.exports={stamp,commit};
