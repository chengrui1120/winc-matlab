'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Only acquire missing glyphs when a new data page arrives. Pointer frames
// are rendered locally and never wait for a MATLAB computation.
const glyphs = new Map();
const alphabet = Array.from({length:95},(_,i)=>String.fromCharCode(i+32)).join('')+'…×−';
const plain = value => String(value ?? '').replace(/[\x00-\x1f\x7f]+/g,' ');
const clean = value => plain(value).replace(/[\uD800-\uDFFF]/g,'?');
const display = value=>clean(String(value ?? '').slice(0,160));
const matrix = d => /^(?:double|single|logical|u?int(?:8|16|32|64))$/.test(d.class);
async function prepare(d,query) {
  if (!d.data.length || !d.columns.length || d.class==='struct' && d.columns.join()==='Field,Value,Size,Class') return;
  const needed = new Set(alphabet);
  for (const label of [...d.columns,...(d.rowLabels || []),...d.data.flat(),...(d.raw?.flat() || [])])
    for (const ch of display(label)) needed.add(ch);
  if (needed.size>2048) return;
  await prepareGlyphs(needed,query);
  d.gridReady=true;
}
function prepareText(value,query) {
  const needed=new Set([...display(value)].filter(ch=>!glyphs.has(ch)));
  if (needed.size) return prepareGlyphs(needed,query);
}
async function prepareGlyphs(needed,query) {
  if (glyphs.size+needed.size>8192) {
    for (const ch of glyphs.keys()) if (!alphabet.includes(ch)) glyphs.delete(ch);
  }
  const missing = [...needed].filter(ch=>!glyphs.has(ch));
  while (missing.length) {
    const chars = missing.splice(0,512).join('');
    const out = await query({op:'glyphs',chars});
    const bytes = Buffer.from(out.data,'base64');
    if (bytes.length!==chars.length*1280 || out.widths?.length!==chars.length) throw Error('字形数据不完整');
    for (let i=0;i<chars.length;i++) glyphs.set(chars[i],{
      width:out.widths[i],alpha:bytes.subarray(i*1280,(i+1)*1280)
    });
  }
}
const clamp = (n,max) => Math.min(max,Math.max(0,n));
const selected = (r=0,c=0) => ({r,c,y:r,x:c});
// Retain the direction of a drag. A local anchor may be outside a newly
// scrolled page. Only the renderer clips it to the current viewport.
function absolute(v) {
  const {row,col}=v.data, {r,c,y,x}=v.range || selected();
  return {r:r+row,c:c+col,y:y+row,x:x+col};
}
function relative({row,col},{r,c,y,x}) {
  return {r:r-row,c:c-col,y:y-row,x:x-col};
}
function bounds(v) {
  const {r,c,y,x}=v.range || selected();
  return {r:Math.min(r,y),c:Math.min(c,x),lastR:Math.max(r,y),lastC:Math.max(c,x)};
}
function address(v) {
  const {r,c,lastR,lastC}=bounds(v), d=v.data;
  const name=(a,b)=>a===b?''+a:a+':'+b;
  const indices=d.sliceIndices?.length?d.sliceIndices.join(','):d.slice;
  return d.name+(d.path || '')+'('+name(d.row+r,d.row+lastR)+','+name(d.col+c,d.col+lastC)+(d.slices>1?','+indices:'')+')';
}
function copy(v) {
  const {r,c,lastR,lastC}=bounds(v);
  const data = v.data.raw || v.data.data;
  if (r<0 || c<0 || lastR>=data.length || lastC>=v.data.columns.length)
    throw Error('选区超出当前视口，请按完整选区读取。');
  const lines = data.slice(r,lastR+1).map(row=>row.slice(c,lastC+1).map(plain).join('\t'));
  // Match wm_data.rangeResult: the parser strips one trailing row delimiter.
  if (lines.at(-1)==='') lines.push('');
  const tsv = lines.join('\r\n');
  if (!tsv || tsv.length>10000) throw Error('选区为空或超过 10000 字符，请缩小选区。');
  return tsv;
}
function editable(v,c=bounds(v).c,r=bounds(v).r) {
  const d=v.data;
  return d.editableCells?.[r]?.[c] ?? (d.editable || !!d.editableColumns?.[c]);
}
function literal(d,r,c) {
  return d.literalCells?.[r]?.[c] ?? d.literalColumns?.[c] ?? false;
}
function node(v) {
  const height = Math.max(96,(v.zoom==='mat'?37:30)*(v.data.data.length+1)+1);
  return {type:'canvas',id:'sheet',version:1,formats:['rgbaFile','rgbaBase64'],height,hover:true,
    label:'变量 '+v.data.name+'，双击编辑或展开，滚轮滚动，Shift 扩选，拖动列边界调整宽度'};
}

