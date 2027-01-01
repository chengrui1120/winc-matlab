function out = wm_data(req)
%WM_DATA Workspace and trusted MAT-file operations for the Winc worker.
% All indices are 1-based. A page's links are relative navigation tokens.
% Use cell vectors for JSON arrays, including singleton and empty lists.
op = textArg(req,'op');
name = textArg(req,'name','');
if ~isempty(name), checkName(name); end
file = textArg(req,'file','');
if ~isempty(file) && ~strcmp(op,'csv')
    % Even whos('-file',...) and matfile indexing can call loadobj. Keep
    % warnings from the whole file request out of the caller's lastwarn.
    [previous,previousID] = lastwarn;
    restore = onCleanup(@()lastwarn(previous,previousID)); %#ok<NASGU>
end
target = '';
if ismember(op,{'filePaste','fileBatch'})
    [target,sourceGuard] = checkedCopy(file,textArg(req,'target','')); %#ok<NASGU>
elseif strcmp(op,'fileValidate')
    if ~isempty(textArg(req,'target',''))
        error('Winc:Target','只读校验不能指定写入目标。')
    end
    file = checkedMatPath(file);
    if ~startsWith(matHeader(file),{'MATLAB 5.0 MAT-file','MATLAB 7.3 MAT-file'})
        error('Winc:File','该 MAT 文件格式不支持编辑。')
    end
elseif ~isempty(file)
    ext = '.mat';
    if strcmp(op,'csv'), ext = '.csv'; end
    file = localPath(file,ext,ismember(op,{'save','csv'}));
end
if ismember(op,{'save','load','duplicate','csv'}) && isempty(file)
    error('Winc:File','请选择文件。')
end
if ~ismember(op,{'list','save','load','clearAll','fileBatch','clearHistory'}) && isempty(name)
    error('Winc:Name','请选择变量。')
end
if ~ismember(op,{'list','page','range','load','duplicate','save','csv','filePaste','fileValidate','fileBatch'}) && ~isempty(file)
    error('Winc:ReadOnly','请使用文件编辑操作或先将变量加载到工作区。')
end
fill = strcmp(op,'matrix') && strcmp(textArg(req,'action',''),'fill');
if ~ismember(op,{'page','range','edit','paste','filePaste','fileValidate'}) && ~fill && ~isempty(textArg(req,'path',''))
    error('Winc:ReadOnly','此操作仅适用于顶层变量。')
end
switch op
    case 'list'
        out.variables = listVariables(file);
        return
    case {'page','range'}
        out = readPage(req,name,file);
        if strcmp(op,'range'), out = rangeResult(out,req); end
        return
    case {'edit','paste','matrix'}
        track = strcmp(op,'matrix') || (isfield(req,'history') && isequal(req.history,true));
        if strcmp(op,'matrix') && ~fill
            [change,nr,nc] = reshapeMatrix(req,name);
        else
            [nr,nc,change] = editBlock(req,name,strcmp(op,'paste'),track);
        end
        out = struct('name',name,'message',['已更新 ' name],'writtenRows',nr,'writtenCols',nc);
        if track
            out.size = sizeText(change.newSize);
            out.token = editHistory('add',name,change);
        end
        return
    case {'undo','redo','clearHistory'}
        out = editHistory(op,name,textArg(req,'token',''));
        return
    case {'fileValidate','filePaste','fileBatch'}
        edits = {req};
        if strcmp(op,'fileBatch')
            edits = editList(req);
        end
        [nr,nc] = fileBlocks(file,target,edits);
        out = struct('writtenRows',nr,'writtenCols',nc);
        if strcmp(op,'fileBatch')
            out.count = numel(edits);
            out.message = sprintf('已更新 %d 个区域。',out.count);
        elseif strcmp(op,'filePaste')
            out.message = ['已更新 ' name];
        end
        return
    case 'duplicate'
        info = lookup(whos('-file',file),name);
        item = checkedLoad(file,info);
        base = workspace();
        next = matlab.lang.makeUniqueStrings(name,{base.name},namelengthmax);
        checkName(next);
        assignin('base',next,item.(name));
        out = struct('name',next,'message',['已复制到工作区 ' next]);
        return
    case 'load'
        info = whos('-file',file);
        if ~isempty(name), info = lookup(info,name); end
        for k = 1:numel(info), checkName(info(k).name); end
        base = workspace();
        clashes = intersect({info.name},{base.name});
        if ~isempty(clashes)
            error('Winc:Exists','未加载。工作区有同名变量 %s。',strjoin(clashes,', '))
        end
        if isempty(info), error('Winc:Empty','MAT 文件中没有变量。'); end
        items = checkedLoad(file,info);
        for k = 1:numel(info)
            key = info(k).name;
            assignin('base',key,items.(key));
        end
        msg = sprintf('已加载 %d 个变量。',numel(info));
    case 'save'
        info = workspace();
        if ~isempty(name), info = lookup(info,name); end
        if isempty(info), error('Winc:Empty','工作区没有变量。'); end
        items = struct();
        for k = 1:numel(info)
            key = info(k).name;
            items.(key) = evalin('base',key);
        end
        % Publish a new file only after all objects serialized cleanly. The
        % two-argument Move refuses a destination created during the save.
        temp = [tempname(fileparts(file)) '.mat'];
        cleanup = onCleanup(@()System.IO.File.Delete(temp)); %#ok<NASGU>
        checkedSave(temp,items,'-v7.3');
        System.IO.File.Move(temp,file);
        msg = ['已保存 ' file];
    case 'rename'
        next = textArg(req,'newName');
        checkName(next);
        info = workspace();
        lookup(info,name);
        if any(strcmp(next,{info.name}))
            error('Winc:Exists','工作区已存在 %s。',next)
        end
        value = evalin('base',name);
        assignin('base',next,value);
        clearOne(name);
        editHistory('clearHistory');
        msg = [name ' → ' next];
    case 'clear'
        lookup(workspace(),name);
        clearOne(name);
        editHistory('clearHistory');
        msg = ['已清除 ' name];
    case 'clearAll'
        evalin('base','builtin(''clear'',''-regexp'',''.*'')');
        editHistory('clearHistory');
        msg = '已清空工作区。';
    case 'plot'
        info = lookup(workspace(),name);
        if ~numericClass(info.class) || numel(info.size)>2
            error('Winc:Plot','快速绘图支持数值向量或二维矩阵。')
        end
        value = evalin('base',name);
        figure('Name',name,'NumberTitle','off');
        plot(value);
        grid on
        drawnow
        msg = ['已绘制 ' name];
    case 'csv'
        lookup(workspace(),name);
        value = evalin('base',name);
        if ~ismatrix(value)
            error('Winc:CSV','请先将数据转换为二维矩阵。')
        elseif istimetable(value)
            writetimetable(value,file);
        elseif istable(value)
            writetable(value,file);
        elseif iscell(value)
            writecell(value,file);
        else
            writematrix(value,file);
        end
        msg = ['已导出 ' file];
    otherwise
        error('Winc:Op','未知数据操作 %s。',op)
