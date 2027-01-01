'use strict';
const path = require('node:path');
const grid = require('./grid.cjs');
const split = require('./split.cjs');
const desk = require('./desk.cjs');
const {parseBlock} = require('./drafts.cjs');
const ROWS = 16, COLS = 8, NAMES = 18;
const text = (text,muted=false) => ({type:'text',text,muted});
const title = text => ({type:'heading',text});
const btn = (id,text,icon,primary=false,disabled=false) => ({
  type:'button',id,text,primary,disabled,...(icon ? {icon:'winc:'+icon} : {})
});
const compact = (id,text,icon) => ({...btn(id,text,icon),compact:true,tooltip:text});
const input = (v,id,placeholder,extra={}) => ({type:'input',id,value:v.fields[id] || '',placeholder,...extra});
const sep = {type:'separator'};
const box = (children,props={}) => ({type:'box',gap:6,children:children.filter(Boolean),...props});
const row = (...children) => box(children,{direction:'row'});
const table = (head,body) => ({type:'table',head:[head],body});
const fmt = n => n.toLocaleString('en-US');
const narrow = v => v.page === 'workspace' || (v.width && v.width < 510);

// Winc 0.4 clips each read-only code node at 2,000 characters.
function codeBlocks(value) {
  const blocks = [];
  while (value.length) {
    let end = Math.min(value.length,1990);
    if (end < value.length) {
      const br = value.lastIndexOf('\n',end-1);
      if (br > 0) end = br+1;
      if (/[\uD800-\uDBFF]/.test(value[end-1])) end--;
    }
    blocks.push({type:'code',text:value.slice(0,end),language:'text'});
    value = value.slice(end);
  }
  return blocks;
}

