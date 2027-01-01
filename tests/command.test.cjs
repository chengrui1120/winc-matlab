'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const {complete,signature}=require('../plugins/matlab/command.cjs');

function folder(t) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'winc-command-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  return cwd;
}
function unchanged(code) {
  assert.deepEqual(complete({code}),{code,cursor:null,hint:''},code);
}
const vars=[{name:'linspData'},{name:'linspFit'},{name:'linspData'}];

test('complete only the terminal identifier without adding syntax',()=>{
  const r=complete({code:'B = linsp'},null);
  assert.equal(r.code,'B = linspace');
  assert.match(r.hint,/1\/1.*MATLAB.*linspace/);
  assert.equal(complete({code:r.code},r.cursor).code,r.code);
  assert.equal(complete({code:'x=1;\r\n  y=sin(2)+mea'}).code,'x=1;\r\n  y=sin(2)+mean');
  assert.equal(complete({code:'a=1; f=@reshap'}).code,'a=1; f=@reshape');
  assert.equal(complete({code:'X .* writemat'}).code,'X .* writematrix');
  const word=complete({code:'  funct'});
  assert.equal(word.code,'  function');
  assert.match(word.hint,/关键字/);
});

test('Tab and Shift+Tab cycle the original prefix, skipping duplicates',()=>{
  const first=complete({code:'X = linsp',vars});
  assert.equal(first.code,'X = linspData');
  assert.match(first.hint,/1\/3.*工作区/);
  const second=complete({code:first.code,vars},first.cursor);
  assert.equal(second.code,'X = linspFit');
  assert.equal(complete({code:second.code,vars},second,true).code,first.code);
  const third=complete({code:second.code,vars},second.cursor);
  assert.equal(third.code,'X = linspace');
  assert.equal(complete({code:third.code,vars},third.cursor).code,first.code);
  assert.equal(complete({code:first.code,vars},first.cursor,true).code,third.code);
  assert.equal(complete({code:'X = linsp',vars},null,true).code,third.code);
  assert.equal(first.cursor.index,0,'later calls must not mutate earlier cursors');
});

test('workspace before local files before builtins, without reading file contents',t=>{
  const cwd=folder(t);
  const script=name=>fs.writeFileSync(path.join(cwd,name),'throw Error("Do not run this file");');
  for (const f of ['linspZulu.M','linspAlpha.m','linspData.m','linsp-Bad.m','linspOther.mat','linspOther.m.txt']) script(f);
  fs.mkdirSync(path.join(cwd,'linspDir.m'));
  script('linspDir.m/linspNested.m');
  const read=t.mock.method(fs,'readFileSync',()=>assert.fail('opened a script'));
  const list=t.mock.method(fs,'readdirSync');
  let r=complete({code:'linsp',cwd,vars});
  assert.match(r.hint,/1\/5.*工作区/);
  for (const value of ['linspFit','linspAlpha','linspZulu','linspace','linspData']) {
    r=complete({code:r.code,cwd,vars},r.cursor);
    assert.equal(r.code,value);
    if (['linspZulu','linspAlpha'].includes(value)) assert.match(r.hint,/当前目录/);
  }
  assert.equal(read.mock.callCount(),0);
  assert.equal(list.mock.callCount(),1,'a cycle scans the folder just once');
});

test('new text or folder resets the cycle, missing folders leave builtins usable',t=>{
  const cwd=folder(t);
  const first=complete({code:'linsp',vars,cwd});
  assert.equal(complete({code:'mean(linsp',vars,cwd},first.cursor).code,'mean(linspData');
  assert.equal(complete({code:'linsp',cwd:path.join(cwd,'missing')}).code,'linspace');
  const stale=complete({code:first.code,cwd:path.join(cwd,'missing')},first.cursor);
  assert.deepEqual(stale,{code:first.code,cursor:null,hint:''});
  const list=t.mock.method(fs,'readdirSync',()=>assert.fail('unexpected directory access'));
  for(const root of ['//host/share','\\\\host\\file','',undefined]) {
    assert.equal(complete({code:'linsp',cwd:root}).code,'linspace');
  }
  complete({code:'% linsp',cwd});
  assert.equal(list.mock.callCount(),0);
});

test('case-sensitive Unicode variables, invalid names and identifier boundaries',()=>{
  const vars=[null,{}, {name:'LoadMe'}, {name:'Load-me'}, {name:'Load;exit'}, {name:'速度01'}];
  assert.equal(complete({code:'Load',vars}).code,'LoadMe');
  assert.equal(complete({code:'load',vars}).code,'load');
  assert.equal(complete({code:'y=速',vars}).code,'y=速度01');
  for(const code of ['', ' ', 'linsp ', 'linsp;', 'linsp\n','2linsp','_linsp','1e','A.linsp',
    'A . linsp','pkg.linsp','linsp(', 'UnknownLocalName']) unchanged(code);
});

test('comments, block comments, shell commands and continuations suppress completion',()=>{
  for(const code of ['% linsp','%% linsp','x=1; % linsp','!echo linsp','   !linsp',
    'x=1 ... linsp','%{\nlinsp',' %{ \r\n %{\r\n%}\r\nlinsp']) unchanged(code);
  for(const prefix of ['% linsp\n','x=1;\r','x=1+ ... ignored\r\n','%{\n%{\n%}\n%}\n']) {
    assert.equal(complete({code:prefix+'linsp'}).code,prefix+'linspace');
  }
});

test('quoted text, doubled delimiters and conjugating or plain transpose',()=>{
  for (const code of ["'linsp","disp 'linsp","x='it''s linsp",'disp("linsp','s="a""linsp',
    "[X 'linsp","foo('x%foo linsp",'a=["linsp']) unchanged(code);
  for (const prefix of ["A' + ","A.' + ","A(1)' + ","C{1}' + ","[1,2]' + ","A'' + ",
    "disp('a''%b'); ", 'disp("a""%b"); ',"s='...'; ","[A 'a''b']; "]) {
    assert.equal(complete({code:prefix+'linsp'}).code,prefix+'linspace',prefix);
  }
});

test('signature tracks the innermost unfinished call and outer argument index',()=>{
  assert.match(signature('mean('),/^mean\(A, dim\).*第 1 个参数/);
  assert.match(signature('y = mean (A, '),/^mean\(.*第 2 个参数/);
  assert.match(signature('plot(x, sin('),/^sin\(/);
  assert.match(signature('plot(x, sin(Y), '),/^plot\(.*第 3 个参数/);
  assert.match(signature('mean([1,2;3,4], '),/^mean\(.*第 2 个参数/);
  assert.match(signature('mean(C{1,2}, '),/^mean\(.*第 2 个参数/);
  assert.match(signature("plot(X', ... % tail\r\n Y, "),/^plot\(.*第 3 个参数/);
  assert.match(signature('fprintf("a,%)""b", '),/^fprintf\(.*第 2 个参数/);
  assert.match(signature("fprintf('a,%''b)', "),/^fprintf\(.*第 2 个参数/);
});

test('no hint for closed or unknown calls, comments, members and strings',()=>{
  for(const code of ['','mean','mean(A)','if (','obj.mean(','unknownLocal(', 'mean(unknownLocal(',
    'mean(A]', 'mean(% x', '% mean(', '%{\nmean(', "disp('mean(", 's="mean(', '!mean(']) {
    assert.equal(signature(code),'',code);
  }
});
