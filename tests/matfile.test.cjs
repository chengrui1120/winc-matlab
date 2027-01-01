'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {commit,stamp} = require('../plugins/matlab/matfile.cjs');

// A tiny little-endian Level 4 MAT file containing the real scalar A.
function scalar(value) {
  const bytes = Buffer.alloc(30);
  bytes.writeInt32LE(1,4);   // rows
  bytes.writeInt32LE(1,8);   // columns
  bytes.writeInt32LE(2,16);  // name length including NUL
  bytes.write('A',20);
  bytes.writeDoubleLE(value,22);
  return bytes;
}
const receipt = {writtenRows:1,writtenCols:1};
const active = ()=>true;
const write = value=>async target=>{
  await fs.promises.writeFile(target,scalar(value));
  return receipt;
};
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'winc-mat-save-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,"例子 'A'.mat");
  fs.writeFileSync(file,scalar(1));
  const expectFiles = (...backups)=>{
    const expected = [file,...backups].map(name=>path.basename(name)).sort();
    assert.deepEqual(fs.readdirSync(dir).sort(),expected,'Unexpected leftover files');
  };
  return {dir,file,initial:stamp(file),expectFiles};
}

test('stamp is stable, rejects directories and detects same-size external edits',t=>{
  const {dir,file,initial} = fixture(t);
  assert.throws(()=>stamp(dir));
  assert.equal(stamp(file),initial);
  fs.writeFileSync(file,scalar(2));
  fs.utimesSync(file,1000000000,1000000000);
  assert.notEqual(stamp(file),initial);
});

// The plugin permits commits only to a local Windows drive.
const transaction=(name,run)=>test(name,{
  skip:process.platform!=='win32' && 'Requires a local Windows drive'
},run);

transaction('install a private sibling and keep a single original backup across saves',async t=>{
  const {dir,file,initial,expectFiles} = fixture(t);
  const first = await commit(file,initial,async target=>{
    assert.equal(path.dirname(target),dir);
    assert.notEqual(target,file);
    assert.equal(path.extname(target),'.mat');
    assert.deepEqual(fs.readFileSync(target),scalar(1));
    const result = await write(2)(target);
    assert.deepEqual(fs.readFileSync(file),scalar(1));
    assert.equal(stamp(file),initial);
    return result;
  },active);
  assert.equal(first.backup,file+'.bak');
  assert.equal(first.version,stamp(file));
  assert.notEqual(first.version,initial);
  assert.deepEqual(first,{...receipt,backup:first.backup,version:first.version});
  assert.deepEqual(fs.readFileSync(file),scalar(2));
  assert.deepEqual(fs.readFileSync(first.backup),scalar(1));
  const backupVersion = stamp(first.backup);
  expectFiles(first.backup);
  const second = await commit(file,first.version,write(3),active);
  assert.equal(second.version,stamp(file));
  assert.notEqual(second.version,first.version);
  assert.equal(second.backup,first.backup);
  assert.equal(stamp(second.backup),backupVersion);
  assert.deepEqual(fs.readFileSync(file),scalar(3));
  assert.deepEqual(fs.readFileSync(second.backup),scalar(1));
  expectFiles(first.backup);
});

transaction('never replace an existing backup or reuse one changed by the user',async t=>{
  const {file,initial,expectFiles} = fixture(t);
  const existing = file+'.bak';
  fs.writeFileSync(existing,'previous backup');
  const first = await commit(file,initial,write(2),active);
  assert.notEqual(first.backup,existing);
  assert.deepEqual(fs.readFileSync(first.backup),scalar(1));
  fs.writeFileSync(first.backup,'updated elsewhere');
  const second = await commit(file,first.version,write(3),active);
  assert.notEqual(second.backup,first.backup);
  assert.deepEqual(fs.readFileSync(second.backup),scalar(2));
  assert.equal(fs.readFileSync(existing,'utf8'),'previous backup');
  assert.equal(fs.readFileSync(first.backup,'utf8'),'updated elsewhere');
  assert.deepEqual(fs.readFileSync(file),scalar(3));
  expectFiles(existing,first.backup,second.backup);
});

for (const [name,update,reason] of [
  ['interrupted write',async target=>{
    await fs.promises.writeFile(target,scalar(2).subarray(0,6));
    throw Error('writer interrupted');
  },/writer interrupted/],
  ['empty output',async target=>{
    await fs.promises.truncate(target);
    return receipt;
  },/写入校验失败/],
  ['invalid dimensions',async target=>{
    await write(2)(target);
    return {...receipt,writtenCols:0};
  },/写入校验失败/]
]) transaction(name+' leaves the original intact and removes the temporary MAT',async t=>{
  const {file,initial,expectFiles} = fixture(t);
  await assert.rejects(commit(file,initial,update,active),reason);
  assert.equal(stamp(file),initial);
  assert.deepEqual(fs.readFileSync(file),scalar(1));
  expectFiles();
});

transaction('an external edit wins and stale retries do not invoke the writer',async t=>{
  const {file,initial,expectFiles} = fixture(t);
  let external;
  await assert.rejects(commit(file,initial,async target=>{
    await write(2)(target);
    fs.writeFileSync(file,scalar(99));
    fs.utimesSync(file,1000000000,1000000000);
    external=stamp(file);
    return receipt;
  },active),/文件或选区已变化/);
  let invoked = false;
  await assert.rejects(commit(file,initial,()=>{invoked=true;return receipt;},active),/文件或选区已变化/);
  assert.equal(invoked,false);
  assert.equal(stamp(file),external);
  assert.deepEqual(fs.readFileSync(file),scalar(99));
  expectFiles();
});

transaction('closing the page while writing prevents installation',async t=>{
  const {file,initial,expectFiles} = fixture(t);
  let open = true;
  await assert.rejects(commit(file,initial,async target=>{
    await write(2)(target);
    open=false;
    return receipt;
  },()=>open),/文件或选区已变化/);
  assert.equal(open,false);
  assert.equal(stamp(file),initial);
  assert.deepEqual(fs.readFileSync(file),scalar(1));
  expectFiles();
});

transaction('page activity is checked once more after backup and before replacement',async t=>{
  const {file,initial,expectFiles} = fixture(t);
  const backup = file+'.bak';
  let closed = false;
  const stillOpen = ()=>{
    if (fs.existsSync(backup)) closed=true;
    return !closed;
  };
  await assert.rejects(commit(file,initial,write(2),stillOpen),/文件或选区已变化/);
  assert.equal(closed,true);
  assert.equal(stamp(file),initial);
  assert.deepEqual(fs.readFileSync(file),scalar(1));
  if (fs.existsSync(backup)) {
    assert.deepEqual(fs.readFileSync(backup),scalar(1));
    expectFiles(backup);
  } else expectFiles();
});
