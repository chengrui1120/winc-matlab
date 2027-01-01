function out = wm_ui(req)
%WM_UI Windows-only grid services. Glyphs never access the clipboard.
switch textArg(req,'op')
    case 'glyphs'
        out = atlas(textArg(req,'chars'));
    case 'gridCopy'
        text = textArg(req,'text');
        if isempty(text) || numel(text)>1000000
            error('Winc:Copy','复制内容不能为空或超过 1000000 个字符。')
        end
        NET.addAssembly('System.Windows.Forms');
        System.Windows.Forms.Clipboard.SetText(text);
        out = struct('message','已复制选区。');
    case 'gridPaste'
        % Only the explicit paste action reaches this branch. Never echo
        % clipboard contents or evaluate clipboard text as MATLAB code.
        NET.addAssembly('System.Windows.Forms');
        text = char(System.Windows.Forms.Clipboard.GetText());
        if isempty(text) || numel(text)>10000
            error('Winc:Paste','粘贴内容不能为空或超过 10000 个字符。')
        end
        if isfield(req,'preview') && isequal(req.preview,true)
            out = struct('text',text);
            return
        end
        req.op = 'paste';
        req.text = text;
        out = wm_data(req);
    otherwise
        error('Winc:UI','未知的表格操作。')
end
end

function text = textArg(req,key)
text = req.(key);
if isstring(text) && isscalar(text), text = char(text); end
if ~ischar(text) || (~isempty(text) && ~isrow(text))
    error('Winc:Arg','%s 需要文本。',key)
end
end

function out = atlas(chars)
n = numel(chars);
codes = double(chars);
if n>512 || any(codes>=55296 & codes<=57343)
    error('Winc:Glyphs','一次最多绘制 512 个 BMP 字符。')
end
out.data = '';
out.widths = {};
if n==0, return; end
NET.addAssembly('System.Drawing');
% Draw at twice logical resolution. Leave an 8-pixel guard band on all
% four sides so that negative bearings and descenders are not clipped.
cols = min(32,n);
w = 48*cols;
h = 56*ceil(n/cols);
fmt = System.Drawing.Imaging.PixelFormat.Format32bppArgb;
bitmap = System.Drawing.Bitmap(int32(w),int32(h),fmt);
cleanup = onCleanup(@()bitmap.Dispose()); %#ok<NASGU>
wide = (codes>=11904 & codes<=55203) | (codes>=63744 & codes<=64255) | ...
    (codes>=65040 & codes<=65376) | (codes>=65504 & codes<=65510);
paint(bitmap,chars,wide,cols);
ink = readInk(bitmap,w,h,fmt);
widths = 16+16*double(wide);
tiles = zeros(32,40,n,'uint8');
for i=1:n
    x = mod(i-1,cols)*48;
    y = floor((i-1)/cols)*56;
    % The first MATLAB dimension is x, so linear indexing emits a full
    % scan line before advancing to the next y or to the next glyph.
    tile = ink(x+(1:48),y+(1:56));
    [xx,yy] = find(tile);
    if isempty(xx), continue; end
    left = min([9,min(xx)]);
    top = min(9,min(yy));
    left = max(left,max(xx)-31);
    top = max(top,max(yy)-39);
    tiles(:,:,i) = tile(left+(0:31),top+(0:39));
    widths(i) = max(widths(i),max(xx)-left+1);
end
out.data = char(matlab.net.base64encode(tiles(:)));
out.widths = num2cell(widths); % JSON array even for a single glyph.
end

function paint(bitmap,chars,wide,cols)
unit = System.Drawing.GraphicsUnit.Pixel;
latin = System.Drawing.Font('Consolas',single(26),unit);
cleanLatin = onCleanup(@()latin.Dispose()); %#ok<NASGU>
cjk = System.Drawing.Font('Microsoft YaHei UI',single(26),unit);
cleanCjk = onCleanup(@()cjk.Dispose()); %#ok<NASGU>
format = System.Drawing.StringFormat.GenericTypographic;
cleanFormat = onCleanup(@()format.Dispose()); %#ok<NASGU>
format.LineAlignment = System.Drawing.StringAlignment.Center;
graphics = System.Drawing.Graphics.FromImage(bitmap);
cleanGraphics = onCleanup(@()graphics.Dispose()); %#ok<NASGU>
graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
graphics.Clear(System.Drawing.Color.Black);
brush = System.Drawing.Brushes.White;
for i=1:numel(chars)
    if wide(i), font = cjk; else, font = latin; end
    x = mod(i-1,cols)*48 + 8;
    y = floor((i-1)/cols)*56;
    rect = System.Drawing.RectangleF(single(x),single(y),single(40),single(56));
    graphics.DrawString(chars(i),font,brush,rect,format);
end
end

function ink = readInk(bitmap,w,h,fmt)
% A single bulk transfer avoids per-pixel calls across the .NET boundary.
rect = System.Drawing.Rectangle(int32(0),int32(0),int32(w),int32(h));
bits = bitmap.LockBits(rect,System.Drawing.Imaging.ImageLockMode.ReadOnly,fmt);
cleanup = onCleanup(@()bitmap.UnlockBits(bits)); %#ok<NASGU>
count = int32(4*w*h);
buffer = NET.createArray('System.Byte',count);
System.Runtime.InteropServices.Marshal.Copy(bits.Scan0,buffer,int32(0),count);
pixels = uint8(buffer);
% AntiAliasGridFit writes equal RGB values on an opaque black background.
ink = reshape(pixels(1:4:end),w,h);
end