// File frames use Winc's private, empty staging file. Never write to a user
// document, an arbitrary path or a symlink provided as the target.
function deliver(p,bytes) {
  const {width,height,target}=p;
  if (p.format==='rgbaBase64') return {width,height,data:bytes.toString('base64')};
  const file=target?.path;
  if (p.format!=='rgbaFile' || !file || target.remote || !path.isAbsolute(file) ||
      !/^winc-view-[\w-]+$/i.test(path.basename(path.dirname(file))) ||
      path.dirname(path.dirname(file)).toLowerCase()!==path.resolve(os.tmpdir()).toLowerCase() ||
      fs.lstatSync(path.dirname(file)).isSymbolicLink() || !fs.lstatSync(file).isFile())
    throw Error('Winc 的画布临时文件无效。');
  const fd=fs.openSync(file,'r+');
  try {
    const stat=fs.fstatSync(fd);
    if (stat.size!==0 || stat.nlink!==1) throw Error('Winc 画布缓存不为空。');
    fs.writeFileSync(fd,bytes);
  } finally {fs.closeSync(fd);}
  return {width,height,token:target.token,bytes:bytes.length};
}
// Widths use logical pixels and absolute column numbers, so the same
// column keeps its size across pages, slices and display scale changes.
const layouts=new WeakMap();
function layout(v) {
  let views=layouts.get(v);
  if (!views) layouts.set(v,views=new Map());
  const d=v.data, id=JSON.stringify([v.file,d.name,d.path,d.class,d.size]);
  let state=views.get(id);
  if (!state) {
    if (views.size>=16) views.delete(views.keys().next().value);
    state={widths:new Map(),dx:0,dy:0};
    views.set(id,state);
  }
  return state;
}
const scaleOf=(v,k)=>k*(v.zoom==='mat'?1.18:1);
const glyph=ch=>glyphs.get(ch) || glyphs.get('?');
function textWidth(value) {
  let w=0;
  for (const ch of display(value)) w+=(glyph(ch)?.width || 16)/2;
  return w;
}
function geometry(v,{width,height,scale}) {
  const d=v.data,state=layout(v),w=width/scale,h=height/scale;
  const labels=d.rowLabels || [];
  const header=labels.length ? Math.min(178,16+Math.max(...labels.map(s=>String(s).length))*9)
    : String(d.row+d.data.length-1).length*9+16;
  const headW=Math.min(w/(labels.length?2.5:4),Math.max(42,header));
  const count=d.columns.length, space=w-headW, min=Math.min(40,space/(count+1));
  const preferred=d.columns.map((_,j)=>state.widths.get(d.col+j));
  const flexible=preferred.filter(value=>value===undefined).length;
  const extra=space-count*min;
  const fixed=preferred.reduce((sum,width)=>sum+Math.max(0,(width || 0)-min),0);
  const widths=preferred.map(value=>{
    if (!fixed) return space/count;
    if (flexible && fixed<extra) return value==null ? min+(extra-fixed)/flexible : Math.max(min,value);
    return min+Math.max(0,(value || 0)-min)*extra/fixed;
  });
  const edges=[headW];
  for (const size of widths) edges.push(edges.at(-1)+size);
  edges[count]=w;
  return {rowH:h/(d.data.length+1),headW,widths,edges,min,w,h,state};
}
function divider(g,x,y) {
  if (y<0 || y>=g.rowH || g.widths.length<2) return -1;
  return g.widths.findIndex((size,j)=>Math.abs(g.edges[j+1]-x)<=Math.min(5,size/4));
}
// Transfer space between neighbours, never push the last column off-canvas.
// A direct drag keeps the left edge fixed. Auto-fit can borrow on either side.
function resize(v,g,drag,end,fit=false) {
  const {index,widths}=drag;
  const next=widths.slice();
  const right=widths.slice(index+1).map((_,k)=>index+k+1);
  const left=widths.slice(0,index).map((_,k)=>index-1-k);
  const donors=fit ? right.concat(left) : right.length ? right : left;
  let delta=Math.max(g.min,end)-widths[index];
  for (const j of donors) {
    const move=Math.min(delta,next[j]-g.min);
    next[j]-=move;
    next[index]+=move;
    delta-=move;
    if (delta<=0) break;
  }
  const prefs=g.state.widths;
  next.forEach((width,j)=>{
    const column=v.data.col+j;
    prefs.delete(column);
    prefs.set(column,width);
  });
  while (prefs.size>256) prefs.delete(prefs.keys().next().value);
}
function events(v,p,busy) {
  const d=v.data, R=d.data.length, C=d.columns.length;
  const rows=d.totalRows || d.row+R-1, cols=d.totalCols || d.col+C-1;
  let g=geometry(v,p), row=d.row, col=d.col, range=absolute(v);
  const before=range;
  let edit=false,initial='',context=false,pointer=null;
  const limit=(value,max)=>1+clamp(value-1,max-1);
  const pan=(dy,dx)=>{
    row=limit(row+dy,Math.max(1,rows-R+1));
    col=limit(col+dx,Math.max(1,cols-C+1));
  };
  const reveal=()=>{
    row=Math.max(range.y-R+1,Math.min(range.y,row));
    col=Math.max(range.x-C+1,Math.min(range.x,col));
  };
  const set=(r,c,extend=false)=>{
    range=extend ? {...range,y:r,x:c} : selected(r,c);
  };
  const wheel=(key,delta,step)=>{
    const value=g.state[key]+delta;
    const count=Math.trunc(value/step);
    g.state[key]=value-count*step;
    return count;
  };
  const records=p.events || [];
  // When the pointer stays at the edge, the newly loaded viewport triggers
  // a redraw without new events. Stop as soon as up, cancel or a limit wins.
  const input=!records.length && v.drag?.edge ? [v.drag.edge] : records;
  for (const e of input) {
    pointer=null;
    if (e.type==='cancel') {v.drag=null;continue;}
    if (busy || v.confirm || v.gridEditing) {
      if (!v.moving) v.drag=null;
      continue;
    }
    const shift=e.modifiers?.includes('shift');
    if (e.type==='wheel') {
      let dx=Number.isFinite(e.dx)?e.dx:0,dy=Number.isFinite(e.dy)?e.dy:0;
      if ((shift || rows<=R && cols>C) && Math.abs(dy)>Math.abs(dx)) {dx=dy;dy=0;}
      // Ignore the small perpendicular drift of a touchpad gesture.
      const step=Math.max(1,Math.round(g.rowH));
      if (Math.abs(dx)>Math.abs(dy)) {
        pan(0,wheel('dx',dx,Math.min(52,step)));
        if (dx<0 && col===1 || dx>0 && col+C>cols) g.state.dx=0;
      } else {
        pan(wheel('dy',dy,step),0);
        if (dy<0 && row===1 || dy>0 && row+R>rows) g.state.dy=0;
      }
      continue;
    }
    if (e.type==='key') {
      v.drag=null;
      const {x,y}=range;
      const keys={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0],
        PageDown:[R,0],PageUp:[-R,0],Home:[0,1-x],End:[0,cols-x]};
      if (Object.hasOwn(keys,e.key)) {
        const [dy,dx]=keys[e.key];
        set(limit(y+dy,rows),limit(x+dx,cols),shift);
        if (e.key==='PageDown' || e.key==='PageUp') pan(dy,0);
        reveal();
      } else {
        const text=e.key==='Space'?' ':e.key;
        if (e.key!=='Enter' && (typeof text!=='string' || !/^[^\x00-\x1f\x7f]$/u.test(text) ||
            e.modifiers?.some(m=>m!=='shift'))) continue;
        set(y,x);
        reveal();
        edit=true;
        if (e.key!=='Enter') initial+=text;
      }
      continue;
    }
    if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) continue;
    const edge=divider(g,e.x,e.y);
    if (e.type==='move' && e.buttons?.length===0) v.drag=null;
    if (e.type==='move' && !v.drag) {pointer=e;continue;}
    if (e.type==='down' && e.button==='left' && edge>=0) {
      const drag={index:edge,widths:g.widths,start:e.x};
      if (e.clicks===2) {
        const widest=Math.max(textWidth(d.columns[edge]),...d.data.map(line=>textWidth(line[edge])));
        resize(v,g,drag,Math.ceil(widest*scaleOf(v,1))+24,true);
        g=geometry(v,p);
        v.drag=null;
      } else v.drag=drag;
      continue;
    }
    if (v.drag?.widths && (e.type==='move' || e.type==='up')) {
      const {widths,index,start}=v.drag;
      resize(v,g,v.drag,widths[index]+e.x-start);
      g=geometry(v,p);
      if (e.type==='up') v.drag=null;
      continue;
    }
    const r=clamp(Math.floor(e.y/g.rowH)-1,R-1);
    const column=clamp(g.edges.findLastIndex(x=>x<=e.x),C-1);
    if (e.type==='down' && (e.button==='left' || e.button==='right')) {
      const across=e.x<g.headW,down=e.y<g.rowH;
      const hitRow=row+r,hitCol=col+column;
      const inside=hitRow>=Math.min(range.r,range.y) && hitRow<=Math.max(range.r,range.y) &&
        hitCol>=Math.min(range.c,range.x) && hitCol<=Math.max(range.c,range.x);
      context=e.button==='right';
      if (down || across) {
        const anchor=shift && !context ? range : selected(hitRow,hitCol);
        range={r:down?1:anchor.r,c:across?1:anchor.c,y:down?rows:hitRow,x:across?cols:hitCol};
      } else if (!context || !inside) set(hitRow,hitCol,shift && !context);
      v.drag=context ? null : {across,down};
      if (!context && e.clicks===2 && !down && !across) {
        set(hitRow,hitCol);
        edit=true;v.drag=null;
      }
    } else if (v.drag && (e.type==='move' || e.type==='up')) {
      const {across,down}=v.drag;
      if (e.type==='move') {
        const step=(x,start,end,unit)=>x<start+7 ? -1-clamp(Math.floor((start-x)/unit),3) :
          x>=end-7 ? 1+clamp(Math.floor((x-end)/unit),3) : 0;
        const dy=down?0:step(e.y,g.rowH,g.h,g.rowH);
        const dx=across?0:step(e.x,g.headW,g.w,g.widths[column]);
        pan(dy,dx);
        v.drag.edge=dy || dx ? {type:'move',x:e.x,y:e.y} : null;
      }
      set(down?rows:row+r,across?cols:col+column,true);
      if (e.type==='up') v.drag=null;
    }
  }
  const scroll=row!==d.row || col!==d.col ? {row,col,slice:d.slice,range,drag:v.drag || null} : null;
  const changed=!!scroll || ['r','c','y','x'].some(k=>before[k]!==range[k]);
  v.range=relative(d,range);
  return {changed,edit,initial,context,scroll,pointer};
}
const replay=(v,p)=>events(v,p,false);

