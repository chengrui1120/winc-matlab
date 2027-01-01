function value = input(prompt,mode)
% Only the plugin's private MATLAB session adds this directory to its path.
if ~isappdata(groot,'WincMatlabSocket')
    if nargin==1, value=builtin('input',prompt); else, value=builtin('input',prompt,mode); end
    return
end
narginchk(1,2)
if ~isappdata(groot,'WincMatlabRunning') || ~getappdata(groot,'WincMatlabRunning')
    error('Winc:Input','请在 Winc 运行的脚本或命令中使用 input。')
end
literal = nargin==2;
if literal && ~((ischar(mode) || (isstring(mode) && isscalar(mode))) && strcmpi(mode,'s'))
    error('Winc:Mode','input 的第二个参数必须是 ''s''。')
end
if isstring(prompt) && isscalar(prompt), prompt=char(prompt); end
if ~ischar(prompt) || (~isempty(prompt) && ~isrow(prompt))
    error('Winc:Prompt','输入提示应为单行字符向量或字符串标量。')
end
socket=getappdata(groot,'WincMatlabSocket');
msg=struct('event','input','prompt',prompt(1:min(end,2000)),'literal',literal);
while true
    write(socket,[unicode2native(jsonencode(msg),'UTF-8') uint8(10)],'uint8');
    n=0;
    while n==0
        drawnow limitrate
        head=read(socket,4,'uint8');
        assert(numel(head)==4,'Winc:Disconnect','输入连接已断开。');
        n=double(typecast(uint8(head),'uint32'));
    end
    assert(n<=4*1024*1024,'Winc:Limit','输入超长。')
    bytes=read(socket,n,'uint8');
    assert(numel(bytes)==n,'Winc:Disconnect','输入连接已断开。')
    res=jsondecode(native2unicode(uint8(bytes),'UTF-8'));
    if ~strcmp(res.op,'answer') || res.cancel
        error('Winc:Interrupted','输入已取消。')
    end
    if literal, value=res.text; return; end
    if isempty(strtrim(res.text)), value=[]; return; end
    try
        value=evalin('caller',res.text);
        return
    catch err
        if strcmp(err.identifier,'Winc:Interrupted'), rethrow(err); end
        disp(err.message)
    end
end
end
