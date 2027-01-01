'use strict';

// All measurements are in Winc's logical pixels, including pointer events.
const GRIP = 22, GAP = 12, BUTTON = 28;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
const transparent = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="none"/></svg>';

// Only transient confirmations and location links sit above the split.
// Output, error text and the command draft stay inside the console.
function lines(str, width) {
  let n = 0;
  for (const line of str.split('\n')) {
    const cells = line.replace(/[^\x00-\x7f]/g,'xx').length;
    n += Math.max(1,Math.ceil(cells * 8 / Math.max(16,width)));
  }
  return n;
}
function geometry(v,s) {
  let used = GRIP + 2*GAP;
  if (s.location) used += BUTTON + GAP;
  if (v.confirm) used += 16 + 6 + BUTTON + GAP + 22*lines(v.confirm.message || '',(v.width || 720)-20);
  const room = Math.max(2,Math.floor((v.height || 800) - used));
  const min = clamp(Math.floor(room/3),1,154);
  const consoleMin = Math.min(room-min,clamp(Math.floor(room/2),90,154));
  // Winc accepts an embedded canvas of at least 96 px. On short pages
  // extend its hidden portion to keep the same origin throughout a drag.
  const inset = Math.max(0,96-GRIP-min);
  return {room,min,max:Math.min(room-consoleMin,4096-GRIP),inset};
}
function metrics(v,s) {
  const {room,min,max} = geometry(v,s);
  const mat = clamp(Math.round(room * (v.splitRatio ?? 0.5)),min,max);
  return {mat,console:room-mat};
}

// The grip is painted on the stationary clipping box. Even a wheel event
// scrolling its transparent canvas can never scroll the handle out of sight.
function handle(v) {
  const w = clamp(Math.round(v.width || 720),64,1200), mid = Math.floor(w/2);
  const color = v.splitDrag ? '#3989de' : '#7893ad';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${GRIP}">
    <path d="M0 11.5H${mid-28}M${mid+28} 11.5H${w}" stroke="${color}" stroke-opacity=".46"/>
    <rect x="${mid-20}" y="9" width="40" height="5" rx="2.5" fill="${color}"/>
  </svg>`;
  return {type:'svg',width:w,height:GRIP,source};
}

function dock(v,pane,height) {
  // The last >> belongs to the scrollable transcript. Let Winc place the
  // prompt immediately after the output and follow it as the draft grows.
  const gap = pane.gap ?? 6;
  // Reserve 16 px of vertical padding and one 24 px input line. If a
  // narrow toolbar wraps or a confirmation uses most of the available
  // height, keep the whole transcript reachable via the page scrollbar.
  // Winc's flexible columns require 160 px. Compact buttons take 28 px,
  // regular icon buttons with two Chinese characters take about 80 px.
  const tools = pane.children[0];
  const rowWidth = (tools.children || []).reduce((w,node,i) => {
    const button = node.compact ? BUTTON : 80;
    return w + (i ? tools.gap ?? 8 : 0) + (node.type==='button' ? button : 160);
  },0);
  const wraps = rowWidth > (v.width || 720);
  const fits = height >= BUTTON + (wraps ? BUTTON+gap : 0) + gap + 16 + 24;
  const children = pane.children.map(child => {
    if (child.id!=='log') return child;
    const log = {...child,gap:0,grow:fits,anchor:'end'};
    if (fits) delete log.maxHeight;
    else log.maxHeight = 64;
    return log;
  });
  return {...pane,id:'consolePane',grow:fits,anchor:'end',gap,children};
}

function panes(v,s,matPane,consolePane) {
  const {mat,console:height} = metrics(v,s);
  const {inset} = geometry(v,s);
  // A horizontal row takes its tallest child's height. A one-pixel-wide
  // spacer fixes that height without adding blank rows to the scroll area.
  const top = {...matPane,grow:false,maxHeight:mat,direction:'row',gap:0,children:[
    {...matPane,id:'matScroll',drop:false,grow:false,maxHeight:mat},
    {type:'svg',width:1,height:mat,source:transparent}
  ]};
  // The end anchor clips off 'mat + inset' pixels. As the grip moves, the
  // canvas origin stays fixed, so even queued move events use the same origin.
  const grip = {type:'box',id:v.splitAlt?'splitClipAlt':'splitClip',gap:0,
    anchor:'end',maxHeight:GRIP,backdrop:handle(v),children:[
      {type:'canvas',id:'splitGrip',version:1,formats:['rgbaBase64'],height:mat+GRIP+inset,
        label:'上下拖动调整工作区与命令行高度，方向键微调，双击恢复等分'}
    ]};
  return [top,grip,dock(v,consolePane,height)];
}

function frame(v,s,p) {
  const {room,min,max,inset} = geometry(v,s);
  const start = metrics(v,s).mat;
  let mat = start;
  const wasDragging = !!v.splitDrag, oldClip = v.splitAlt;
  const resize = n => {
    const next = clamp(Math.round(n),min,max);
    if (next===mat) return;
    mat = next;
    v.splitRatio = mat/room;
  };
  const reset = () => {
    delete v.splitRatio;
    delete v.splitDrag;
    mat = metrics(v,s).mat;
  };
  if (p.initial || v.zoom) delete v.splitDrag;
  for (const e of v.zoom ? [] : (p.events || [])) {
    if (e.type==='down' && e.button==='left' && Number.isFinite(e.y)) {
      if (e.clicks===2) { reset(); continue; }
      // Before focus, the wheel may have scrolled the clipping box away
      // from its end. Keep the origin fixed until release in that case.
      v.splitDrag = {y:e.y,mat,scrolled:e.y<mat+inset-1};
    } else if (e.type==='move' || (e.type==='up' && e.button==='left')) {
      const d = v.splitDrag;
      if (!d) continue;
      if ((!d.scrolled || e.type==='up') && Number.isFinite(e.y)) resize(d.mat+e.y-d.y);
      if (e.type==='up') {
        if (d.scrolled) v.splitAlt = !v.splitAlt;
        delete v.splitDrag;
      }
    } else if (e.type==='cancel') {
      delete v.splitDrag;
    } else if (e.type==='key') {
      const step = e.modifiers?.includes('shift') ? 24 : 4;
      switch (e.key) {
        case 'ArrowUp': case 'ArrowLeft': resize(mat-step); break;
        case 'ArrowDown': case 'ArrowRight': resize(mat+step); break;
        case 'Home': resize(min); break;
        case 'End': resize(max); break;
        case 'Space': case 'Enter': reset(); break;
      }
    }
  }
  // Winc scales an RGBA frame to the canvas. One transparent pixel lets its
  // backdrop do all the drawing without resending a full-size bitmap.
  return {result:{width:1,height:1,data:'AAAAAA=='},
    changed:mat!==start || wasDragging!==!!v.splitDrag || oldClip!==v.splitAlt};
}
module.exports = {metrics,panes,frame};