const panel = v => ['results','lab'].includes(v.page);
function sessionControl(s) {
  if (s.question) return compact('interrupt','取消输入','stop');
  if (s.executing && s.engine.mode==='engine') return compact('interrupt','中断，保留工作区','stop');
  return (s.busy || s.engine.state==='ready') && compact('stop','结束 MATLAB 会话','stop');
}
function status(v,s) {
  const nodes = [];
  const separate = !panel(v) && v.page!=='console';
  if (separate && v.page!=='fig') {
    const fileStatus = v.trusted ? (v.book?.edits.length?'未保存':v.vars.length+' 个文件变量') : '尚未读取';
    const live=s.engine.state==='ready';
    nodes.push(row(!narrow(v) && title(v.file ? path.basename(v.file) : '工作区'),
      text(s.busy || (v.file ? fileStatus : live ? s.vars.length+' 个变量' : '未启动'),true),
      !(v.page==='workspace' && s.question) && sessionControl(s)));
  }
  // An unopened file has its own source or conflict card. The session's
  // last error can belong to another tab or an already discarded draft.
  const pendingFile=v.file && !v.trusted;
  if (!pendingFile && s.error && (separate || v.zoom)) nodes.push({type:'text',tone:'error',text:s.error.slice(0,400)});
  if (!pendingFile && s.location) nodes.push(btn('jump',path.basename(s.location.path)+'  ·  第 '+s.location.line+' 行','file-code'));
  if (s.message && !v.file && separate && v.page!=='fig') nodes.push(text(s.message,true));
  if (v.notice && separate) nodes.push(text(v.notice,true));
  if (v.confirm) nodes.push(box([
    {type:'text',tone:'warning',text:v.confirm.message},
    row(btn('confirm','确认',null,true),btn('cancel','取消'))
  ],{style:'card'}));
  return nodes;
}
// A rich paragraph preserves MATLAB's column alignment and avoids the
// nested borders and 2,000-character limit of Winc's code blocks.
function transcript(s) {
  const value=(s.log || '').trimEnd();
  if (!value) return null;
  const error=s.error && value.endsWith(s.error) ? s.error : '';
  const spans=[], output=value.slice(0,value.length-error.length);
  let start=0;
  // Keep every line of a submitted command together. Ordinary output can
  // contain a literal ">> " and must never be styled as a command.
  for (const prompt of s.prompts || []) {
    if (spans.length>=9900 || prompt.start>=output.length) break;
    if (prompt.start>start) spans.push(output.slice(start,prompt.start));
    spans.push({text:output.slice(prompt.start,prompt.end),bold:true,fg:'ansi:blue'});
    start=prompt.end;
  }
  if (start<output.length) spans.push(output.slice(start));
  if (error) spans.push({text:error,fg:'ansi:red'});
  return {type:'text',mono:true,spans};
}
function terminal(v,s) {
  const small = narrow(v), live=s.engine.state==='ready';
  const waiting=s.question;
  const hint=!s.busy && v.commandHint;
  const label = waiting ? '等待输入' : s.busy || hint || (s.error ? '执行出错' : s.message || (live ? '就绪' : '未启动'));
  const tools = row(
    {type:'text',spans:[{text:'命令行',bold:true},...(!small && v.file ? ['   ·   工作区'] : [])]},
    (s.busy || !small) && {...text(label,true),id:s.busy?'running':hint?'commandHint':'sessionState'},
    !waiting && (small ? compact('history','命令历史','history') : btn('history','历史','history')),
    small ? compact('erase','清屏','clean') : btn('erase','清屏','clean'),
    sessionControl(s));
  const command = input(v,'command','',{
    label:waiting ? (waiting.prompt || '?').slice(0,70) : '>>',multiline:true,minLines:1,submit:'enter',
    tooltip:waiting ? (waiting.prompt || 'Enter 确认，Esc 取消') : 'Enter 执行，Shift+Enter 换行，Tab 补全，↑ ↓ 历史',
    keys:waiting ? ['escape'] : /[\r\n]/.test(v.fields.command || '') ? ['escape'] :
      ['up','down','tab','shift+tab','escape']
  });
  // A multiline field in a card uses Winc's seamless native editor.
  // Keep it in the same scroll region, immediately after the last result.
  const area=box([transcript(s),command],
    {id:'log',style:'card',click:true,grow:true,anchor:'end',gap:0});
  return box([tools,area],{id:'consolePane',grow:true,anchor:'end'});
}
// Winc's native table has no click target. One full-width box owns all
// columns of a single record, including the spaces between values.
function records(v,head,rows,ids) {
  const width = v.width || (v.page==='workspace'?300:720);
  // Winc requires 160 px for each flexible column plus the row's padding.
  // Combine adjacent short fields below that breakpoint, without losing
  // any of the five labels or introducing a second click target.
  const groups = width >= 160*head.length+20 ? head.map((_,i)=>[i]) :
    width>=660 || head.length===4 ? [[0],[1,2],...head.slice(3).map((_,i)=>[i+3])] :
    [[0],[1,2],[3,4]];
  const clean = val => String(val ?? '').replace(/[\r\n\t]+/g,' ');
  const line = (data,idx) => {
    const r = data.map(clean);
    const header = idx<0;
    const props = header ? {style:'surface',gap:0} :
      {id:ids[idx],click:true,style:'flush',gap:0,selected:head[0]==='Name' && v.last===r[0]};
    if (width<510) return box([
      {type:'text',spans:[{text:r[0],bold:true},'    '+r[1]+'    '+r[2]]},
      text(r.slice(3).join('   ·   '),!header)
    ],props);
    const cells = groups.map(g=>({
      type:'text',
      spans:g.map((i,n)=>({
        text:n===g.length-1?r[i]:r[i].padEnd(i===1?11:9,'\u2007')+'  ',
        bold:header||i===0
      }))
    }));
    if (v.richList && head[0]==='Name') {
      if (header) {
        const names=['name','size','class','bytes','value'];
        for (let i=0;i<cells.length;i++) {
          const parts=groups[i].map(j=>{
            const arrow=v.order?.key===names[j]?(v.order.direction===1?' ↑':' ↓'):'';
            return {...btn('sort:'+names[j],head[j]+arrow),subtle:true,style:'chip',
              tooltip:j===1?'按元素个数排序':'按 '+head[j]+' 排序'};
          });
          cells[i]=box(parts,{direction:'row',gap:0});
        }
      } else if (!v.file && groups.at(-1).length===1 && r[1]==='1×1' &&
          /^(?:double|single|u?int(?:8|16|32|64)|logical|string|char|categorical|datetime|duration|calendarDuration)(?: |$)/.test(r[2])) {
        cells[cells.length-1]=v.quick===r[0] && v.gridEditing
          ? input(v,'gridValue',r[4],{keys:['escape','tab','shift+tab'],submit:'enter',tooltip:r[0]})
          : box([{...btn('quick:'+idx,r[4].slice(0,24)||'…'),subtle:true,style:'chip',tooltip:r[4]+' · 单击编辑'}],{gap:0});
      }
    }
    return box(cells,{...props,direction:'row'});
  };
  return box([line(head,-1),...rows.map(line)],{gap:2});
}
function toolbar(v,s) {
  const file=v.file || v.savedMat?.file;
  // Winc gives the count a 160 px column and normal buttons a 72 px
  // minimum. Leave room for the save button before the first edit.
  const small=narrow(v) || !!(file && v.width && v.width<640), live=s.engine.state==='ready';
  const label=file ? path.basename(file) : '打开 MAT';
  const chars=Array.from(label), limit=small?10:22;
  const tab=(v.book?.edits.length || (!v.file && v.savedMat?.book?.edits.length) ? '● ' : '')+
    (chars.length>limit ? chars.slice(0,limit-6).join('')+'…'+chars.slice(-5).join('') : label);
  const active=v.file ? 'matActive' : 'baseActive';
  const n=v.file ? v.vars.length : s.vars.length;
  const tools=[
    {...btn(v.file?'base':active,'工作区','database',!v.file),tooltip:!v.file && v.data?'返回变量列表':'工作区'},
    {...btn(v.file?active:file?'resumeMat':'choose',tab,file?'file':'open',!!v.file),tooltip:v.file && v.data?label+' · 返回变量列表':file || label},
    !small && text(v.file && !v.trusted ? '未读取' : n+' 个变量',true),
    v.file && v.trusted && !!v.book?.edits.length && {...compact('gridSave','保存 MAT · Ctrl+S','save'),disabled:!!s.busy},
    file && compact('choose','切换 MAT','open'),
    (!v.file || v.trusted) && {...compact('refresh',live?'刷新':'启动 MATLAB','refresh'),disabled:!!s.busy},
    v.file && v.trusted && !v.data && !v.book?.edits.length && {...compact('load','全部载入工作区','download'),disabled:!n || !!s.busy},
    {...btn('zoomMat',v.zoom?'还原':'放大'),subtle:!!small,tooltip:v.zoom?'恢复上下布局':'放大表格'},
    {...btn('more','更多'),subtle:!!small,tooltip:'更多操作'}
  ];
  return row(...tools);
}
function draftSummary(x,edit) {
  // Partial edits invalidate the on-disk preview of a vector or container.
  if (x.size!=='1×1' || edit.path) return '['+x.size+' '+x.class+']';
  const value=parseBlock(edit.text,edit.literal)[0][0].replace(/[\x00-\x1f]/g,' ');
  return value.length>120 ? Array.from(value).slice(0,119).join('')+'…' : value;
}
function list(v,s) {
  const vars = v.file ? v.vars : s.vars;
  const small = narrow(v);
  const needle = (v.fields.filter || '').trim().toLowerCase();
  const pending = new Map();
  if (v.file && v.book) for (const edit of v.book.edits) pending.set(edit.name,edit);
  const matches = vars.filter(x => (x.name+' '+x.class).toLowerCase().includes(needle));
  const all = desk.sortVars(pending.size ? matches.map(x=>{
    const edit=pending.get(x.name);
    return edit ? {...x,value:draftSummary(x,edit)} : x;
  }) : matches,v.order);
  const start = Math.min(v.offset, Math.max(0,Math.ceil(all.length/NAMES)-1)*NAMES);
  const items = all.slice(start,start+NAMES);
  v.names = items.map(x=>x.name);
  const controlId = x => x.name.length<=124 ? 'var:'+x.name : 'varid:'+v.names.indexOf(x.name);
  const nodes = [];
  if (!panel(v)) {
    nodes.push(row(!!v.book?.edits.length && compact('gridSave','保存 MAT · Ctrl+S','save'),compact('refresh',s.engine.state==='ready'?'刷新':'启动 MATLAB','refresh'),
      v.file ? !v.book?.edits.length && btn('load','全部载入','download',true) : btn('choose','打开 MAT','open'),
      btn('more','更多')));
  }
  if (!vars.length) {
    const empty=v.file ? (s.error?'未能读取变量':'文件内没有变量') : '暂无变量';
    nodes.push(text(s.busy?'正在更新变量…':empty,true));
    if (v.page==='workspace' && !v.file && !s.question) nodes.push(input(v,'command','输入 MATLAB 命令'));
    return nodes;
  }
  nodes.push(input(v,'filter','筛选变量',{tooltip:'按名称或类型筛选，Enter 打开首项'}));
  if (!items.length) nodes.push(text('没有匹配的变量。',true));
  else nodes.push(records(v,['Name','Size','Class','Bytes','Value'],items.map(x=>[
    x.name,x.size,x.class+(x.attributes?' · '+x.attributes:''),fmt(x.bytes),pending.has(x.name)?'● '+x.value:x.value
  ]),items.map(controlId)));
  if (all.length > NAMES) nodes.push(row(
    btn('prevVars','上一页',null,false,start===0),text((start+1)+'–'+(start+items.length)+' / '+all.length),
    btn('nextVars','下一页',null,false,start+NAMES>=all.length)
  ));
  return nodes;
}
// Winc sizes native table columns by their contents. Set a minimum measure
// on short headers only. Data cells and the TSV copy remain unmodified.
function tableHead(v,columns) {
  const room = (v.width || (v.page==='workspace'?300:720))-72;
  const limit = v.zoom==='mat' ? 48 : 20;
  const chars = Math.max(0,Math.min(limit,Math.floor((room/columns.length-18)/8)));
  return ['#',...columns.map(label=>String(label).padEnd(chars,'\u2007'))];
}
function breadcrumbs(v,meta) {
  const d=v.data, parts=[d.name,...(v.trail || [])];
  const width=v.width || (v.page==='workspace'?300:720);
  const space=width-32-(panel(v)?0:156)-(d.gridReady?0:78);
  const available=d.gridReady && space>=326 ? space/2 : space;
  // Use Winc's UI font, the same size as the columns. Short names need a
  // wider target. A separate text node per separator would use a full column.
  const spans=[{text:'变量',link:'crumb:list'}];
  const labels=parts.map(part=>part.replace(/^\./,''));
  const last=labels.length-1;
  // Compact links need a little extra space for their click targets.
  const budget=meta ? Math.max(available>=350?32:24,Math.floor(available/7.1)-meta.length-6)
    : Math.max(25,Math.floor(available/8)-3);
  const limit=Math.max(6,Math.floor((budget-10)/2));
  const shorten=s=>Array.from(s).length>limit ? Array.from(s).slice(0,limit-1).join('')+'…' : s;
  const steps=labels.map((s,i)=>({text:s,link:'crumb:'+i,bold:i===last}));
  const length=steps.reduce((n,x)=>n+3+x.text.length,0);
  if (length>budget || steps.length>32) {
    // Keep both ends in view. The picker uses the original segments and
    // absolute depths even if several names have the same visible prefix.
    const root=steps[0], leaf=steps[last];
    root.text=shorten(root.text);
    leaf.text=shorten(leaf.text);
    const tail=last?[leaf]:[];
    let remaining=budget-root.text.length-leaf.text.length-10;
    for (let i=last-1;i>0 && tail.length<30;i--) {
      remaining-=steps[i].text.length+3;
      if (remaining<0) break;
      tail.unshift(steps[i]);
    }
    const more={text:'…',link:'crumb:more'};
    if (last) steps.splice(0,steps.length,root,more,...tail);
    else steps.unshift(more);
  }
  for (const step of steps) {
    if (step.text.length===1) step.text='\u2002'+step.text+'\u2002';
    spans.push({text:meta?'  ›  ':' › ',dim:true},step);
  }
  if (meta) spans.push({text:'    '+meta,dim:true});
  return {type:'text',id:'breadcrumbs',spans};
}
function selectionInfo(v,prefix) {
  const d=v.data, {r,c,lastR,lastC}=grid.bounds(v);
  const raw=String((d.raw || d.data)[r]?.[c] ?? '');
  const tip=!v.gridEditing && r===lastR && c===lastC && raw ? ' = '+(raw.length>36?raw.slice(0,35)+'…':raw) : '';
  const address=grid.address(v);
  const coord=d.path || d.name.length>19 ? address.slice(d.name.length+(d.path || '').length) : address;
  return {...text(prefix+coord+tip,true),id:'selection'};
}
function sheet(v) {
  // The native field handles text composition, Backspace, paste and Tab.
  // Its visible representation is drawn at the selected cell, with the
  // same layout before and after double-click. No separate formula bar.
  const edit=v.gridEditing && input(v,'gridValue','',{label:grid.address(v),multiline:true,
    minLines:1,keys:['escape','tab','shift+tab'],submit:'enter'});
  return box([grid.node(v),edit && box([edit],{maxHeight:1,gap:0,style:'flush'})],{gap:0});
}
function details(v) {
  const d = v.data;
  const links = [...new Set(d.links.flat().filter(Boolean))];
  const record = d.class==='struct' && d.columns.join()==='Field,Value,Size,Class' && links.length===d.data.length;
  const meta=d.size+' '+d.class+(d.slices>1?'  ·  '+d.slice+'/'+d.slices:'');
  // The two text columns have equal width. Keep the dimensions together
  // beside the cell address when the nested path needs its whole column.
  const beside=d.gridReady && d.path && panel(v) && v.width && v.width<610;
  const nodes = [
    row(breadcrumbs(v,beside?'':meta),
      d.gridReady && selectionInfo(v,beside?meta+'    ':''),
      !panel(v) && !!v.book?.edits.length && compact('gridSave','保存 MAT · Ctrl+S','save'),
      !panel(v) && compact('refresh','刷新','refresh'),
      !d.gridReady && {...btn('tsv',v.tsv?'收起':'TSV'),tooltip:'切换本页文本'},
      !panel(v) && btn('more','更多'))
  ];
  if (d.data.length && d.columns.length) {
    if (record) nodes.push(records(v,['Field','Size','Class','Value'],
      d.data.map(([field,value,size,cls])=>[field,size,cls,value]),links.map((_,i)=>'link:'+i)));
    else if (d.gridReady) nodes.push(sheet(v));
    else nodes.push(table(tableHead(v,d.columns), d.data.map((r,i) => [{text:d.rowLabels?.[i] || String(d.row+i),header:true},...r])));
    if (v.tsv) nodes.push(...codeBlocks((d.raw||d.data).map(r=>r.join('\t')).join('\n')));
  } else nodes.push(text('空数组',true));
  const moreRows=d.row+d.data.length<=d.totalRows;
  const moreCols=d.col+d.columns.length<=d.totalCols;
  if (moreRows || moreCols || d.slices>1 || d.row>1 || d.col>1) {
    if (!d.gridReady && (moreRows || d.row>1)) nodes.push(row(
      btn('up','上一页',null,false,d.row===1),text('行 '+d.row+' / '+d.totalRows),
      btn('down','下一页',null,false,!moreRows)));
    if (!d.gridReady && (moreCols || d.col>1)) nodes.push(row(
      btn('left','前列',null,false,d.col===1),text('列 '+d.col+' / '+d.totalCols),
      btn('right','后列',null,false,!moreCols)));
    if (d.slices>1) nodes.push(row(btn('minus','上一片',null,false,d.slice<=1),
      !d.gridReady ? text(d.slice+' / '+d.slices) : {...btn('sliceAt',d.sliceIndices?.length>1?'(:,:,'+d.sliceIndices.join(',')+')':d.slice+' / '+d.slices),subtle:true,tooltip:'跳转到下标'},
      btn('plus','下一片',null,false,d.slice>=d.slices)));
    if (!d.gridReady) nodes.push(input(v,'position','跳转到行、列、切片'));
  }
  if (!record && !d.gridReady && links.length) {
    const isTable = ['table','timetable'].includes(d.class);
    nodes.push(row(...links.map((token,i) => {
      const column = isTable && !token.endsWith('}') && d.columns[d.links[0].indexOf(token)];
      return {...btn('link:'+i,column?'查看 '+column+' 列':token),tooltip:token,style:'chip'};
    })));
  }
  if (v.file) {
    if (!d.gridReady && !v.book?.edits.length) nodes.push(btn('loadOne','载入工作区','download'));
  } else if (!d.path) {
    if (!d.gridReady && d.editable && d.data.length && d.columns.length) {
      nodes.push(row(input(v,'cell','行,列 = 新值   如 1,2 = 42'),
        btn('edit','写入当前切片','check',true)));
    }
    const plottable = /^(u?int(8|16|32|64)|double|single|logical)$/.test(d.class) && d.slices===1;
    if (plottable && !d.gridReady) nodes.push({...btn('plot','绘图','launch'),tooltip:'在 MATLAB 图窗中绘制 '+d.name});
  }
  return nodes;
}
function dataView(v,s,nodes) {
  if (panel(v)) nodes.push(toolbar(v,s));
  if (v.page==='mat' && !v.file) {
    if (!v.savedMat) return [...nodes,text('仅支持本地 MAT 文件。')];
    nodes.push(row(text('工作区副本',true),btn('resumeMat','返回原 MAT')));
  }
  if (v.file) {
    if (!panel(v) && v.page!=='mat') nodes.push(btn('base','返回工作区'));
    if (!v.trusted && v.book?.edits.length) return [...nodes,box([
      text(v.file,true),text('文件已在外部更改，旧草稿未写入。放弃后可重新打开文件。'),
      !v.confirm && btn('gridDiscard','放弃旧草稿',null,false,!!s.busy)
    ],{style:'card'})];
    if (!v.trusted) return [...nodes,box([
      text(v.file,true),text('读取 MAT 可能执行代码，请确认文件来源。'),
      btn('trust','信任并查看变量','database',true,!!s.busy)
    ],{style:'card'})];
  }
  v.richList=!!s.canvas && v.page!=='workspace';
  const deck=desk.tabs(v);
  const body=v.data && !v.quick ? details(v) : list(v,s);
  if (v.richList && deck.length && !v.quick) {
    const selected=v.data ? deck.findIndex(t=>t.name===v.data.name)+1 : 0;
    const titles=['变量',...deck.map(t=>(v.book?.edits.some(e=>e.name===t.name)?'● ':'')+
      (t.name.length>19?t.name.slice(0,16)+'…':t.name))];
    nodes.push({type:'tabs',id:'variables',titles,selected,closable:true,
      children:titles.map((_,i)=>box(i===selected?body:[text('')]))});
  } else nodes.push(...body);
  if (v.gridEditing && v.data?.gridReady) {
    // Winc leaves a field focused on unused page space. A clickable parent
    // would also consume mouse presses intended for the grid. Target just
    // the remaining blank area, with no border or hover decoration.
    const h=panel(v) && !v.zoom ? split.metrics(v,s).mat : v.height || 720;
    const rows=Number(v.data.slices>1)+Number(deck.length>0);
    const space=Math.floor(h-(v.quick?v.names.length*30+72:grid.node(v).height)-(panel(v)?74:88)-rows*34);
    if (space>4) nodes.push(box([{
      type:'canvas',id:'matBlank',height:Math.min(4096,Math.max(96,space)),version:1,
      formats:['rgbaBase64'],label:'离开单元格'
    }],{maxHeight:Math.min(4096,space),gap:0}));
  }
  if (v.page==='workspace' && s.log) nodes.push(sep,text('最近输出',true),{type:'code',text:s.log.slice(-700)});
  return nodes;
}
function render(v,s) {
  const nodes=status(v,s);
  if (v.page==='fig') {
    if (!v.figPath) return [...nodes,text('仅支持本地 FIG 文件。')];
    return [...nodes,title(path.basename(v.figPath)),text(v.figPath,true),box([
      text('打开 FIG 可能执行代码，请确认文件来源。'),
      btn('figTrust','信任并在 MATLAB 中打开','launch',true,!!s.busy)
    ],{style:'card'})];
  }
  if (v.page==='workspace' && s.question) return [...nodes,...terminal(v,s).children];
  if (v.page==='console') return [...nodes,...terminal(v,s).children];
  if (!panel(v)) return dataView(v,s,nodes);
  const mat=box(dataView(v,s,[]),{id:'matPane',grow:true,drop:true});
  if (v.zoom) return [...nodes,mat];
  const consolePane=terminal(v,s);
  return [...nodes,...(s.canvas ? split.panes(v,s,mat,consolePane) : [mat,sep,consolePane])];
}
module.exports = {render, ROWS, COLS, NAMES};
