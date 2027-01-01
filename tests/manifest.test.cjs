'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../plugins/matlab/plugin.json');
const root = path.dirname(require.resolve('../plugins/matlab/plugin.json'));
const {pages, buttons, menus, keybindings, settings} = manifest.contributes;

test('plugin identity and command references agree across all entry points',()=>{
  assert.equal(manifest.id,'chengrui1120.matlab');
  assert.ok(manifest.permissions.includes('commands'));
  for (const {command} of [...buttons,...menus,...keybindings]) {
    const [kind,target] = command.split(':');
    assert.ok(['main','page'].includes(kind),command);
    assert.ok(target.startsWith(manifest.id+'.'),command);
    const action=target.slice(manifest.id.length+1);
    assert.ok(action,command);
    if (kind==='page') assert.ok(pages.some(page=>page.id===action),command);
  }
});

test('the Windows launcher and packaged runtime sources agree',()=>{
  // Winc extracts the compiled launcher at install time. A fresh checkout
  // needs only its Go sources and the files that ship beside it.
  const {command,files} = manifest.main;
  assert.equal(command,'${plugin:dir}/.winc-bin/winc-matlab.exe');
  assert.ok(manifest.permissions.some(p=>p.kind==='process' && p.command===command));
  assert.ok(fs.statSync(path.join(root,'main.go')).isFile());
  assert.ok(files.includes('main.cjs'),'Missing Node entry point');
  assert.equal(new Set(files).size,files.length,'Duplicate runtime file');
  for (const file of files) {
    assert.ok(!path.isAbsolute(file) && !file.split(/[\\/]/).includes('..'),file);
    assert.ok(fs.statSync(path.join(root,file)).isFile(),file);
  }
});

test('editor previews, MAT and FIG associations, native figures and toolbar limits',()=>{
  const byId = new Map(pages.map(page=>[page.id,page]));
  assert.equal(byId.size,pages.length);
  assert.equal(byId.get('results').where,'preview');
  assert.ok(byId.get('results').preview.patterns.includes('*.m'));
  assert.ok(byId.get('fig').opens.includes('*.fig'));
  assert.ok(byId.get('mat').opens.includes('*.mat'));
  assert.equal(settings.find(x=>x.key==='nativeFigures').default,true);
  const counts = new Map();
  for (const b of buttons) {
    counts.set(b.where,(counts.get(b.where)||0)+1);
    assert.ok(counts.get(b.where)<=4,'Winc ignores buttons beyond the fourth on '+b.where);
  }
});
