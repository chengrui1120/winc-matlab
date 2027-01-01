function out = wm_figure(req)
%WM_FIGURE Open a local FIG after the client has confirmed it is trusted.
% FIG files may execute embedded code. MATLAB owns every opened window.
if ~isfield(req,'op') || ~strcmp(req.op,'figNative')
    error('Winc:FigureOp','未知图窗操作。')
end
if ~isfield(req,'file'), error('Winc:File','请选择本机 FIG 文件。'); end
file = req.file;
if isstring(file) && isscalar(file), file = char(file); end
if ~ischar(file) || ~isrow(file) || isempty(regexp(file,'^[A-Za-z]:[\\/]','once')) || ...
        ~isempty(regexp(file(3:end),'[\x00-\x1f:*?"<>|]','once'))
    error('Winc:File','必须选择本机文件的完整路径。')
end
[~,base,ext] = fileparts(file);
if isempty(base) || ~strcmpi(ext,'.fig') || ~isfile(file)
    error('Winc:File','请选择已有的本机 .fig 文件。')
end
opened = openfig(file,'new','visible');
drawnow
count = nnz(isgraphics(opened,'figure'));
if count==0, error('Winc:NoFigure','未能打开图窗。'); end
out = struct('count',count,'message',sprintf('已在 MATLAB 中打开 %d 个图窗。',count));
end
