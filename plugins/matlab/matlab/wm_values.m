function out = wm_values(op,x,tokens)
%WM_VALUES Parse literal grid cells without evaluating MATLAB expressions.
% x supplies the storage type and any categorical or temporal metadata.
cls = class(x);
switch op
    case 'supported'
        out = ismember(cls,{'double','single','logical','int8','int16','int32','int64',...
            'uint8','uint16','uint32','uint64','char','string','categorical',...
            'datetime','duration','calendarDuration'});
    case 'text'
        out = ismember(cls,{'char','string','categorical','datetime','duration','calendarDuration'}) ...
            || (isnumeric(x) && ~isreal(x));
    case 'raw'
        out = raw(x);
    case 'parse'
        if ~iscell(tokens) || ~ismatrix(tokens) || isempty(tokens) || ...
                ~all(cellfun(@(t)ischar(t) && (isempty(t) || isrow(t)),tokens),'all')
            error('Winc:Value','请输入矩形文本区域。')
        end
        out = parseBlock(x,tokens);
    otherwise
        error('Winc:Value','不支持的数值操作。')
end
end

function values = parseBlock(x,tokens)
cls = class(x);
if isnumeric(x) || islogical(x)
    tokens = strtrim(tokens);
    if islogical(x)
        tokens(strcmpi(tokens,'true')) = {'1'};
        tokens(strcmpi(tokens,'false')) = {'0'};
    end
    if isreal(x)
        values = parseValues(tokens,cls);
    else
        [re,im] = cellfun(@complexParts,tokens,'UniformOutput',false);
        values = complex(parseValues(re,cls),parseValues(im,cls));
    end
    return
end
if ischar(x)
    if any(cellfun(@numel,tokens)~=1,'all')
        error('Winc:Value','字符矩阵每个单元格只能写入一个字符。')
    end
    values = reshape([tokens{:}],size(tokens));
    return
end
if isstring(x)
    values = string(tokens);
    values(strcmp(tokens,'<missing>')) = missing;
    % A literal "<missing>" must remain distinct from the missing value.
    escaped = ~cellfun('isempty',regexp(tokens,'^\\+<missing>$','once'));
    values(escaped) = extractAfter(values(escaped),1);
    return
end
% Start from x to keep the declared category set, order, time zone and format.
if isscalar(x), values = repmat(x,size(tokens));
else, values = reshape(x,size(tokens));
end
switch cls
    case 'categorical'
        known = categories(x);
        for k=1:numel(tokens)
            key = tokens{k};
            if any(strcmp(key,known))
                values(k) = key;
            elseif strcmp(key,'<undefined>')
                values(k) = missing;
            else
                error('Winc:Value','分类值不在原有类别中。')
            end
        end
    case {'datetime','duration','calendarDuration'}
        for k=1:numel(tokens)
            token = strtrim(tokens{k});
            if isempty(token), error('Winc:Value','时间值不能为空。'); end
            if isdatetime(x)
                values(k) = parseDate(token,x);
            else
                values(k) = parseInterval(token,iscalendarduration(x));
            end
        end
    otherwise
        error('Winc:Value','无法直接编辑此类型。')
end
end

function [re,im] = complexParts(token)
% The sign on an exponent is part of its coefficient, not a separator.
re = token;
im = '0';
if isempty(token) || ~any(token(end)=='ijIJ'), return; end
body = strtrim(token(1:end-1));
signs = regexp(body,'(?<![eE])[+-]');
signs(signs==1) = [];
if isempty(signs)
    re = '0';
    im = body;
else
    p = signs(1);
    re = strtrim(body(1:p-1));
    im = [body(p) strtrim(body(p+1:end))];
end
if isempty(im) || any(strcmp(im,{'+','-'})), im = [im '1']; end
end

function text = raw(v)
if ischar(v) && (isempty(v) || isrow(v)), text = v; return; end
if ~isscalar(v), error('Winc:Value','请复制单个数值或一行文字。'); end
if isnumeric(v) || islogical(v)
    v = full(v);
    text = numberText(real(v));
    if ~isreal(v)
        im = numberText(imag(v));
        if ~startsWith(im,'-'), im = ['+' im]; end
        text = [text im 'i'];
    end
