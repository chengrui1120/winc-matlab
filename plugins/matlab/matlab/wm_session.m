function wm_session(action)
% The batch fallback runs the original loop. For Engine, only dispatch is
% cancellable. Frame reads and the final reply cannot be interrupted.
home = fileparts(mfilename('fullpath'));
if nargin==0 || strcmp(action,'open')
    addpath(home);
    % The process belongs only to this plugin. Do not change MATLAB's saved path.
    previous = warning('off','MATLAB:dispatcher:nameConflict');
    addpath(fullfile(home,'compat'),'-begin');
    warning(previous);
    services = {@wm_data,@wm_figure,@wm_ui};
    socket = tcpclient("127.0.0.1",str2double(getenv('WINC_ML_PORT')),"Timeout",60);
    token = getenv('WINC_ML_NONCE');
    setenv('WINC_ML_NONCE','');
    setenv('WINC_ML_PORT','');
    setappdata(groot,'WincMatlabSocket',socket);
    setappdata(groot,'WincMatlabServices',services);
    send(socket,struct('hello',token,'release',version('-release'),'pid',feature('getpid')));
    if nargin>0, return; end
    while true
        drawnow limitrate
        req = receive(socket);
        if isempty(req), continue; end
        if strcmp(req.op,'exit'), return; end
        reply(socket,dispatch(req,home,services{:}));
    end
end

% Keep handles outside the base workspace across clear all and cancellation.
socket = getappdata(groot,'WincMatlabSocket');
services = getappdata(groot,'WincMatlabServices');
switch action
    case 'one'
        req = receive(socket);
        reply(socket,dispatch(req,home,services{:}));
    case 'fetch'
        setappdata(groot,'WincMatlabRequest',receive(socket));
    case 'execute'
        req = getappdata(groot,'WincMatlabRequest');
        setappdata(groot,'WincMatlabReply',dispatch(req,home,services{:}));
    case {'finish','interrupted'}
        if strcmp(action,'interrupted')
            diary off
            out = struct('ok',false,'code','INTERRUPTED','error','执行已中断，工作区已保留。','cwd',pwd);
        else
            out = getappdata(groot,'WincMatlabReply');
        end
        rmappdata(groot,'WincMatlabRequest');
        if isappdata(groot,'WincMatlabReply'), rmappdata(groot,'WincMatlabReply'); end
        reply(socket,out);
    case 'idle'
        drawnow limitrate
end
end

function req = receive(socket)
header = read(socket,4,'uint8');
assert(numel(header)==4,'MATLAB connection closed');
len = double(typecast(uint8(header),'uint32'));
if len==0, req = []; return; end
assert(len<=64*1024*1024,'Request too large');
bytes = read(socket,len,'uint8');
assert(numel(bytes)==len,'Incomplete MATLAB request');
req = jsondecode(native2unicode(uint8(bytes),'UTF-8'));
end

function out = dispatch(req,home,data,graph,ui)
out = struct('ok',true);
try
    if isfield(req,'nativeFigures')
        set(groot,'DefaultFigureVisible',matlab.lang.OnOffSwitchState(req.nativeFigures));
    end
    if isfield(req,'diaryPath'), diary(req.diaryPath); end
    if strcmp(req.op,'run')
        assert(isfile(req.file) && endsWith(req.file,'.m','IgnoreCase',true),'找不到本地 .m 文件。');
        % run('name.m') actually runs name.p if both files exist. Check
        % before cd, so declining a conflict also leaves pwd untouched.
        if isfile([req.file(1:end-1) 'p'])
            error('Winc:ScriptConflict','同目录有同名 .p 文件，MATLAB 会优先执行它。已停止运行，请核对文件或运行选区。')
        end
    end
    if ismember(req.op,{'run','eval'})
        setappdata(groot,'WincMatlabRunning',true);
        guard=onCleanup(@()setappdata(groot,'WincMatlabRunning',false)); %#ok<NASGU>
        % Even an older client may attach cwd to a list request. Never let
        % that put project files ahead of MATLAB functions during startup.
        if isfield(req,'cwd') && ~isempty(req.cwd)
            cd(req.cwd);
        end
    end
    switch req.op
        case 'run'
            cmd = sprintf('run(''%s'')',strrep(req.file,'''',''''''));
            evalin('base',cmd);
        case 'eval'
            evalin('base',req.code);
        case 'figNative'
            out.result = graph(req);
        case {'glyphs','gridCopy','gridPaste'}
            out.result = ui(req);
        otherwise
            out.result = data(req);
    end
    drawnow
catch err
    out.ok = false;
    if strcmp(err.identifier,'Winc:Interrupted'), out.code='INTERRUPTED'; end
    if any(strcmp(err.identifier,{'Winc:UnsafeLoad','Winc:UnsafeSave','Winc:ScriptConflict'}))
        out.error = err.message;
    else
        out.error = getReport(err,'extended','hyperlinks','off');
    end
    for frame = err.stack'
        if ~isempty(frame.file) && ~startsWith(frame.file,[matlabroot filesep]) && ~startsWith(frame.file,[home filesep])
            out.location = struct('path',frame.file,'line',frame.line);
            break
        end
    end
end
if isfield(req,'diaryPath'), diary off; end
out.cwd = pwd;
end

function reply(socket,out)
try
    send(socket,out);
catch err
    send(socket,struct('ok',false,'error',err.message));
end
end

function send(socket,value)
write(socket,[unicode2native(jsonencode(value),'UTF-8') uint8(10)],'uint8');
end