// Fit full values on narrow canvases by wrapping at measured glyph widths.
// Leave both the hovered row and the active selection unobstructed.
function tooltip(tip,left,top,bottom,box) {
  const {w,h,scale,pad,lineH,selection}=box;
  const width=Math.min(w,Math.ceil(textWidth(tip.text)*scale)+2*pad);
  const l=clamp(left,w-width);
  const lines=[];
  let line='',used=0;
  for (const ch of tip.text) {
    const dx=(glyph(ch)?.width || 16)*scale/2;
    if (line && used+dx>width-2*pad) {
      lines.push(line);
      line='';used=0;
    }
    line+=ch;
    used+=dx;
  }
  lines.push(line);
  const clear=selection && l<selection.right && l+width>selection.left ?
    (a,b)=>a>=selection.bottom || b<=selection.top : ()=>true;
  for (let count=Math.min(lines.length,Math.floor(h/lineH));count>0;count--) {
    const height=count*lineH;
    const t=[bottom,top-height,0,h-height].find(y=>y>=0 && y+height<=h &&
      (y>=bottom || y+height<=top) && clear(y,y+height));
    if (t===undefined) continue;
    if (count<lines.length) lines[count-1]+='…';
    return {l,t,width,height,lines:lines.slice(0,count)};
  }
}
const lastMove=new WeakMap();
// Colors are 0xRRGGBB. The canvas expects straight-alpha RGBA bytes.
const rgba = n => (0xff000000 | ((n&255)<<16) | (n&0xff00) | (n>>16))>>>0;
function frame(v,p,busy=false) {
  const {width:w,height:h,scale:k}=p;
  if (![w,h].every(n=>Number.isInteger(n)&&n>0&&n<=8192) || !Number.isFinite(k) || !(k>0) ||
      w*h>(p.format==='rgbaBase64'?194560:16777216)) throw Error('画布尺寸超出范围。');
  const d=v.data, R=d.data.length, C=d.columns.length;
  const {pointer,...action}=events(v,p,busy);
  const g=geometry(v,p);
  const sel=bounds(v);
  const visible=sel.r<R && sel.lastR>=0 && sel.c<C && sel.lastC>=0;
  const x=i=>Math.round((i<0?0:g.edges[i])*k);
  const y=i=>Math.round((i+1)*g.rowH*k);
  const scale=scaleOf(v,k);
  const pad=Math.round(10*k), stroke=Math.max(1,Math.round(k));
  const hot=v.drag?.index ?? (pointer ? divider(g,pointer.x,pointer.y) : -1);
  let tip=null;
  if (pointer && !busy && !v.gridEditing && pointer.y>=g.rowH && pointer.x>=g.headW) {
    const i=Math.floor(pointer.y/g.rowH)-1,j=g.edges.findLastIndex(x=>x<=pointer.x);
    if (i<R && j>=0 && j<C) {
      const value=display(d.data[i][j]);
      if (value.endsWith('…') || textWidth(value)*scale>x(j+1)-x(j)-2*pad) {
        const full=String(d.raw?.[i]?.[j] ?? value);
        tip={i,j,text:full.length>160 ? display(full.slice(0,159))+'…' : display(full)};
      }
    }
  }
  // Winc may send dozens of hover moves over the same text. Reuse its
  // existing image for identical moves, but always honor explicit redraws.
  if (pointer && p.format==='rgbaFile' && p.events.every(e=>e.type==='move' && !e.buttons?.length)) {
    const hover=tip ? tip.i+','+tip.j : hot;
    const last=lastMove.get(d.data);
    if (last?.hover===hover && last.width===w && last.height===h && last.scale===k && !p.initial)
      return {result:{unchanged:true},...action};
    lastMove.set(d.data,{hover,width:w,height:h,scale:k});
  } else lastMove.delete(d.data);
  const pixels=new Uint32Array(w*h);
  const bytes=Buffer.from(pixels.buffer);
  function fill(left,top,right,bottom,color) {
    const a=clamp(left,w), b=clamp(right,w), px=rgba(color);
    for (let j=clamp(top,h),end=clamp(bottom,h);j<end;j++) pixels.fill(px,w*j+a,w*j+b);
  }
  function label(value,l,r,cy,align,color,highlight=false) {
    const chars=[];
    let len=0;
    for (const c of display(value)) {
      const g=glyph(c);
      if (!g) continue;
      if ((len+g.width)*scale/2>r-l) {
        const mark=glyph('…');
        while (chars.length && (len+mark.width)*scale/2>r-l) len-=chars.pop().width;
        if (mark.width*scale/2<=r-l) {chars.push(mark);len+=mark.width;}
        break;
      }
      chars.push(g);len+=g.width;
    }
    const start=align==='right'?r-len*scale/2:align==='center'?(l+r-len*scale/2)/2:l;
    const top=Math.round(cy-10*scale);
    if (highlight) {
      fill(Math.round(start)-stroke,top,Math.round(start+len*scale/2)+stroke,Math.round(cy+10*scale),0x286acb);
      color=0xffffff;
    }
    let dx=0;
    for (const g of chars) {
      const left=Math.round(start+dx*scale/2);
      dx+=g.width;
      const gw=Math.max(1,Math.round(start+dx*scale/2)-left),gh=Math.round(20*scale);
      for (let j=0;j<gh;j++) {
        const py=j+top;
        if (py<0 || py>=h) continue;
        const ay=Math.floor(j*40/gh)*32,by=Math.min(39,Math.ceil((j+1)*40/gh)-1)*32;
        for (let i=0;i<gw;i++) {
          const px=left+i;
          if (px<l || px>=r || px<0 || px>=w) continue;
          const ax=Math.floor(i*g.width/gw),bx=Math.min(31,Math.ceil((i+1)*g.width/gw)-1);
          const a=(g.alpha[ay+ax]+g.alpha[by+ax]+g.alpha[ay+bx]+g.alpha[by+bx])/1020;
          if (!a) continue;
          const off=(py*w+px)*4;
          for (let b=0;b<3;b++) bytes[off+b]=Math.round(bytes[off+b]*(1-a)+((color>>(16-8*b))&255)*a);
        }
      }
    }
    return Math.round(start+dx*scale/2);
  }
  pixels.fill(rgba(0xd6e0ec));
  for (let i=-1;i<R;i++) for (let j=-1;j<C;j++) {
    const activeR=visible && i>=0 && i>=sel.r && i<=sel.lastR;
    const activeC=visible && j>=0 && j>=sel.c && j<=sel.lastC;
    const hdr=i<0 || j<0,marked=hdr?(activeR || activeC):(activeR && activeC);
    const staged=!hdr && d.dirty?.[i]?.[j];
    const editing=v.gridEditing && !hdr && i===sel.r && j===sel.c;
    const highlight=editing && v.gridEditing.oldSelected;
    const empty=editing && !v.fields?.gridValue;
    const bg=hdr?(marked?0xdceafb:0xf0f4f8):staged?0xe4f6ee:editing?0xffffff:marked?0xeaf3ff:i%2?0xf9fbfd:0xffffff;
    const fg=empty?0x8292a5:staged?0x066959:marked?0x154c98:hdr?0x4b607a:0x182f48;
    fill(x(j)+stroke,y(i)+stroke,x(j+1)-(j===C-1?stroke:0),y(i+1)-(i===R-1?stroke:0),bg);
    const value=hdr?(i<0?(j<0?'#':d.columns[j]):d.rowLabels?.[i] || String(i+d.row)):
      editing && !empty?v.fields.gridValue:d.data[i][j];
    const drill=!hdr && !!d.links?.[i]?.[j] && !editable(v,j,i);
    const align=hdr?'center':!editing && (matrix(d)||editable(v,j,i) && !literal(d,i,j))?'right':'left';
    const cy=Math.round((y(i)+y(i+1))/2);
    const margin=hdr?Math.round(4*k):pad;
    const end=label(value,x(j)+margin,x(j+1)-margin-(drill?pad:0),cy,align,fg,highlight);
    if (drill) {
      const arm=Math.max(3,Math.round(4*k));
      for (let dy=-arm;dy<=arm;dy++) {
        const right=x(j+1)-pad-Math.abs(dy);
        fill(right-2*stroke,cy+dy,right,cy+dy+1,marked?0x286acb:0x7489a4);
      }
    }
    if (staged && !editing) {
      const side=Math.max(4,Math.round(6*k));
      for (let t=0;t<side;t++) fill(x(j)+stroke,y(i)+stroke+t,x(j)+stroke+side-t,y(i)+stroke+t+1,0x198775);
    }
    if (editing && !highlight) {
      const caret=empty?x(j)+margin-2:Math.min(end+1,x(j+1)-2*stroke);
      fill(caret,cy-pad,caret+stroke,cy+pad,0x087e77);
    }
  }
  if (C>1) for (let j=0;j<C;j++) {
    const edge=x(j+1),mid=Math.round(y(0)/2);
    if (j===hot) fill(edge-2*stroke,0,edge+stroke,h,0x4883cc);
    else fill(edge-stroke,mid-6*stroke,edge+stroke,mid+6*stroke,0x9fb3c7);
  }
  if (hot>=0 && pointer) action.hover=true;
  const L=x(clamp(sel.c,C)),T=y(clamp(sel.r,R)),B=y(clamp(sel.lastR+1,R)),U=x(clamp(sel.lastC+1,C));
  if (visible) {
    const b=Math.max(2,Math.round(k*2)), border=v.gridEditing?0x087e77:0x286acb;
    if (sel.r>=0) fill(L,T,U,T+b,border);
    if (sel.lastR<R) fill(L,B-b,U,B,border);
    if (sel.c>=0) fill(L,T,L+b,B,border);
    if (sel.lastC<C) fill(U-b,T,U,B,border);
  }
  if (tip) {
    const lineH=Math.max(1,Math.min(y(0),Math.ceil(24*scale)));
    const bubble=tooltip(tip,x(tip.j),y(tip.i),y(tip.i+1),{
      w,h,scale,pad,lineH,selection:visible && {left:L,top:T,right:U,bottom:B}
    });
    if (bubble) {
      const {l,t,width,height,lines}=bubble;
      fill(l,t,l+width,t+height,0x8caaca);
      fill(l+stroke,t+stroke,l+width-stroke,t+height-stroke,0xf4f9ff);
      lines.forEach((line,i)=>label(line,l+pad,l+width-pad,Math.round(t+(i+0.5)*lineH),'left',0x182f48));
      action.hover=true;
    }
  }
  return {result:deliver(p,bytes),...action};
}
module.exports={prepare,prepareText,frame,replay,node,selected,bounds,absolute,relative,address,editable,literal,copy};