end
out = struct('message',msg);
end

function file = checkedMatPath(file)
if isempty(regexp(file,'^[a-zA-Z]:[\\/]','once')) || ...
        ~isempty(regexp(file(3:end),'[\x00-\x1f:*?"<>|]','once'))
    error('Winc:Target','原文件和临时副本必须使用完整的本机路径。')
end
localPath(file,'.mat',false);
file = char(System.IO.Path.GetFullPath(file));
flags = System.IO.File.GetAttributes(file);
if flags.HasFlag(System.IO.FileAttributes.ReparsePoint)
    error('Winc:Target','不支持链接文件。')
end
end

function [target,sourceGuard] = checkedCopy(file,target)
% The host provides a fresh sibling copy and owns backup and replacement.
file = checkedMatPath(file);
target = checkedMatPath(target);
if strcmpi(file,target) || ~strcmpi(fileparts(file),fileparts(target))
    error('Winc:Target','请使用原文件同目录下的独立 MAT 副本。')
end
try
    % The Windows sharing lock also rules out hard links and short-name
    % aliases. Keep it alive until the entire batch has returned.
    source = System.IO.File.Open(file,System.IO.FileMode.Open,System.IO.FileAccess.Read,System.IO.FileShare.Read);
    sourceGuard = onCleanup(@()source.Dispose());
    copy = System.IO.File.Open(target,System.IO.FileMode.Open,System.IO.FileAccess.ReadWrite,System.IO.FileShare.None);
    copyGuard = onCleanup(@()copy.Dispose());
    sameLength = source.Length==copy.Length;
    clear copyGuard
catch
    error('Winc:Target','无法独立打开原文件和临时副本，请检查文件链接、权限及占用情况。')
end
header = matHeader(file);
if ~sameLength || ~isequal(header,matHeader(target)) || ...
        ~startsWith(header,{'MATLAB 5.0 MAT-file','MATLAB 7.3 MAT-file'})
    error('Winc:Target','临时副本与原文件不一致，或 MAT 文件格式不支持编辑。')
end
end

function file = localPath(file,ext,writing)
if ~isempty(regexp(file,'[\x00-\x1f]|://|^[A-Za-z]:[^\\/]','once'))
    error('Winc:File','请输入有效的本地文件路径。')
end
if isempty(regexp(file,'^([a-zA-Z]:)?[\\/]','once'))
    file = fullfile(pwd,file);
end
[folder,~,suffix] = fileparts(file);
if isempty(suffix) && writing, file = [file ext];
elseif ~strcmpi(suffix,ext), error('Winc:File','文件扩展名必须是 %s。',ext)
end
if writing && (isfile(file) || isfolder(file))
    error('Winc:Exists','不会覆盖现有文件，请使用新文件名。')
elseif writing && ~isfolder(folder)
    error('Winc:File','目标文件夹不存在。')
elseif ~writing && ~isfile(file)
    error('Winc:File','找不到文件 %s。',file)
end
end

function value = textArg(req,key,varargin)
if ~isfield(req,key) && ~isempty(varargin), value = varargin{1}; return; end
value = req.(key);
if isstring(value) && isscalar(value), value = char(value); end
if ~ischar(value) || (~isempty(value) && ~isrow(value))
    error('Winc:Arg','%s 需要文本。',key)
end
end

function n = indexArg(req,key,fallback)
if ~isfield(req,key), n = fallback; return; end
n = req.(key);
validateattributes(n,{'numeric'},{'scalar','real','integer','positive','<=',flintmax},'wm_data',key);
n = double(n);
end

function checkName(name)
if ~isvarname(name), error('Winc:Name','变量名无效。'); end
end

function info = workspace()
info = evalin('base','builtin(''whos'')');
end

function clearOne(name)
% Match literally, including variable names such as "all" or "functions".
evalin('base',['builtin(''clear'',''-regexp'',''^' name '$'')']);
end

function item = lookup(info,name)
item = info(strcmp(name,{info.name}));
if isempty(item), error('Winc:Missing','变量 %s 不存在，请刷新。',name); end
end

function tf = numericClass(cls)
tf = ismember(cls,{'double','single','int8','int16','int32','int64',...
    'uint8','uint16','uint32','uint64','logical'});
end

function str = sizeText(sz)
str = strjoin(string(sz),'×');
str = char(str);
end

function vars = listVariables(file)
if isempty(file), info = workspace(); else, info = whos('-file',file); end
vars = cell(1,numel(info));
small = false(1,numel(info));
for k = 1:numel(info)
    v = info(k);
    count = prod(v.size);
    small(k) = isvarname(v.name) && ((numericClass(v.class) && count<=8) || ...
        (strcmp(v.class,'char') && count<=96) || ...
        (strcmp(v.class,'string') && count==1 && v.bytes<=4096));
end
% Bound automatic value previews, especially for files with many variables.
small = find(small,200);
if ~isempty(file) && ~isempty(small)
    try
        previews = checkedLoad(file,info(small));
    catch err
        if ~strcmp(err.identifier,'Winc:UnsafeLoad'), rethrow(err); end
        small = []; % Still show metadata, never a substituted value.
    end