elseif isstring(v)
    if ismissing(v), text = '<missing>'; else, text = char(v); end
    if ~ismissing(v) && ~isempty(regexp(text,'^\\*<missing>$','once'))
        text = ['\' text];
    end
elseif iscategorical(v)
    if isundefined(v), text = '<undefined>'; else, text = char(v); end
elseif isdatetime(v)
    if isnat(v), text = 'NaT'; return; end
    % Format fractional milliseconds separately. Formatting a datetime to
    % nanoseconds alone can truncate digits. An offset disambiguates DST.
    base = dateshift(v,'start','second');
    text = char(base,'yyyy-MM-dd HH:mm:ss');
    ms = milliseconds(v-base);
    if ms~=0
        fraction = sprintf('%013.9f',ms);
        if str2double(fraction)~=ms, fraction = sprintf('%022.18f',ms); end
        fraction = strrep(fraction,'.','');
        text = [text '.' regexprep(fraction,'0+$','')];
    end
    if ~isempty(v.TimeZone), text = [text ' ' char(base,'XXX')]; end
elseif isduration(v)
    text = intervalText(v);
elseif iscalendarduration(v)
    if ismissing(v), text = 'NaN'; return; end
    [m,d,t] = split(v,{'months','days','time'});
    text = sprintf('%dmo %dd %s',m,d,intervalText(t));
else
    error('Winc:Value','无法复制此类型。')
end
end

function text = numberText(v)
if islogical(v), text = sprintf('%d',v);
elseif isinteger(v), text = char(string(v));
elseif isa(v,'single'), text = sprintf('%.9g',v);
else, text = sprintf('%.17g',v);
end
end

function value = parseDate(token,original)
zone = original.TimeZone;
if strcmpi(token,'NaT'), value = NaT('TimeZone',zone); return; end
parts = regexp(token,['^(?<base>\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d)' ...
    '(?<frac>\.\d+)?\s*(?<offset>Z|[+-]\d\d:\d\d)?$'],'names','once');
if ~isempty(parts)
    fmt = 'yyyy-MM-dd HH:mm:ss';
    base = strrep(parts.base,'T',' ');
    if ~isempty(parts.offset)
        if isempty(zone), error('Winc:Value','无时区的日期不能包含时区偏移。'); end
        fmt = [fmt ' XXX'];
        base = [base ' ' parts.offset];
    end
    value = datetime(base,'InputFormat',fmt,'TimeZone',zone);
    if ~isempty(parts.frac)
        digits = [parts.frac(2:end) '000'];
        value = value + milliseconds(str2double([digits(1:3) '.' digits(4:end)]));
    end
else
    try
        value = datetime(token,'InputFormat',original.Format,'TimeZone',zone);
    catch
        value = datetime(token,'TimeZone',zone);
    end
end
end

function text = intervalText(v)
if ismissing(v), text = 'NaN';
elseif seconds(seconds(v))==v, text = [numberText(seconds(v)) 's'];
else, text = [numberText(milliseconds(v)) 'ms'];
end
end

function value = parseInterval(token,calendar)
% Clock notation, plain seconds or explicit units. Keep calendar months
% and days separate from elapsed time (one calendar day may span DST).
if strcmpi(token,'NaN')
    if calendar, value = calendarDuration(NaN,NaN,NaN); else, value = seconds(NaN); end
    return
end
parts = regexp(token,'^([+-]?\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$','tokens','once');
months = 0; days = 0;
if ~isempty(parts)
    time = duration(abs(str2double(parts{1})),str2double(parts{2}),str2double(parts{3}));
    if token(1)=='-', time = -time; end
else
    pattern = '[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?|inf)';
    if ~isempty(regexpi(token,['^' pattern '$'],'once')), token = [token 's']; end
    time = seconds(0);
    for part = regexp(token,'\s+','split')
        pair = regexpi(part{1},['^(' pattern ')(mo|ms|[ywdhms])$'],'tokens','once');
        if isempty(pair), error('Winc:Value','请输入时长，如 01:02:03 或 90s。'); end
        n = parseValues(pair(1),'double');
        unit = lower(pair{2});
        if any(strcmp(unit,{'y','mo','w','d'})) && ...
                (~calendar || ~isfinite(n) || fix(n)~=n)
            error('Winc:Value','日历单位仅支持整数年、月、周或日。')
        end
        switch unit
            case 'y', months = months+12*n;
            case 'mo', months = months+n;
            case 'w', days = days+7*n;
            case 'd', days = days+n;
            case 'h', time = time+hours(n);
            case 'm', time = time+minutes(n);
            case 's', time = time+seconds(n);
            case 'ms', time = time+milliseconds(n);
        end
    end
end
if calendar, value = calmonths(months)+caldays(days)+time;
else, value = time;
end
end

function values = parseValues(tokens,cls)
pattern = '^[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?|inf|nan)$';
match = regexpi(tokens,pattern,'once');
if any(cellfun(@isempty,match),'all')
    error('Winc:Value','请输入实数、NaN 或 Inf，不能输入表达式。')
end
if ismember(cls,{'double','single'})
    values = cast(str2double(tokens),cls);
    for k = find(~isfinite(values(:)))'
        if isempty(regexpi(tokens{k},'^[+-]?(inf|nan)$','once'))
            error('Winc:Value','输入值超出数据类型的范围。')
        end
    end
    return
end
values = zeros(size(tokens),cls);
for k=1:numel(tokens)
    values(k) = parseInteger(tokens{k},cls);
end
end

function value = parseInteger(text,cls)
% Normalize integral decimal/exponent notation without first rounding to
% double. This also preserves the full range of int64 and uint64 values.
negative = text(1)=='-';
if negative || text(1)=='+', text(1)=[]; end
if any(strcmpi(text,{'inf','nan'})), error('Winc:Value','整数和逻辑值不支持 Inf 或 NaN。'); end
shift = 0;
e = find(text=='e' | text=='E',1);
if ~isempty(e)
    shift = str2double(text(e+1:end));
    text = text(1:e-1);
end
dot = find(text=='.',1);
if ~isempty(dot)
    shift = shift-(numel(text)-dot);
    text(dot) = [];
end
digits = regexprep(text,'^0+','');
if isempty(digits), value = cast(0,cls); return; end
mantissa = regexprep(digits,'0+$','');
shift = shift+numel(digits)-numel(mantissa);
if shift<0 || shift+numel(mantissa)>20
    error('Winc:Value','输入值不是该类型可精确表示的整数。')
end
number = [mantissa repmat('0',1,shift)];
if negative, number = ['-' number]; end
if strcmp(cls,'logical')
    if ~strcmp(number,'1'), error('Winc:Value','逻辑值仅支持 0 或 1。'); end
    value = true;
    return
end
if startsWith(cls,'u'), format = '%lu'; else, format = '%ld'; end
value = cast(sscanf(number,format,1),cls);
if isempty(value) || ~strcmp(char(string(value)),number)
    error('Winc:Value','输入值不是该类型可精确表示的整数。')
end
end
