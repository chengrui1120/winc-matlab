'use strict';
const split=require('./split.cjs');
const grid=require('./grid.cjs');
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi));
const panel=v=>['results','lab'].includes(v.page);

// Keep only coordinates and navigation, never cached workspace values.
function tabs(v) {
  if (v.file) {
    // Share pending writes, never the viewport or selected tab of a second pane.
    if (!v.book) return [];
    const panes=v.book.panes ??= new WeakMap();
    if (!panes.has(v)) panes.set(v,[]);
    return panes.get(v);
  }
  return v.variableTabs ??= [];
}
// A breadcrumb holds only coordinates. Do not retain a parent MATLAB page
// whose cell summaries may be stale after editing one of its descendants.
function location(v) {
  const {row,col,slice,slices,parent,gridReady}=v.data;
  return {row,col,slice,slices,parent,selection:gridReady?grid.absolute(v):null};
}
// Follow the same links MATLAB supplied. A single table hit can traverse
// both a column and a cell, e.g. ".samples{12}". Expose both destinations.
function child(v,link) {
  const trail=[...v.trail];
  let parent=location(v);
  const cell=/^(\.\w+|\[\d+\])(\{([1-9]\d*)\})$/.exec(link);
  if (cell) {
    trail.push(cell[1]);
    const row=Number(cell[3]);
    parent={row,col:1,slice:1,slices:1,parent};
    link=cell[2];
  }
  return {trail:[...trail,link],at:{parent}};
}
function ancestor(v,depth) {
  if (!Number.isInteger(depth) || depth<0 || depth>v.trail.length) return null;
  let at=location(v);
  for (let i=v.trail.length;i>depth;i--) at=at?.parent;
  return {trail:v.trail.slice(0,depth),at:at || {}};
}
function remember(v) {
  if (!v.data || v.page==='workspace' || v.file && !v.trusted) return;
  const d=v.data, list=tabs(v);
  let item=list.find(t=>t.name===d.name);
  if (!item) {
    if (list.length>=8) list.shift();
    list.push(item={name:d.name});
  }
  item.at=location(v);
  item.trail=v.trail.slice();
}
function prune(v,vars) {
  const list=tabs(v);
  for (let i=list.length-1;i>=0;i--) if (!vars.some(x=>x.name===list[i].name)) list.splice(i,1);
}
function extent(v,state,at={}) {
  // Leave room for the toolbar, variable tabs, address, and slice selector.
  const w=v.width || 800;
  const h=panel(v) && !v.zoom ? split.metrics(v,state).mat : v.height || 720;
  const pitch=v.zoom?37:30;
  const header=(panel(v)?112:130)+(at.slices>1?34:0)+(w<640?34:0);
  return {
    rows:clamp(Math.floor((h-header-6)/pitch)-1,3,v.zoom?32:16),
    cols:clamp(Math.floor((w-44)/(v.zoom?112:94)),2,8)
  };
}
function selectRect(v) {
  const d=v.data,{r,c,lastR,lastC}=grid.bounds(v);
  return {name:d.name,...(d.path?{path:d.path}:{}),row:d.row+r,col:d.col+c,
    slice:d.slice,rows:lastR-r+1,cols:lastC-c+1,expectedSize:d.size,expectedClass:d.class};
}
function validRange(d,range) {
  return range && [range.r,range.y].every(i=>i+d.row>=1 && i+d.row<=d.totalRows) &&
    [range.c,range.x].every(i=>i+d.col>=1 && i+d.col<=d.totalCols);
}
function position(d,value) {
  const parts = String(value).trim().split(/[,，\s]+/).map(Number);
  const dims=d.dimensions?.slice(2) || [];
  if (!parts.length || !parts.every(n=>Number.isSafeInteger(n)&&n>=1) ||
      parts.length>3 && parts.length!==dims.length+2)
    throw Error('请输入行、列和切片号，或逐维输入下标。');
  let slice=parts[2] || d.slice;
  if (parts.length>3) {
    let stride=1;
    slice=1;
    for (let i=0;i<dims.length;i++) {
      if (parts[i+2]>dims[i]) throw Error('切片下标越界。');
      slice+=(parts[i+2]-1)*stride;
      stride*=dims[i];
    }
  }
  if (parts[0]>d.totalRows || (parts[1]||1)>d.totalCols || slice>d.slices)
    throw Error('目标位置超出数组范围。');
  return {row:parts[0],col:parts[1]||1,slice};
}
function sortVars(list,sort) {
  if (!sort) return list;
  const key=sort.key;
  const number=x=>key==='size'?x.size.split('×').reduce((a,b)=>a*Number(b),1):x.bytes;
  const collator=new Intl.Collator('zh-CN',{numeric:true});
  return list.sort((a,b)=>sort.direction*(['bytes','size'].includes(key)?
    number(a)-number(b):collator.compare(a[key],b[key])));
}
module.exports={tabs,location,child,ancestor,remember,prune,extent,selectRect,validRange,position,sortVars};
