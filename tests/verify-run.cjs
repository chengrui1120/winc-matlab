'use strict';
// Opt-in smoke test. Starts its own MATLAB and only uses generated files.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Session}=require('../plugins/matlab/session.cjs');

async function verify() {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'winc run '));
  const file=path.join(folder,'verifyEntry.m');
  const compiled=path.join(folder,'verifyEntry.p');
  const quote=s=>"'"+s.replaceAll("'","''")+"'";
  const session=new Session(()=>{});
  try {
    await session.start();
    const bridge=path.resolve(__dirname,'../plugins/matlab/matlab');
    await session.request({op:'list',cwd:folder});
    assert.equal(session.cwd,bridge);
    fs.writeFileSync(file,'entryResult = 141;\n');
    await session.request({op:'eval',code:"pcode("+quote(file)+",'-inplace');"});
    assert.ok(fs.existsSync(compiled));
    fs.writeFileSync(file,'entryResult = 242;\n');
    await assert.rejects(session.request({op:'run',cwd:folder,file}),/同名 \.p/);
    assert.equal(session.cwd,bridge);
    const result=async()=> (await session.request({op:'list'})).variables.find(v=>v.name==='entryResult');
    assert.equal(await result(),undefined);
    await session.request({op:'eval',code:fs.readFileSync(file,'utf8'),cwd:folder});
    assert.equal((await result()).value,'242');
    await session.request({op:'eval',code:'clear entryResult;',cwd:bridge});
    const other=path.join(folder,'runSource.m');
    fs.copyFileSync(file,other);
    await session.request({op:'run',file:other});
    assert.equal((await result()).value,'242');
    assert.equal(session.cwd,bridge);
    console.log('PASS passive list, same-name P-file, source selection and ordinary script');
  } finally {
    session.stop();
    fs.rmSync(folder,{recursive:true,force:true,maxRetries:20,retryDelay:100});
  }
}
verify().catch(err=>{console.error(err);process.exitCode=1;});