end
for k = 1:numel(info)
    v = info(k);
    dims = sizeText(v.size);
    value = ['[' dims ' ' v.class ']'];
    if ismember(k,small)
        if isempty(file), x = evalin('base',v.name); else, x = previews.(v.name); end
        value = summary(x);
    end
    attrs = {'complex','sparse','global','persistent'};
    flags = [v.complex v.sparse v.global v.persistent];
    vars{k} = struct('name',v.name,'size',dims,'class',v.class,'bytes',v.bytes,...
        'value',value,'attributes',strjoin(attrs(logical(flags)),', '));
end
end

function s = summary(x)
cls = class(x);
if ~knownClass(cls)
    s = ['[' sizeText(safeSize(x)) ' ' cls ']'];
elseif numericClass(cls) && ismatrix(x) && numel(x)<=8
    if isscalar(x) && isinteger(x), s = char(string(x));
    else, s = mat2str(full(x),16);
    end
elseif ischar(x) && isrow(x)
    s = x(1:min(end,121));
elseif isstring(x) && isscalar(x) && ismissing(x)
    s = '<missing>';
elseif ismember(cls,{'string','categorical','datetime','duration','calendarDuration'}) && isscalar(x)
    s = char(string(x));
else
    s = ['[' sizeText(size(x)) ' ' cls ']'];
end
if numel(s)>120, s = [s(1:119) '…']; end
s = regexprep(s,'[\x00-\x1f]',' ');
end

function tf = knownClass(cls)
tf = numericClass(cls) || ismember(cls,{'table','timetable','struct','cell','string',...
    'char','categorical','datetime','duration','calendarDuration'});
end

function dims = safeSize(x)
if knownClass(class(x))
    dims = size(x);
else
    % Do not dispatch an unfamiliar object's overloaded size or display.
    try, dims = builtin('size',x); catch, dims = [1 1]; end
end
end

function out = readOnlyPage(name,path,cls,dims)
out = struct('name',name,'path',path,'class',cls,'size',sizeText(dims),...
    'totalRows',1,'totalCols',1,'slices',1,'row',1,'col',1,'slice',1,...
    'dimensions',dims,'editable',false,'editsApplied',false);
out.sliceIndices = {};
out.columns = {'Value'};
out.data = {{['[' out.size ' ' cls ']']}};
out.raw = out.data;
out.links = {{''}};
out.editableColumns = {false};
out.literalColumns = {false};
out.editableCells = {{false}};
out.literalCells = {{false}};
end

function out = readPage(req,name,file)
path = textArg(req,'path','');
isRange = strcmp(req.op,'range');
copyTSV = isRange && ~(isfield(req,'rawOnly') && isequal(req.rawOnly,true));
if isempty(file), meta = lookup(workspace(),name);
else, meta = lookup(whos('-file',file),name);
end
if ~knownClass(meta.class)
    % Metadata alone suffices for e.g. function handles or custom objects.
    out = readOnlyPage(name,path,meta.class,meta.size);
    return
end
partial = ~isempty(file) && isempty(path) && canSlice(file,meta);
applied = false;
if partial
    x = matfile(file,'Writable',false);
    dims = meta.size;
    cls = meta.class;
    direct = true;
    literal = meta.complex || strcmp(cls,'char');
else
    if isempty(file), x = evalin('base',name); else, x = readVariable(file,meta); end
    if isfield(req,'edits') && ~isempty(req.edits)
        edits = editList(req);
        for k=1:numel(edits)
            if strcmp(edits{k}.name,name)
                x = updateValue(x,edits{k},true);
                applied = true;
            end
        end
    end
    x = descend(x,path);
    dims = safeSize(x);
    cls = class(x);
    if ~knownClass(cls)
        out = readOnlyPage(name,path,cls,dims);
        out.editsApplied = applied;
        return
    end
    direct = wm_values('supported',x);
    literal = direct && wm_values('text',x);
end
out = struct('name',name,'path',path,'class',cls,'size',sizeText(dims),...
    'totalRows',dims(1),'totalCols',dims(2),'slices',prod(dims(3:end)),...
    'dimensions',dims,'editable',direct,'editsApplied',applied);
isRecord = strcmp(cls,'struct') && isscalar(x);
isTabular = ismember(cls,{'table','timetable'});
if isRecord
    fields = fieldnames(x);
    out.totalRows = numel(fields);
    out.totalCols = 4;
elseif isTabular
    fields = x.Properties.VariableNames;
end
if isRange
    [rows,cols,out.slice] = selection(req,out.totalRows,out.totalCols,out.slices);
    checkExpected(req,dims,cls);
    out.row = rows(1);
    out.col = cols(1);
else
    out.row = min(indexArg(req,'row',1),max(1,out.totalRows));
    out.col = min(indexArg(req,'col',1),max(1,out.totalCols));
    out.slice = min(indexArg(req,'slice',1),max(1,out.slices));
    rows = out.row:min(out.row + min(100,indexArg(req,'rows',20)) - 1,out.totalRows);
    if isRecord
        % The field list is one clickable record per row. Even a narrow
        % viewport needs all four attributes and the Value navigation link.
        out.col = 1;
        cols = 1:out.totalCols;
    else
        cols = out.col:min(out.col + min(32,indexArg(req,'cols',8)) - 1,out.totalCols);
    end
    if out.slices==0, rows = []; end
end
if out.slices>0, out.sliceIndices = extraIndices(dims,out.slice);
else, out.sliceIndices = {};
end
% Cells preserve JSON array shape even for a single row or column.
out.editableColumns = repmat({direct},1,numel(cols));
out.literalColumns = repmat({literal},1,numel(cols));
if isRecord
    columns = {'Field','Value','Size','Class'};
    out.columns = columns(cols);
