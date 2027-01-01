'use strict';
const fs = require('node:fs');

// Common call forms, not a parser for every MATLAB overload. In particular
// completing an identifier never inserts parentheses or runs user code.
const forms = [
  'linspace(a, b, n)', 'logspace(a, b, n)', 'zeros(m, n)', 'ones(m, n)', 'eye(m, n)',
  'rand(m, n)', 'randn(m, n)', 'randi(imax, m, n)', 'randperm(n, k)', 'rng(seed)',
  'magic(n)', 'meshgrid(x, y)', 'ndgrid(x, y, ...)', 'sparse(A)', 'full(S)',
  'size(A, dim)', 'numel(A)', 'length(A)', 'ndims(A)', 'height(T)', 'width(T)',
  'reshape(A, m, n, ...)', 'squeeze(A)', 'repmat(A, m, n)', 'permute(A, order)',
  'cat(dim, A, B, ...)', 'horzcat(A, B, ...)', 'vertcat(A, B, ...)', 'transpose(A)',
  'diag(v, k)', 'tril(A, k)', 'triu(A, k)', 'flip(A, dim)', 'flipud(A)', 'fliplr(A)',
  'find(X, k)', 'sort(A, dim)', 'sortrows(A, column)', 'unique(A)', 'ismember(A, B)',
  'mean(A, dim)', 'median(A, dim)', 'mode(A, dim)', 'sum(A, dim)', 'prod(A, dim)',
  'min(A, [], dim)', 'max(A, [], dim)', 'std(A, w, dim)', 'var(A, w, dim)',
  'cumsum(A, dim)', 'cumprod(A, dim)', 'diff(A, n, dim)', 'movmean(A, k)',
  'all(A, dim)', 'any(A, dim)', 'nnz(A)', 'isnan(A)', 'isinf(A)', 'isfinite(A)',
  'abs(X)', 'angle(Z)', 'real(Z)', 'imag(Z)', 'complex(a, b)', 'conj(Z)',
  'sin(X)', 'cos(X)', 'tan(X)', 'asin(X)', 'acos(X)', 'atan(X)', 'atan2(Y, X)',
  'sind(X)', 'cosd(X)', 'exp(X)', 'log(X)', 'log2(X)', 'log10(X)', 'sqrt(X)',
  'round(X, n)', 'ceil(X)', 'floor(X)', 'fix(X)', 'mod(a, m)', 'rem(a, b)',
  'norm(A, p)', 'dot(A, B)', 'cross(A, B)', 'det(A)', 'rank(A)', 'inv(A)',
  'pinv(A)', 'eig(A)', 'svd(A)', 'fft(X, n, dim)', 'ifft(X, n, dim)',
  'interp1(x, v, xq, method)', 'polyfit(x, y, n)', 'polyval(p, x)', 'trapz(X, Y)',
  'integral(fun, a, b)', 'ode45(odefun, tspan, y0)', 'fzero(fun, x0)',
  'plot(X, Y, LineSpec)', 'plot3(X, Y, Z)', 'scatter(x, y, sz, c)', 'bar(x, y)',
  'histogram(X, nbins)', 'surf(X, Y, Z)', 'contour(X, Y, Z)', 'imagesc(C)',
  'figure(n)', 'subplot(m, n, p)', 'tiledlayout(m, n)', 'nexttile(tile)',
  'title(txt)', 'xlabel(txt)', 'ylabel(txt)', 'zlabel(txt)', 'legend(labels)',
  'xlim(limits)', 'ylim(limits)', 'axis(limits)', 'colormap(map)', 'colorbar()',
  'savefig(filename)', 'openfig(filename)', 'exportgraphics(obj, filename)',
  "input(prompt, 's')", 'disp(X)', 'display(X)', 'fprintf(formatSpec, A, ...)', 'sprintf(formatSpec, A, ...)',
  'error(msg, ...)', 'warning(msg, ...)', 'assert(condition, msg)',
  'class(A)', 'isa(A, type)', 'isempty(A)', 'isequal(A, B)', 'isequaln(A, B)',
  'isnumeric(A)', 'islogical(A)', 'ischar(A)', 'isstring(A)', 'iscell(A)', 'isstruct(A)',
  'istable(T)', 'isfield(S, field)', 'fieldnames(S)', 'struct(field, value, ...)',
  'table(var1, var2, ...)', 'timetable(rowTimes, var1, ...)', 'cell(m, n)',
  'array2table(A)', 'table2array(T)', 'cell2mat(C)', 'num2cell(A)', 'cellfun(fun, C)',
  'arrayfun(fun, A)', 'double(X)', 'single(X)', 'logical(X)', 'char(X)', 'string(X)',
  'categorical(A)', 'datetime(X)', 'duration(h, m, s)', 'seconds(X)', 'str2double(str)',
  'num2str(A, precision)', 'strcmp(s1, s2)', 'contains(str, pattern)', 'split(str, delimiter)',
  'join(str, delimiter)', 'strrep(str, old, new)', 'regexp(str, expression)',
  'load(filename, variables, ...)', 'save(filename, variables, ...)', 'matfile(filename)',
  'readtable(filename, ...)', 'writetable(T, filename, ...)', 'readmatrix(filename, ...)',
  'writematrix(A, filename, ...)', 'readcell(filename, ...)', 'writecell(C, filename, ...)',
  'fopen(filename, permission)', 'fclose(fileID)', 'fread(fileID, sizeA, precision)',
  'fwrite(fileID, A, precision)', 'fileread(filename)', 'fullfile(folder, filename)',
  'fileparts(filename)', 'isfile(filename)', 'isfolder(folder)', 'dir(folder)', 'cd(folder)',
  'addpath(folder)', 'exist(name, kind)', 'run(scriptname)', 'help(name)', 'which(name)',
  'pause(n)', 'tic()', 'toc()', 'whos()', 'who()', 'pwd()'
];
const signatures = new Map(forms.map(form=>[form.slice(0,form.indexOf('(')),form]));
const commands = ('clc clear clearvars close hold grid drawnow format doc edit path restoredefaultpath '+
  'int8 int16 int32 int64 uint8 uint16 uint32 uint64 pi eps NaN Inf true false nargin nargout').split(' ');
