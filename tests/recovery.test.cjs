'use strict';
// Windows DPAPI integration tests. The MAT paths below do not exist. Only
// the per-test recovery directory and its encrypted records are ever used.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const modulePath=require.resolve('../plugins/matlab/recovery.cjs');
const {createRecovery}=require(modulePath);
const native=process.platform==='win32' && ['arm64','x64'].includes(process.arch) &&
  require('node:module').isBuiltin('node:ffi');
const windows=(name,fn)=>test(name,{skip:!native && 'Needs Windows x64/arm64 and node:ffi'},fn);
const edit=(text,extra={})=>({name:'T',row:1,col:2,slice:1,expectedSize:'5×4',
  expectedClass:'table',literal:true,text,...extra});
const first=[edit('示例草稿 text'),edit(' -1+2i ',{name:'C',path:'{1}.values',expectedClass:'double'})];
const second=[edit('second draft')];
const writer=String.raw`
  const {dir,file,version,edits}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  const store=require(process.argv[1]).createRecovery({dir});
  const before=store.find(file,version);
  store.save(file,version,edits);
  process.stdout.write(JSON.stringify({pid:process.pid,visible:before?.id || null}));
`;
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'winc-recovery-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,"unknown 目录","例子 'A'.mat");
  const dir=path.join(root,'recovery');
  const store=createRecovery({dir});
  const records=()=>fs.existsSync(dir)?fs.readdirSync(dir).sort():[];
  const spawn=(edits=first,version='v1')=>JSON.parse(execFileSync(process.execPath,
    ['-e',writer,modulePath],{input:JSON.stringify({dir,file,version,edits}),
      encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:15000}));
  return {file,dir,store,records,spawn};
}

test('finding or clearing an absent record does not access or create a MAT path',t=>{
  const {dir,store,file}=fixture(t);
  assert.equal(store.find(file,'v1'),null);
  assert.equal(store.clear(file),false);
  assert.ok(!fs.existsSync(dir));
  assert.ok(!fs.existsSync(path.dirname(file)));
  assert.throws(()=>store.save('relative.mat','v1',first));
  assert.throws(()=>store.save(file,'',first));
});

windows('version-bound encrypted snapshot survives a real writer process',t=>{
  const {file,store,records,dir,spawn}=fixture(t);
  const start=Date.now();
  spawn();
  assert.equal(records().length,1);
  const [id]=records();
  assert.ok(!id.includes(path.basename(file)));
  const bytes=fs.readFileSync(path.join(dir,id));
  for (const value of [first[0].text,JSON.stringify(first),file]) {
    for (const encoding of ['utf8','utf16le']) assert.ok(!bytes.includes(Buffer.from(value,encoding)));
  }
  assert.equal(store.find(file,'v2'),null);
  assert.equal(store.find(file+'.mat','v1'),null);
  const found=store.find(file.toUpperCase(),'v1');
  assert.equal(found.id,id);
  assert.equal(found.version,'v1');
  assert.ok(found.updated>=start && found.updated<=Date.now());
  assert.deepEqual(found.edits,first);
  assert.ok(!fs.existsSync(path.dirname(file)));
  assert.deepEqual(records(),[id],'Lookup must leave the draft available until user confirmation');
});

windows('separate running instances cannot replace or implicitly clear each other’s drafts',t=>{
  const {dir,file,store,spawn,records}=fixture(t);
  store.save(file,'v1',first);
  const [mine]=records();
  const original=fs.readFileSync(path.join(dir,mine));
  assert.equal(store.find(file,'v1'),null);
  const other=spawn(second);
  assert.equal(other.visible,null,'A live editor is not a recovery candidate');
  assert.equal(records().length,2);
  assert.deepEqual(fs.readFileSync(path.join(dir,mine)),original);
  const old=store.find(file,'v1');
  assert.deepEqual(old.edits,second);
  assert.notEqual(old.id,mine);
  assert.equal(store.clear(file),true);
  assert.deepEqual(records(),[old.id]);
  store.save(file,'v1',old.edits);
  assert.equal(store.clear(file,old.id),true);
  assert.deepEqual(records(),[mine]);
  store.save(file,'v1',[]);
  assert.deepEqual(records(),[]);
});

windows('atomic overwrite preserves the previous draft on replacement failure',t=>{
  const {file,store,dir,records}=fixture(t);
  store.save(file,'v1',first);
  const [id]=records(),dest=path.join(dir,id);
  const before=fs.readFileSync(dest);
  const rename=t.mock.method(fs,'renameSync',(from,to)=>{
    assert.equal(path.dirname(from),dir);
    assert.equal(to,dest);
    assert.ok(!fs.readFileSync(from).includes(Buffer.from(second[0].text)));
    throw Error('simulated busy destination');
  });
  assert.throws(()=>store.save(file,'v1',second),/busy destination/);
  rename.mock.restore();
  assert.deepEqual(records(),[id]);
  assert.deepEqual(fs.readFileSync(dest),before);
  store.save(file,'v1',second);
  assert.deepEqual(records(),[id]);
  assert.notDeepEqual(fs.readFileSync(dest),before);
  assert.equal(store.clear(file),true);
  assert.equal(store.clear(file),false);
});

windows('newest valid version wins, damaged or misplaced records are skipped intact',t=>{
  const {dir,file,store,records,spawn}=fixture(t);
  spawn();
  const [earlier]=records();
  spawn(second);
  const newest=store.find(file,'v1');
  assert.deepEqual(newest.edits,second);
  const dest=path.join(dir,newest.id);
  fs.copyFileSync(path.join(dir,earlier),dest);
  assert.equal(store.find(file,'v1').id,earlier,'Encrypted metadata must match the file name');
  fs.writeFileSync(dest,'truncated');
  assert.deepEqual(store.find(file,'v1').edits,first);
  assert.equal(store.clear(file,newest.id),false,'Do not remove a replacement via a stale handle');
  assert.equal(store.clear(file+'.mat',earlier),false);
  assert.equal(store.clear(file,'../other'),false);
  assert.equal(createRecovery({dir}).clear(file,earlier),false);
  assert.equal(store.clear(file,earlier),true);
  assert.equal(store.find(file,'v1'),null);
  assert.deepEqual(records(),[newest.id]);
});

windows('renamed file versions stay independent until the matching draft is explicitly cleared',t=>{
  const {file,store,spawn,records}=fixture(t);
  spawn(first,'v1');
  spawn(second,'v2');
  const newer=store.find(file,'v2');
  const old=store.find(file,'v1');
  assert.deepEqual(old.edits,first);
  assert.deepEqual(newer.edits,second);
  assert.equal(store.clear(file,newer.id),true);
  assert.equal(store.find(file,'v2'),null);
  assert.deepEqual(records(),[old.id]);
});

windows('invalid writes cannot erase an existing draft or leave plaintext temporary files',t=>{
  const {file,store,dir,records}=fixture(t);
  store.save(file,'v1',first);
  const [id]=records();
  const bytes=fs.readFileSync(path.join(dir,id));
  for (const bad of [null,'',{},[edit('x',{row:0})],[edit('x',{path:'.value()'})],
    Array(1025).fill(edit('a')),Array(101).fill(edit('x'.repeat(10000)))])
    assert.throws(()=>store.save(file,'v1',bad));
  assert.deepEqual(records(),[id]);
  assert.deepEqual(fs.readFileSync(path.join(dir,id)),bytes);
});