elseif isTabular
    out.columns = fields(cols);
    for j=1:numel(cols)
        column = x.(fields{cols(j)});
        can = singleColumn(column) && ~iscell(column);
        out.editableColumns{j} = can;
        out.literalColumns{j} = can && wm_values('text',column);
    end
    if istimetable(x)
        out.rowLabels = cellstr(string(x.Properties.RowTimes(rows)));
    elseif ~isempty(x.Properties.RowNames)
        out.rowLabels = x.Properties.RowNames(rows);
    end
else
    out.columns = arrayfun(@num2str,cols,'UniformOutput',false);
end
if partial && ~isempty(rows) && ~isempty(cols)
    idx = [{rows,cols} out.sliceIndices];
    part = x.(name)(idx{:});
    if isRange && isfield(req,'edits') && ~isempty(req.edits)
        [part,out.editsApplied] = overlayRange(part,rows,cols,out.slice,meta,editList(req));
    end
end
out.data = cell(1,numel(rows));
out.raw = cell(1,numel(rows));
out.links = cell(1,numel(rows));
out.editableCells = cell(1,numel(rows));
out.literalCells = cell(1,numel(rows));
for i=1:numel(rows)
    r = rows(i);
    values = cell(1,numel(cols));
    raw = cell(1,numel(cols));
    links = repmat({''},1,numel(cols));
    editable = out.editableColumns;
    literals = out.literalColumns;
    if isRecord
        field = fields{r};
        v = x.(field);
        line = {field,summary(v),sizeText(safeSize(v)),class(v)};
        values = line(cols);
        raw = values;
        if isRange && any(cols==2) && editableCell(v)
            raw{cols==2} = wm_values('raw',v);
        end
        links(cols==2) = {fieldToken(field,r)};
    else
        for j=1:numel(cols)
            c = cols(j);
            ix = (out.slice-1)*dims(1)*dims(2)+(c-1)*dims(1)+r;
            boxed = false;
            if partial
                v = part(i,j);
            elseif isTabular
                column = x.(fields{c});
                links{j} = fieldToken(fields{c},c);
                if ~knownClass(class(column))
                    v = column;
                elseif iscell(column) && singleColumn(column)
                    v = column{r};
                    boxed = true;
                    links{j} = [links{j} sprintf('{%d}',r)];
                else
                    v = column(r,:);
                end
            elseif iscell(x)
                v = x{ix};
                boxed = true;
                links{j} = sprintf('{%d}',ix);
            else
                v = x(ix);
                if isstruct(x), links{j} = sprintf('(%d)',ix); end
            end
            fillable = boxed && emptyNumberCell(v);
            if boxed
                editable{j} = fillable || editableCell(v);
                out.editableColumns{j} = out.editableColumns{j} || editable{j};
                % Keep the column-wide flag for mixed TSV pastes, but don't
                % inherit another row's text mode when editing a scalar.
                literals{j} = editable{j} && wm_values('text',v);
                out.literalColumns{j} = out.literalColumns{j} || literals{j} || fillable;
            end
            if copyTSV && (isstruct(x) || (boxed && ~editable{j}))
                % A label like "[3×4 double]" is not the contents of a
                % nested cell. Never paste such a label into a text field.
                error('Winc:TSV','请双击展开内容后再复制。')
            end
            if fillable
                % Blank TSV fields round-trip without manufacturing a zero.
                values{j} = '[]';
                raw{j} = '';
            elseif isRange && (editable{j} || editableCell(v))
                raw{j} = wm_values('raw',v);
            else
                values{j} = summary(v);
                if editable{j}, raw{j} = wm_values('raw',v);
                else, raw{j} = values{j};
                end
            end
        end
    end
    out.data{i} = values;
    out.raw{i} = raw;
    out.links{i} = links;
    out.editableCells{i} = editable;
    out.literalCells{i} = literals;
end
end

function [rows,cols,slice] = selection(req,height,width,slices)
row = indexArg(req,'row',1);
col = indexArg(req,'col',1);
slice = indexArg(req,'slice',1);
nr = indexArg(req,'rows',1);
nc = indexArg(req,'cols',1);
if nr*nc>65536, error('Winc:Range','一次最多选择 65536 个单元格。'); end
if row>height-nr+1 || col>width-nc+1 || slice>slices
    error('Winc:Index','选区超出变量范围，请刷新。')
end
rows = row:row+nr-1;
cols = col:col+nc-1;
end

function [part,applied] = overlayRange(part,rows,cols,slice,v,edits)
% A v7.3 array may be larger than memory. Overlay only intersections with
% this rectangle, in draft order, without loading the containing array.
applied = false;
for k=1:numel(edits)
    e = edits{k};
    if ~strcmp(e.name,v.name), continue; end
    if ~isempty(textArg(e,'path','')), error('Winc:Path','矩阵没有子字段。'); end
    applied = true;
    if indexArg(e,'slice',1)~=slice, continue; end
    b = prepareBlock(e,v.size,v.class,true);
    r = b.rows>=rows(1) & b.rows<=rows(end);
    c = b.cols>=cols(1) & b.cols<=cols(end);
    if ~any(r) || ~any(c), continue; end
    rr = b.rows(r)-rows(1)+1;
    cc = b.cols(c)-cols(1)+1;
    part(rr,cc) = typedValues(part(rr,cc),b.tokens(r,c),v.complex);
end
end

function out = rangeResult(page,req)
% Unquoted TSV cannot represent embedded tabs, newlines or NUL. A caller
% which only needs the typed text can opt into the raw JSON array instead.
[rows,cols] = selection(req,page.totalRows,page.totalCols,page.slices);
checkExpected(req,page.dimensions,page.class);
nr = numel(rows);
nc = numel(cols);
out = struct('rows',nr,'cols',nc,'editsApplied',page.editsApplied);
out.raw = page.raw;
rawOnly = isfield(req,'rawOnly') && isequal(req.rawOnly,true);
lines = cell(1,nr);
count = nr*(nc-1)+2*(nr-1);
% Paste strips one final row delimiter. Preserve an empty last row,
% including a single empty field, by explicitly terminating that row.
terminate = ~rawOnly && nc==1 && isempty(out.raw{end}{1});
if terminate, count = count+2; end
for i=1:nr
    count = count+sum(cellfun('length',out.raw{i}));
    if count>1000000, error('Winc:Range','选区文字超过 1000000 个字符。'); end
    if rawOnly, continue; end
    if any(~cellfun('isempty',regexp(out.raw{i},'[\x00\t\r\n]','once')))
        error('Winc:TSV','单元格文字含制表符、换行或空字符，无法无损复制为 TSV。')
    end
    lines{i} = strjoin(out.raw{i},char(9));