const keywords = ('arguments break case catch classdef continue else elseif end for function global if '+
  'otherwise parfor persistent return spmd switch try while properties methods events enumeration').split(' ');
const identifier = /^\p{L}[\p{L}\p{N}_]*$/u;
const pairs={')':'(',']':'[','}':'{'};

// Track the context at the end of the command. Treat a quote immediately
// following an operand as transpose (A', A.'), but a separated one as text.
function context(code) {
  const lines=code.split(/\r\n?|\n/), stack=[];
  const token=/[\p{L}\p{N}_]+/uy;
  let block=0,prefix='';
  for (const [index,line] of lines.entries()) {
    const last=index===lines.length-1;
    if (/^\s*%\{\s*$/.test(line)) {block++;continue;}
    if (block) {
      if (/^\s*%\}\s*$/.test(line)) block--;
      if (last) return null;
      continue;
    }
    if (/^\s*!/.test(line)) {
      if (last) return null;
      continue;
    }
    let prev='',name='';
    for (let i=0;i<line.length;) {
      const c=line[i];
      if (/\s/.test(c)) { i++;continue; }
      if (c==='%' || line.startsWith('...',i)) {
        if (last) return null;
        break;
      }
      const transpose=c==="'" && i>0 && !/\s/.test(line[i-1]) &&
        (prev==='word' || /[)\]}'".]/.test(prev));
      if (c==='"' || c==="'" && !transpose) {
        for (;;) {
          const end=line.indexOf(c,i+1);
          if (end<0) {
            if (last) return null;
            i=line.length;
            break;
          }
          i=end+1;
          if (line[i]!==c) break; // doubled quote inside a literal
        }
        prev=c;name='';
        continue;
      }
      token.lastIndex=i;
      const word=token.exec(line)?.[0];
      if (word) {
        i=token.lastIndex;
        name=prev!=='.' && identifier.test(word) ? word : '';
        if (last && i===line.length) prefix=name;
        prev='word';
        continue;
      }
      if ('([{'.includes(c)) stack.push({open:c,name:c==='('?name:'',arg:1});
      else if (Object.hasOwn(pairs,c)) {
        if (stack.pop()?.open!==pairs[c]) stack.length=0;
      } else if (c===',' && stack.length) stack.at(-1).arg++;
      prev=c;name='';i++;
    }
  }
  if (block) return null;
  return {prefix,call:stack.findLast(frame=>frame.name)};
}

function signature(code) {
  if (typeof code!=='string' || !code.includes('(')) return '';
  const call=context(code)?.call;
  const form=signatures.get(call?.name);
  return form ? form+'  ·  第 '+call.arg+' 个参数' : '';
}

function candidates(prefix,vars,cwd) {
  const items=new Map();
  const add=(name,source)=>{
    if (typeof name==='string' && name.startsWith(prefix) && identifier.test(name) && !items.has(name))
      items.set(name,{name,source});
  };
  if (Array.isArray(vars)) for (const item of vars) add(item?.name,'工作区');
  // Do not inspect script bodies, traverse subdirectories, or query UNC paths.
  if (typeof cwd==='string' && cwd && !/^[\\/]{2}/.test(cwd)) {
    try {
      const names=fs.readdirSync(cwd,{withFileTypes:true})
        .filter(e=>e.isFile() && e.name.startsWith(prefix) && /\.m$/i.test(e.name))
        .map(e=>e.name.slice(0,-2)).sort();
      for (const name of names) add(name,'当前目录 .m');
    } catch { /* A missing or inaccessible directory does not disable Tab. */ }
  }
  for (const name of signatures.keys()) add(name,'MATLAB');
  for (const name of commands) add(name,'MATLAB');
  for (const name of keywords) add(name,'关键字');
  return [...items.values()];
}

// Keep one immutable candidate snapshot for each Tab cycle. Any unrelated
// keystroke starts a fresh prefix; a repeated Tab does not rescan the folder.
function complete({code='',vars,cwd}={},cursor=null,reverse=false) {
  const previous=cursor?.cursor || cursor;
  let {base,items,index}=previous || {};
  if (previous?.cwd!==cwd || !items?.[index] || code!==base+items[index].name) {
    const prefix=context(code)?.prefix;
    if (!prefix) return {code,cursor:null,hint:''};
    items=candidates(prefix,vars,cwd);
    if (!items.length) return {code,cursor:null,hint:''};
    base=code.slice(0,-prefix.length);
    index=reverse?0:-1;
  }
  index=(index+(reverse?-1:1)+items.length)%items.length;
  const {name,source}=items[index];
  const hint=(index+1)+'/'+items.length+'  ·  '+source+'  ·  '+name;
  return {code:base+name,cursor:{base,items,index,cwd},hint};
}

module.exports={complete,signature};
