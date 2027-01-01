'use strict';

// Keep the splitting rules in sync with wm_data.m / splitBlock. In particular,
// an explicit empty spreadsheet cell must never move later columns left.
function parseBlock(text,literal=false) {
  if (typeof text!=='string' || (!literal && !text.length) || text.length>10000)
    throw Error('粘贴内容不能为空或超过 10000 个字符。');
  const lines = text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n');
  const limit = '一次最多粘贴 4096 个单元格。';
  if (lines.length>4096) throw Error(limit);
  let width;
  return lines.map((line,index)=>{
    const cells = literal ? line.split('\t') :
      line.includes('\t') ? line.split('\t').map(cell=>cell.trim()) : line.trim().split(/\s+/);
    if (!literal && cells.some(cell=>!cell)) throw Error('粘贴区域中不能有空行或空单元格。');
    if (!index) {
      width=cells.length;
      if (width*lines.length>4096) throw Error(limit);
    } else if (cells.length!==width) throw Error('粘贴区域各行的列数必须一致。');
    return cells;
  });
}

const changed = '变量的大小或类型已变化，请刷新后重试。';
const positive = n=>Number.isSafeInteger(n) && n>0;
const real = /(?:(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|inf|nan)/.source;
const complex = '(?:'+real+'[+-])?(?:'+real+')?[ij]';
const numeric = new RegExp('^(?:true|false|[+-]?(?:'+real+'|'+complex+'))$','i');
const table = cls=>cls==='table' || cls==='timetable';
// Replacing the whole text held in a cell is the one operation that can
// resize a child. MATLAB still checks the size at each step of the batch.
const resizedText = (page,edit)=>page?.editsApplied && page.class==='char' &&
  page.path?.endsWith('}') && edit.expectedClass==='char' && page.size!==edit.expectedSize;
// Only keep the visible column names needed to resolve .Field in the preview.
// Do not send display metadata to fileBatch or retain the entire source page.
const tableColumns = new WeakMap();

function safePath(path) {
  if (typeof path!=='string' || path.length>4096) return false;
  const token=/\.[A-Za-z][\p{L}\p{N}_]*|\([1-9]\d*\)|\{[1-9]\d*\}|\[[1-9]\d*\]/uy;
  while (token.lastIndex<path.length) {
    const part=token.exec(path)?.[0];
    if (!part || (part[0]!=='.' && !positive(Number(part.slice(1,-1))))) return false;
  }
  return true;
}

function stage(edits,req,page) {
  const {name,row,col,slice,expectedSize,expectedClass,text,path='',literal=false} = req;
  if (![name,expectedSize,expectedClass].every(x=>typeof x==='string' && x.length))
    throw Error('缺少变量名、大小或类型，请刷新后重试。');
  if (!safePath(path)) throw Error('变量路径无效，请刷新后重试。');
  if (typeof literal!=='boolean') throw Error('文本模式无效。');
  const block=parseBlock(text,literal);
  const rows=block.length, cols=block[0].length;
  const dims=expectedSize.split('×').map(Number);
  if (dims.length<2 || !dims.every(positive) || ![row,col,slice].every(positive) ||
      row-1+rows>dims[0] || col-1+cols>dims[1] || slice>dims.slice(2).reduce((a,b)=>a*b,1))
    throw Error('单元格区域超出矩阵范围，请刷新。');
  // Leave casting and range checks to MATLAB. Never round a 64-bit integer
  // through a JavaScript Number while previewing or transmitting an edit.
  if (!literal && block.some(line=>line.some(value=>!numeric.test(value))))
    throw Error('请输入数值或逻辑值，不能输入表达式。');
  let length=text.length;
  for (const edit of edits) {
    if (edit.name===name && (edit.path || '')===path &&
        (edit.expectedSize!==expectedSize || edit.expectedClass!==expectedClass) &&
        !(page?.size===expectedSize && page.path===path && expectedClass==='char' && resizedText(page,edit)))
      throw Error(changed);
    length+=edit.text.length;
  }
  if (edits.length>=1024 || length>1000000)
    throw Error('待保存的修改最多 1024 次、共 1000000 个字符，请先保存。');
  // These are exactly the fields sent to fileBatch, independent of UI state.
  const edit={name,row,col,slice,expectedSize,expectedClass,text};
  if (path) edit.path=path;
  if (literal) edit.literal=true;
  if (table(expectedClass) && page?.name===name && (page.path || '')===path && page.columns)
    tableColumns.set(edit,{col:page.col,columns:page.columns.slice()});
  edits.push(edit);
  return {rows,cols};
}

// Express the top-left corner of a direct child's block in parent coordinates.
// A scalar cell element and a single-value table column have unambiguous
// mappings. Other children need MATLAB to regenerate their summary.
function inParent(parent,child) {
  const path=parent.path || '';
  if (!child.path?.startsWith(path)) return;
  const token=child.path.slice(path.length);
  const cls=parent.class || parent.expectedClass;
  if (cls!=='cell' && !table(cls)) return;
  const size=child.size || child.expectedSize;
  const dims=(parent.size || parent.expectedSize).split('×').map(Number);
  if (table(cls) && size===dims[0]+'×1') {
    let col;
    if (/^\[[1-9]\d*\]$/.test(token)) col=Number(token.slice(1,-1));
    else if (/^\.[A-Za-z][\p{L}\p{N}_]*$/u.test(token)) {
      const names=tableColumns.get(parent) || parent;
      const index=names.columns?.indexOf(token.slice(1));
      if (index>=0) col=names.col+index;
    }
    if (col>=1 && col<=dims[1]) return {row:child.row,col,slice:1};
  }
  if (cls==='cell' && size==='1×1' && /^\{[1-9]\d*\}$/.test(token)) {
    const i=Number(token.slice(1,-1))-1;
    if (i<dims.reduce((a,b)=>a*b,1)) return {
      row:i%dims[0]+1,col:Math.floor(i/dims[0])%dims[1]+1,slice:Math.floor(i/(dims[0]*dims[1]))+1
    };
  }
}

// Apply edits in submission order to a freshly read MATLAB page. All absolute
// positions use MATLAB's one-based coordinates. Only the viewport is allocated.
function overlay(data,edits,applied=0) {
  const same = edit=>(edit.path || '')===(data.path || '');
  if (edits.some(edit=>edit.name===data.name && same(edit) && !resizedText(data,edit) &&
      (edit.expectedSize!==data.size || edit.expectedClass!==data.class)))
    throw Error(changed);
  const rows=data.data.length, cols=data.data[0]?.length || 0;
  data.dirty=data.data.map(line=>line.map(()=>false));
  data.raw ??= data.data.map(line=>line.slice());
  for (const [index,edit] of edits.entries()) {
    if (edit.name!==data.name || same(edit) && resizedText(data,edit)) continue;
    let from=edit, view=data;
    if (!same(edit)) {
      if ((edit.path || '').length>(data.path || '').length) from=inParent(data,edit);
      else view=inParent(edit,data);
    }
    if (!from || !view || from.slice!==view.slice) continue;
    const y=from.row-view.row, x=from.col-view.col;
    if (y>=rows || x>=cols) continue;
    const block=parseBlock(edit.text,edit.literal);
    const bottom=Math.min(rows,y+block.length), right=Math.min(cols,x+block[0].length);
    for (let r=Math.max(0,y);r<bottom;r++) {
      for (let c=Math.max(0,x);c<right;c++) {
        if (index>=applied) data.data[r][c]=data.raw[r][c]=block[r-y][c-x];
        data.dirty[r][c]=true;
      }
    }
  }
  return data;
}

module.exports = {stage,overlay,parseBlock};