end
if ~rawOnly
    if terminate, lines{end+1} = ''; end
    out.tsv = strjoin(lines,sprintf('\r\n'));
end
end

function header = matHeader(file)
fid = fopen(file,'rb');
if fid<0, error('Winc:File','无法读取文件。'); end
cleanup = onCleanup(@()fclose(fid));
header = char(fread(fid,128,'*uint8')');
end

function tf = canSlice(file,v)
tf = ~v.sparse && (numericClass(v.class) || strcmp(v.class,'char')) ...
    && ~strcmp(v.name,'Properties') && startsWith(matHeader(file),'MATLAB 7.3 MAT-file');
end

function x = readVariable(file,v)
% Older files, sparse variables and objects cannot be accessed by slice.
checkWholeSize(v);
item = checkedLoad(file,v);
x = item.(v.name);
end

function items = checkedLoad(file,info)
% A missing nested object can become [] without any load warning. The
% class inventory is file-wide, so only require it for containers. Plain
% matrices in the same file can still be opened and saved independently.
if any(ismember({info.class},{'struct','cell','table','timetable'}))
    try
        manifest = matlab.matfile.internal.matinfo(file);
        classes = manifest.classlist;
    catch
        error('Winc:UnsafeLoad','无法核对 MAT 文件中的对象类型，已停止读取嵌套变量。')
    end
    for k = 1:numel(classes)
        if exist(classes{k},'class')~=8
            error('Winc:UnsafeLoad','缺少类 %s。请先将可信的类定义加入 MATLAB 路径，再打开嵌套变量。',classes{k})
        end
    end
end
% Check the actual load, including the fresh read at save time.
lastwarn('','');
items = load(file,'-mat',info.name);
[msg,id] = lastwarn;
if ~isempty(msg) || ~isempty(id)
    error('Winc:UnsafeLoad','MATLAB 读取 MAT 文件时发出警告，已停止操作以避免数据丢失。%s',msg)
end
for k = 1:numel(info)
    key = info(k).name;
    if ~isfield(items,key) || ~strcmp(class(items.(key)),info(k).class)
        error('Winc:UnsafeLoad','变量 %s 未按原类型读入，已停止操作以避免数据丢失。',key)
    end
end
end

function checkedSave(file,items,mode)
% A nested saveobj can warn and still serialize a replacement value.
% Both callers write private files that must be discarded in that case.
lastwarn('','');
save(file,'-struct','items',mode);
[msg,id] = lastwarn;
if ~isempty(msg) || ~isempty(id)
    if strcmp(mode,'-append')
        error('Winc:UnsafeSave','保存变量 %s 时出现警告，未替换原文件。%s',strjoin(fieldnames(items),', '),msg)
    end
    error('Winc:UnsafeSave','另存 MAT 时出现警告，未生成目标文件。%s',msg)
end
end

function checkWholeSize(v)
if v.bytes>128*1024^2
    error('Winc:Large','该变量超过 128 MiB，无法分块读取。请显式加载或转换为 v7.3 数值矩阵。')
end
end

function idx = extraIndices(dims,slice)
idx = cell(1,numel(dims)-2);
if numel(idx)==1
    % For a 3-D array the slice is already the third subscript.
    idx{1} = slice;
elseif numel(idx)>1
    [idx{:}] = ind2sub(dims(3:end),slice);
end
end

function token = fieldToken(field,index)
if ~isempty(regexp(field,'^[A-Za-z]\w*$','once')), token = ['.' field];
else, token = sprintf('[%d]',index);
end
end

function [x,steps] = descend(x,path)
% Never evaluate an expression supplied by the client. Each link can only
% select an existing field, table column, struct element or cell by name/index.
% Reuse precisely these resolved steps to update a child in its parent.
steps = struct('type',{},'subs',{});
if numel(path)>4096, error('Winc:Path','路径过长。'); end
while ~isempty(path)
    token = regexp(path,'^(\.\w+|\([1-9]\d*\)|\{[1-9]\d*\}|\[[1-9]\d*\])','match','once');
    valid = false;
    if ~isempty(token) && knownClass(class(x))
        n = str2double(token(2:end-1));
        if token(1)=='(' && isstruct(x) && n<=numel(x)
            steps(end+1) = substruct('()',{n}); %#ok<AGROW>
            x = x(n);
            valid = true;
        elseif token(1)=='{' && iscell(x) && n<=numel(x)
            steps(end+1) = substruct('{}',{n}); %#ok<AGROW>
            x = x{n};
            valid = true;
        elseif ismember(token(1),'.[')
            if isstruct(x) && isscalar(x), fields = fieldnames(x);
            elseif istable(x) || istimetable(x), fields = x.Properties.VariableNames;
            else, fields = {};
            end
            if token(1)=='.', n = find(strcmp(fields,token(2:end)),1); end
            if ~isempty(n) && n<=numel(fields)
                steps(end+1) = substruct('.',fields{n}); %#ok<AGROW>
                x = x.(fields{n});
                valid = true;
            end
        end
    end
    if ~valid, error('Winc:Path','变量路径无效，数据可能已更改。'); end
    path = path(numel(token)+1:end);
end
end

function valid = singleColumn(x)
valid = knownClass(class(x)) && (iscell(x) || wm_values('supported',x)) && ...
    ismatrix(x) && size(x,2)==1;
end

function valid = editableCell(x)
valid = knownClass(class(x)) && wm_values('supported',x) && ...
    (isscalar(x) || (ischar(x) && (isrow(x) || isequal(size(x),[0 0]))));
end

function valid = emptyNumberCell(x)
% cell(m,n) initializes each slot to []. Do not resize an empty vector,
% higher-dimensional array, or a standalone variable as a side effect.
valid = numericClass(class(x)) && isequal(size(x),[0 0]);
end

function checkExpected(req,dims,cls)
if (isfield(req,'expectedSize') && ~strcmp(textArg(req,'expectedSize'),sizeText(dims))) || ...
        (isfield(req,'expectedClass') && ~strcmp(textArg(req,'expectedClass'),cls))
    error('Winc:Changed','变量的大小或类型已变化，请刷新后重试。')
end
end

function [b,nr,nc] = prepareBlock(req,dims,cls,paste)
checkExpected(req,dims,cls);
row = indexArg(req,'row',1);
col = indexArg(req,'col',1);
slice = indexArg(req,'slice',1);
b.fill = ~paste && strcmp(req.op,'matrix');
if paste
    literal = false;
    if isfield(req,'literal')
        literal = req.literal;
        if ~islogical(literal) || ~isscalar(literal), error('Winc:Arg','literal 需要布尔值。'); end
    end
    tokens = splitBlock(textArg(req,'text',''),literal);
else
    if b.fill && ~isfield(req,'value'), error('Winc:Value','请提供一个填充值。'); end
    raw = textArg(req,'value','');
    if numel(raw)>10000, error('Winc:Value','输入不能超过 10000 个字符。'); end
    if b.fill
        [r,c] = selection(req,dims(1),dims(2),prod(dims(3:end)));
        if ~numericClass(cls) && numel(raw)*numel(r)*numel(c)>1000000
            error('Winc:Range','填充内容超过 1000000 个字符。')
        end
        tokens = repmat({raw},numel(r),numel(c));
    else
        tokens = {raw};
    end
end
[nr,nc] = size(tokens);
lastRow = row+nr-1;
lastCol = col+nc-1;
if lastRow>dims(1) || lastCol>dims(2) || slice>prod(dims(3:end))
    error('Winc:Index','单元格区域超出矩阵范围，请刷新。')
end
b.rows = row:lastRow;
b.cols = col:lastCol;
b.slice = slice;
b.idx = [{b.rows,b.cols} extraIndices(dims,slice)];
b.tokens = tokens;
end

function values = typedValues(selected,tokens,isComplex)
% MATLAB may drop the complex flag when a slice has no imaginary component.
if isComplex && isreal(selected), selected = complex(selected); end
values = wm_values('parse',selected,tokens);
end

function values = blockValues(x,b)
isComplex = numericClass(class(x)) && ~isreal(x);
if b.fill
    value = typedValues(x(1),b.tokens(1),isComplex);
    values = repmat(value,size(b.tokens));
else
    values = typedValues(x(b.idx{:}),b.tokens,isComplex);
end
end

function cells = updateCells(cells,tokens)
for k=1:numel(cells)
    v = cells{k};
    if emptyNumberCell(v)
        if isempty(tokens{k}), continue; end
    elseif ~editableCell(v)
        error('Winc:ReadOnly','单元格包含非标量或只读类型，请打开单元格后编辑。')
    end
    if ischar(v)
        % A char row stored inside one cell is a single text field.
        if ~isempty(regexp(tokens{k},'[\x00\t\r\n]','once'))
            error('Winc:Value','单元格中的文字不能包含制表符或换行。')
        end
        cells{k} = tokens{k};
    else
        cells{k} = wm_values('parse',v,tokens(k));
        % Replacing the contents of {} does not inherit sparse storage, as
        % assigning to a scalar inside an existing matrix does.
        if issparse(v), cells{k} = sparse(cells{k}); end
    end
end
end

function t = updateTable(t,b)
fields = t.Properties.VariableNames;
for j=1:numel(b.cols)
    key = fields{b.cols(j)};
    column = t.(key);
    if ~singleColumn(column)
        error('Winc:ReadOnly','请打开列 %s 后编辑其中的数据。',key)
    end
    selected = column(b.rows,1);
    if iscell(column)
        values = updateCells(selected,b.tokens(:,j));
    else
        values = typedValues(selected,b.tokens(:,j),numericClass(class(column)) && ~isreal(column));
    end
    t.(key)(b.rows,1) = values;
end
end

function [root,nr,nc,b] = updateValue(root,req,paste)
% Work only on value containers. No mutation is published if validation
% fails partway through a table, nested cell or heterogeneous paste.
[x,steps] = descend(root,textArg(req,'path',''));
cls = class(x);
if ~knownClass(cls) || isstruct(x)
    error('Winc:ReadOnly','该类型仅供查看，请打开可编辑的字段。')
end
[b,nr,nc] = prepareBlock(req,size(x),cls,paste);
if istable(x) || istimetable(x)
    x = updateTable(x,b);
elseif iscell(x)
    x(b.idx{:}) = updateCells(x(b.idx{:}),b.tokens);
elseif wm_values('supported',x)
    x(b.idx{:}) = blockValues(x,b);
else
    error('Winc:ReadOnly','该类型仅供查看。')
end
if isempty(steps), root = x; else, root = subsasgn(root,steps,x); end
end

function edits = editList(req)
if ~isfield(req,'edits') || isempty(req.edits) || ~isvector(req.edits) || ...
        ~(iscell(req.edits) || isstruct(req.edits))
    error('Winc:Batch','请提供非空的编辑列表。')
end
% jsondecode returns a struct array for uniform fields, otherwise cells.
edits = req.edits;
if isstruct(edits), edits = num2cell(edits); end
for k=1:numel(edits)
    if ~isstruct(edits{k}) || ~isscalar(edits{k})
        error('Winc:Batch','第 %d 项不是有效的编辑请求。',k)
    end
    edits{k}.name = textArg(edits{k},'name','');
    checkName(edits{k}.name);
end
end

function [nr,nc] = fileBlocks(file,target,edits)
% An empty target means validation only. All reads during a commit see the
% latest state of the temporary copy, never a writable handle to the source.
writing = ~isempty(target);
if writing, file = target; end
info = whos('-file',file);
k = 1;
while k<=numel(edits)
    name = textArg(edits{k},'name');
    v = lookup(info,name);
    if ~knownClass(v.class), error('Winc:ReadOnly','该类型仅供查看。'); end
    partial = canSlice(file,v);
    if partial
        m = matfile(file,'Writable',writing);
    else
        item = struct();
        item.(name) = readVariable(file,v);
    end
    if ~writing && isfield(edits{k},'priorEdits') && ~isempty(edits{k}.priorEdits)
        prior = editList(struct('edits',{edits{k}.priorEdits}));
        for j=1:numel(prior)
            if ~strcmp(prior{j}.name,name)
                error('Winc:Batch','校验时的暂存编辑必须属于同一变量。')
            end
            % An earlier parent edit may have resized text inside a cell.
            % Fixed-size partial matrices do not require overlay reads.
            if ~partial, item.(name) = updateValue(item.(name),prior{j},true); end
        end
    end
    % Reuse one loaded variable across consecutive edits to any of its
    % nested fields. Different variables and overlapping edits stay ordered.
    while k<=numel(edits) && strcmp(edits{k}.name,name)
        e = edits{k};
        if partial
            if ~isempty(textArg(e,'path','')), error('Winc:Path','矩阵没有子字段。'); end
            [b,nr,nc] = prepareBlock(e,v.size,v.class,true);
            values = typedValues(m.(name)(b.idx{:}),b.tokens,v.complex);
            if writing, m.(name)(b.idx{:}) = values; end
        else
            [item.(name),nr,nc] = updateValue(item.(name),e,true);
        end
        k = k+1;
    end
    if writing && ~partial, checkedSave(target,item,'-append'); end
    clear m item
end
end

function [nr,nc,change] = editBlock(req,name,paste,track)
base = workspace();
v = lookup(base,name);
if ~knownClass(v.class), error('Winc:ReadOnly','该类型仅供查看。'); end
path = textArg(req,'path','');
x = evalin('base',name);
change = [];
if ~isempty(path) || ~(numericClass(v.class) || strcmp(v.class,'char'))
    [next,nr,nc,b] = updateValue(x,req,paste);
    if track
        change = captureRegion(x,path,b);
        change.after = regionValues(descend(next,path),b);
    end
    assignin('base',name,next);
    return
end
[b,nr,nc] = prepareBlock(req,v.size,v.class,paste);
values = blockValues(x,b);
if track, change = captureRegion(x,path,b); end
clear x
assignBlock(name,v,base,b,values);
if track, change.after = regionValues(evalin('base',name),b); end
end

function assignBlock(name,v,base,b,values)
% Stage only a validated block, avoiding a full copy of a large matrix.
% The generated statement contains no user-provided expression or path.
tmp = matlab.lang.makeUniqueStrings('wmPasteValues',{base.name},namelengthmax);
assignin('base',tmp,values);
cleanup = onCleanup(@()clearOne(tmp)); %#ok<NASGU>
suffix = '';
if numel(v.size)>2, suffix = sprintf(',%d',b.slice); end
evalin('base',sprintf('%s(%d:%d,%d:%d%s)=%s;',name,...
    b.rows(1),b.rows(end),b.cols(1),b.cols(end),suffix,tmp));
end

function [change,nr,nc] = reshapeMatrix(req,name)
v = lookup(workspace(),name);
checkExpected(req,v.size,v.class);
if numel(v.size)~=2 || ~knownClass(v.class) || ~wm_values('supported',evalin('base',name))
    error('Winc:Matrix','请先选择工作区中的二维数值、逻辑、文本、时间或分类矩阵。')
end
if indexArg(req,'slice',1)~=1, error('Winc:Index','二维矩阵没有此切片。'); end
x = evalin('base',name);
action = textArg(req,'action','');
if strcmp(action,'transpose')
    y = x.'; % Nonconjugating, including for complex data.
    [nr,nc] = size(y);
elseif ismember(action,{'insertRows','insertCols','deleteRows','deleteCols'})
    if endsWith(action,'Rows')
        dim = 1; pos = indexArg(req,'row',1); n = indexArg(req,'rows',1);
        nr = n; nc = size(x,2);
    else
        dim = 2; pos = indexArg(req,'col',1); n = indexArg(req,'cols',1);
        nr = size(x,1); nc = n;
    end
    count = size(x,dim);
    if startsWith(action,'insert')
        if pos>count+1, error('Winc:Index','插入位置超出矩阵范围。'); end
        if n>65536 || nr*nc>16*1024^2
            error('Winc:Large','一次插入的数据过多，请减少行列数。')
        end
        left = {':',':'}; right = left;
        left{dim} = 1:pos-1;
        right{dim} = pos:count;
        y = cat(dim,x(left{:}),blankValues(x,nr,nc),x(right{:}));
    else
        if pos>count-n+1, error('Winc:Index','删除范围超过矩阵大小。'); end
        keep = {':',':'};
        keep{dim} = [1:pos-1 pos+n:count];
        y = x(keep{:});
    end
else
    error('Winc:Matrix','未知矩阵操作。')
end
change = struct('whole',true,'newSize',size(y));
change.before = x;
change.after = y;
assignin('base',name,y);
end

function z = blankValues(x,nr,nc)
if isnumeric(x) || islogical(x)
    z = zeros(nr,nc,'like',x);
elseif ischar(x)
    z = repmat(' ',nr,nc);
elseif isstring(x)
    z = strings(nr,nc);
else
    % Indexing an empty template preserves categories, formatting and zone.
    seed = x([]);
    seed(1) = missing;
    z = repmat(seed(1),nr,nc);
end
end

function change = captureRegion(x,path,b)
[leaf,steps] = descend(x,path);
change = struct('whole',false,'newSize',size(x),'rootClass',class(x),...
    'leafClass',class(leaf),'leafSize',size(leaf),'path',path);
change.steps = steps;
change.block = rmfield(b,'tokens');
change.before = regionValues(leaf,b);
end

function values = regionValues(x,b)
if istable(x) || istimetable(x)
    % Capture only selected columns, never table UserData or other columns.
    fields = x.Properties.VariableNames(b.cols);
    values = cell(1,numel(fields)+2);
    values{1} = fields;
    if istimetable(x)
        values{2} = x.Properties.RowTimes(b.rows);
    elseif ~isempty(x.Properties.RowNames)
        values{2} = x.Properties.RowNames(b.rows);
    end
    for j=1:numel(fields)
        col = x.(fields{j});
        if ~singleColumn(col), error('Winc:Changed','表格列的类型或大小已变化。'); end
        values{j+2} = col(b.rows,1);
    end
else
    values = x(b.idx{:});
end
end

function ok = sameValues(x,y)
% isequaln alone does not distinguish numeric storage classes or metadata.
ok = strcmp(class(x),class(y)) && isequal(size(x),size(y));
if ~ok, return; end
if iscell(x)
    for k=1:numel(x)
        if ~sameValues(x{k},y{k}), ok = false; return; end
    end
    return
end
if isnumeric(x) || islogical(x)
    ok = isreal(x)==isreal(y) && issparse(x)==issparse(y);
elseif iscategorical(x)
    ok = isequal(categories(x),categories(y)) && isordinal(x)==isordinal(y);
elseif isdatetime(x)
    ok = strcmp(x.TimeZone,y.TimeZone) && strcmp(x.Format,y.Format);
elseif isduration(x) || iscalendarduration(x)
    ok = strcmp(x.Format,y.Format);
end
ok = ok && isequaln(x,y);
end

function out = editHistory(action,name,arg)
% Tokens support independent stacks for each variable. Oversized changes
% still succeed, but return an empty token rather than retaining a snapshot.
persistent records
if isempty(records), records = {}; end
if strcmp(action,'clearHistory')
    records = {};
    out = struct('message','已清除工作区编辑历史。');
    return
end
if strcmp(action,'add')
    limit = 64*1024^2;
    info = whos('arg');
    if info.bytes>limit, out = ''; return; end
    total = sum(cellfun(@(r)r.bytes,records));
    while numel(records)>=50 || total+info.bytes>limit
        total = total-records{1}.bytes;
        records(1) = [];
    end
    [~,out] = fileparts(tempname);
    records{end+1} = struct('token',out,'name',name,'undo',true,'bytes',info.bytes,'change',arg);
    return
end
undo = strcmp(action,'undo');
idx = find(cellfun(@(r)strcmp(r.token,arg) && strcmp(r.name,name),records),1);
if isempty(idx) || records{idx}.undo~=undo
    error('Winc:History','这条编辑记录已失效或不属于当前变量。')
end
change = records{idx}.change;
if undo
    expected = change.after; replacement = change.before; message = '已撤销 ';
else
    expected = change.before; replacement = change.after; message = '已重做 ';
end
sz = restoreChange(name,change,expected,replacement);
records{idx}.undo = ~undo;
out = struct('name',name,'token',arg,'size',sizeText(sz),'message',[message name]);
end

function sz = restoreChange(name,change,expected,replacement)
base = workspace();
v = lookup(base,name);
changed = '变量或选区在编辑后已变化。已取消操作以免覆盖新数据。';
if ~knownClass(v.class), error('Winc:Changed',changed); end
x = evalin('base',name);
if change.whole
    if ~sameValues(x,expected), error('Winc:Changed',changed); end
    assignin('base',name,replacement);
    sz = size(replacement);
    return
end
if ~strcmp(class(x),change.rootClass) || ~isequal(size(x),change.newSize)
    error('Winc:Changed',changed);
end
[y,steps] = descend(x,change.path);
b = change.block;
if ~isequal(steps,change.steps) || ~strcmp(class(y),change.leafClass) || ...
        ~isequal(size(y),change.leafSize) || ~sameValues(regionValues(y,b),expected)
    error('Winc:Changed',changed)
end
sz = change.newSize;
if isempty(steps) && (numericClass(v.class) || strcmp(v.class,'char'))
    clear x y
    assignBlock(name,v,base,b,replacement);
    return
end
if istable(y) || istimetable(y)
    fields = replacement{1};
    for j=1:numel(fields)
        y.(fields{j})(b.rows,1) = replacement{j+2};
    end
else
    y(b.idx{:}) = replacement;
end
if isempty(steps), x = y; else, x = subsasgn(x,steps,y); end
assignin('base',name,x);
end

function tokens = splitBlock(text,literal)
if (~literal && isempty(text)) || numel(text)>10000
    error('Winc:Paste','粘贴内容不能为空或超过 10000 个字符。')
end
text = regexprep(text,'\r\n?','\n');
if ~isempty(text) && text(end)==newline, text(end)=[]; end
if isempty(text), lines = {''}; else, lines = regexp(text,'\n','split'); end
if numel(lines)>4096, error('Winc:Paste','一次最多粘贴 4096 个单元格。'); end
for i=1:numel(lines)
    % With literal TSV, empty strings and surrounding spaces are data.
    if literal
        if isempty(lines{i}), parts = {''}; else, parts = regexp(lines{i},'\t','split'); end
    elseif contains(lines{i},char(9))
        parts = strtrim(regexp(lines{i},'\t','split'));
    else
        parts = regexp(strtrim(lines{i}),'\s+','split');
    end
    if ~literal && (isempty(parts) || any(cellfun(@isempty,parts)))
        error('Winc:Paste','粘贴区域中不能有空行或空单元格。')
    end
    if i==1
        if numel(parts)*numel(lines)>4096
            error('Winc:Paste','一次最多粘贴 4096 个单元格。')
        end
        tokens = cell(numel(lines),numel(parts));
    elseif numel(parts)~=size(tokens,2)
        error('Winc:Paste','粘贴区域各行的列数必须一致。')
    end
    tokens(i,:) = parts;
end
end
