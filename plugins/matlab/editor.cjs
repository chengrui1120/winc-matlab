'use strict';
const path = require('node:path');

function selected(lines, sel) {
  if (!sel || !sel.start || !sel.end) return '';
  const a = sel.start.line - 1, b = sel.end.line - 1;
  const parts = lines.slice(a,b+1);
  if (!parts.length) return '';
  parts[parts.length-1] = Array.from(parts.at(-1)).slice(0,sel.end.column-1).join('');
  parts[0] = Array.from(parts[0]).slice(sel.start.column-1).join('');
  return parts.join('\n');
}
function section(lines, caret) {
  let from = 0;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*%\{\s*$/.test(lines[i])) { depth++; continue; }
    if (/^\s*%\}\s*$/.test(lines[i])) { depth = Math.max(0,depth-1); continue; }
    if (depth || !/^\s*%%(?:\s|$)/.test(lines[i])) continue;
    if (i >= caret) return lines.slice(from,i).join('\n');
    from = i;
  }
  return lines.slice(from).join('\n');
}
function program(action, context, doc, follow) {
  const file = context.path || doc?.path;
  if (context.remote || !file || !path.isAbsolute(file) || !/\.m$/i.test(file) || /[\r\n\0]/.test(file))
    throw Error('请选择本地 MATLAB 脚本（.m）。');
  const same = doc?.path && !doc.remote && path.resolve(doc.path).toLowerCase() === path.resolve(file).toLowerCase();
  const cwd = follow ? path.dirname(file) : undefined;
  if (action === 'run') {
    if (same && doc.modified) throw Error('脚本有未保存的更改，请先按 Ctrl+S 保存，或执行选区。');
    if (context.target === 'editor' && !same) throw Error('活动文件已更改，请回到脚本重试。');
    return {op:'run',file,cwd};
  }
  if (!same || typeof doc.text !== 'string') throw Error('请在 .m 编辑器中运行选区或分节。');
  const lines = doc.text.split(/\r\n?|\n/);
  const sel = doc.selections?.[0];
  const code = action === 'selection' ?
    (doc.selections || []).map(s => selected(lines,s)).filter(Boolean).join('\n') :
    section(lines,(sel?.reversed ? sel.start : sel?.end)?.line || 1);
  if (!code.trim()) throw Error(action === 'selection' ? '请先选中要执行的 MATLAB 代码。' : '当前分节为空。');
  return {op:'eval',code,cwd};
}
module.exports = {program,selected,section};
