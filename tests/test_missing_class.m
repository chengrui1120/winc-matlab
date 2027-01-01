function test_missing_class
% In a fresh Windows MATLAB: matlab -wait -batch "addpath('tests'); test_missing_class"
assert(ispc && batchStartupOptionUsed && isempty(evalin('base','whos')), ...
    'This test needs a dedicated Windows MATLAB -batch session.');
assert(isempty(which('WincRegressionMissingValue')) && isempty(which('WincRegressionWarningValue')), ...
    'Fixture name already in use.');
folder = tempname;
mkdir(folder);
initialPath = path;
cleanup = onCleanup(@()release(folder,initialPath)); %#ok<NASGU>
addpath(fullfile(fileparts(fileparts(mfilename('fullpath'))),'plugins','matlab','matlab'));
writeClass(folder);
writeWarningClass(folder);
addpath(folder);
files = {fullfile(folder,'v7.mat'),fullfile(folder,'v73.mat')};
makeFixture(files{1},'-v7');
makeFixture(files{2},'-v7.3');
hideClass(folder);

% Exercise valid edits in the same files while the class is absent. Re-load
% with its definition restored to detect silent conversion of the objects.
for k = 1:numel(files)
    file = files{k};
    before = readBytes(file);
    healthyEdits(file);
    assert(isequal(readBytes(file),before));
end
addpath(folder);
for k = 1:numel(files), verifySaved(files{k}); end
warningEdits([files{1} '.warn.mat'],'-v7');
warningEdits([files{2} '.warn.mat'],'-v7.3');
saveWarnings([files{1} '.write.mat'],'-v7');
saveWarnings([files{2} '.write.mat'],'-v7.3');
saveAsWarnings(folder);
hideClass(folder);
for k = 1:numel(files)
    file = files{k};
    before = readBytes(file);
    rejectedEdits(file);
    assert(isempty(evalin('base','whos')), 'Failed imports must leave the workspace empty.');
    healthyImports(file);
    assert(isequal(readBytes(file),before));
end
disp('PASS Level 5 and v7.3 missing classes, isolated edits, protected imports and intact objects');
end

function writeClass(folder)
fid = fopen(fullfile(folder,'WincRegressionMissingValue.m'),'wt');
assert(fid>=0);
cleanup = onCleanup(@()fclose(fid)); %#ok<NASGU>
fprintf(fid,'classdef WincRegressionMissingValue\nproperties\nMarker\nend\nend\n');
end

function hideClass(folder)
rmpath(folder);
clear WincRegressionMissingValue WincRegressionWarningValue
assert(isempty(which('WincRegressionMissingValue')));
end

function writeWarningClass(folder)
fid = fopen(fullfile(folder,'WincRegressionWarningValue.m'),'wt');
assert(fid>=0);
cleanup = onCleanup(@()fclose(fid)); %#ok<NASGU>
fprintf(fid,'%s\n','classdef WincRegressionWarningValue','properties','Marker = 7002','WarnOnLoad = true','end',...
    'methods','function obj = saveobj(obj)',...
    'if ~obj.WarnOnLoad && isappdata(groot,''WincTestWarnOnSave'')',...
    'warning(''WincTest:DataLoss'',''Synthetic object changed during saving.'')',...
    'obj.Marker = 0;','end','end','end',...
    'methods (Static)','function obj = loadobj(obj)',...
    'if ~obj.WarnOnLoad, return; end',...
    'warning(''WincTest:DataLoss'',''Synthetic object changed during loading.'')',...
    'obj.Marker = 0;','end','end','end');
end

function warningEdits(file,version)
settings = warning;
[message,id] = lastwarn;
cleanup = onCleanup(@()restoreWarnings(settings,message,id)); %#ok<NASGU>
wrapped = struct('payload',WincRegressionWarningValue,'data',int16(6));
good = int16([1 2;3 4]);
save(file,'wrapped','good',version);
before = readBytes(file);
% The definition is available and the type survives load. The warning is
% the only signal that loadobj changed the object's data.
warning('on','WincTest:DataLoss');
lastwarn('','');
[~,loaded] = evalc('load(file,''-mat'',''wrapped'')');
[~,observed] = lastwarn;
assert(strcmp(observed,'WincTest:DataLoss') && isa(loaded.wrapped.payload,'WincRegressionWarningValue'));
assert(loaded.wrapped.payload.Marker==0 && wrapped.payload.Marker==7002);
for state = {'off','on'}
    warning(state{1},'WincTest:DataLoss');
    lastwarn('Earlier caller warning','WincTest:Earlier');
    checkAccess(file,struct('name','wrapped','path','.data','text','42'));
    assert(isequal(readBytes(file),before));
end
fprintf('PASS %s loadobj warning, original bytes and caller warning state\n',version);
end

function saveWarnings(file,version)
settings = warning;
[message,id] = lastwarn;
cleanup = onCleanup(@()restoreWarnings(settings,message,id)); %#ok<NASGU>
wrapped = struct('payload',WincRegressionWarningValue,'data',int16(6));
wrapped.payload.WarnOnLoad = false;
good = int16(1);
save(file,'wrapped','good',version);
before = readBytes(file);
edit = struct('name','wrapped','path','.data','text','42');
req = edit;
req.file = file;
req.op = 'fileValidate';
wm_data(req);
assert(~isappdata(groot,'WincTestWarnOnSave'));
setappdata(groot,'WincTestWarnOnSave',true);
guard = onCleanup(@()rmappdata(groot,'WincTestWarnOnSave'));
% Only the private copy may be changed. A warning must fail the whole
% request so that the host never publishes even the earlier valid edit.
req.target = [file '.private.mat'];
req.op = 'filePaste';
batch = struct('op','fileBatch','file',file,'target',req.target,...
    'edits',{{struct('name','good','text','2'),edit}});
for state = {'on','off'}
    warning(state{1},'WincTest:DataLoss');
    for action = {req,batch}
        copyfile(file,req.target);
        lastwarn('Earlier caller warning','WincTest:Earlier');
        mustReject(action{1},{'Winc:UnsafeSave'});
        assert(isequal(readBytes(file),before));
    end
end
clear guard
copyfile(file,req.target);
wm_data(batch);
saved = load(req.target,'-mat');
assert(saved.wrapped.data==42 && saved.wrapped.payload.Marker==7002 && saved.good==2);
fprintf('PASS %s saveobj warnings block replacement and a healthy retry preserves objects\n',version);
end

function saveAsWarnings(folder)
settings = warning;
[message,id] = lastwarn;
cleanup = onCleanup(@()restoreWarnings(settings,message,id)); %#ok<NASGU>
value = WincRegressionWarningValue;
value.WarnOnLoad = false;
assignin('base','wrapped',{uint32(8),value});
assignin('base','otherValue',int16(9));
workspaceGuard = onCleanup(@()evalin('base','clear wrapped otherValue')); %#ok<NASGU>
destination = fullfile(folder,'save as');
mkdir(destination);
file = fullfile(destination,'written.mat');
single = struct('op','save','file',file,'name','wrapped');
all = rmfield(single,'name');
setappdata(groot,'WincTestWarnOnSave',true);
guard = onCleanup(@()rmappdata(groot,'WincTestWarnOnSave'));
warning('off','WincTest:DataLoss');
lastwarn('Earlier caller warning','WincTest:Earlier');
mustReject(single,{'Winc:UnsafeSave'});
mustReject(all,{'Winc:UnsafeSave'});
assert(isempty(dir(fullfile(destination,'*.mat'))),'A failed save exposed a partial file.');
clear guard
wm_data(all);
before = readBytes(file);
saved = load(file,'-mat');
assert(saved.wrapped{2}.Marker==7002 && isequal(saved.otherValue,int16(9)));
mustReject(single,{'Winc:Exists'});
assert(isequal(readBytes(file),before));
disp('PASS save-as rejects warnings for a single variable or workspace, retries and refuses overwrite');
end

function restoreWarnings(settings,message,id)
warning(settings);
lastwarn(message,id);
end

function makeFixture(file,version)
obj = WincRegressionMissingValue;
obj.Marker = uint32(7001);
good = int16([1 2;3 4]);
plain = {[],int16(6)};
wrapped.box = {struct('payload',obj)};
wrapped.data = good;
slots = {good,struct('payload',obj)};
% No top-level object in this file. Loading a missing class nested in a
% container can produce [] without a warning, even with all warnings on.
save(file,'wrapped','slots','good','plain',version);
save([file '.direct.mat'],'obj','good',version);
save([file '.clean.mat'],'plain',version);
end

function healthyEdits(file)
page = wm_data(struct('op','page','file',file,'name','good'));
assert(strcmp(page.class,'int16') && strcmp(page.raw{2}{1},'3'));
check = struct('op','fileValidate','file',file,'name','good','row',2,'col',1,'text','-15');
wm_data(check);
target = [file '.paste.mat'];
copyfile(file,target);
check.op = 'filePaste';
check.target = target;
wm_data(check);
target = [file '.batch.mat'];
copyfile(file,target);
edits = {struct('name','good','row',2,'col',1,'text','-15'),...
    struct('name','good','row',1,'col',2,'text','28')};
wm_data(struct('op','fileBatch','file',file,'target',target,'edits',{edits}));
% A genuine empty cell in an otherwise ordinary file must remain editable.
clean = [file '.clean.mat'];
target = [file '.clean-copy.mat'];
copyfile(clean,target);
edits = {struct('name','plain','row',1,'col',1,'text','81'),...
         struct('name','plain','row',1,'col',2,'text','42')};
wm_data(struct('op','fileBatch','file',clean,'target',target,'edits',{edits}));
plain = load(target,'-mat','plain');
assert(isequal(plain.plain,{81,int16(42)}) && isa(plain.plain{2},'int16'));
end

function verifySaved(file)
original = load(file,'-mat');
assert(isa(original.wrapped.box{1}.payload,'WincRegressionMissingValue'));
assert(isa(original.slots{2}.payload,'WincRegressionMissingValue'));
assert(original.wrapped.box{1}.payload.Marker==7001 && original.slots{2}.payload.Marker==7001);
expected = original;
expected.good(2,1) = -15;
pasted = load([file '.paste.mat'],'-mat');
assert(isequaln(pasted,expected) && isa(pasted.good,'int16'));
expected.good(1,2) = 28;
batch = load([file '.batch.mat'],'-mat');
assert(isequaln(batch,expected) && isa(batch.good,'int16'));
end

function healthyImports(file)
% Loading a selected matrix must not import the other variables in its file.
wm_data(struct('op','load','file',file,'name','good'));
copied = wm_data(struct('op','duplicate','file',file,'name','good'));
assert(strcmp(copied.name,'good_1') && numel(evalin('base','whos'))==2);
for name = {'good','good_1'}
    value = evalin('base',name{1});
    assert(isa(value,'int16') && isequal(value,int16([1 2;3 4])));
    wm_data(struct('op','clear','name',name{1}));
end
end

function rejectedEdits(file)
% Edits to a regular sibling are unsafe: a whole-variable rewrite could
% replace an unrelated class instance with the placeholder returned by load.
checkAccess(file,struct('name','wrapped','path','.data','text','8'));
checkAccess(file,struct('name','slots','path','{1}','text','9'));
mustReject(struct('op','load','file',file));
direct = [file '.direct.mat'];
before = readBytes(direct);
checkAccess(direct,struct('name','obj','text','9'));
assert(isequal(readBytes(direct),before));
end

function checkAccess(file,edit)
target = [file '.reject.mat'];
copyfile(file,target);
before = readBytes(target);
req = edit;
req.file = file;
% A direct, unknown class can be shown as read-only metadata. A container
% must never offer a missing object as an editable blank cell.
if ~strcmp(edit.name,'obj')
    mustReject(struct('op','page','file',file,'name',edit.name));
    req.op = 'range';
    mustReject(req);
end
for op = {'load','duplicate'}
    mustReject(struct('op',op{1},'file',file,'name',edit.name));
end
req.op = 'fileValidate';
mustReject(req);
req.op = 'filePaste';
req.target = target;
mustReject(req);
assert(isequal(readBytes(target),before));
mustReject(struct('op','fileBatch','file',file,'target',target,'edits',{{edit}}));
assert(isequal(readBytes(target),before));
% An earlier valid edit on the private copy may succeed. The entire batch
% must still fail before the host can publish the copy.
safe = struct('name','good','text','23');
mustReject(struct('op','fileBatch','file',file,'target',target,'edits',{{safe,edit}}));
end

function mustReject(req,expected)
if nargin<2, expected = {'Winc:UnsafeLoad'}; end
if strcmp(req.op,'fileBatch'), name = req.edits{end}.name;
elseif isfield(req,'name'), name = req.name;
else, name = '*';
end
% An unknown top-level class can be rejected from metadata alone, before
% attempting load. For nested objects, a generic read-only error won't do.
if strcmp(name,'obj') && startsWith(req.op,'file')
    expected{end+1} = 'Winc:ReadOnly';
end
[~,base] = fileparts(req.file);
settings = warning;
[previous,previousID] = lastwarn;
try
    % Capture expected warnings without muting them or changing lastwarn.
    evalc('wm_data(req);');
catch err
    [message,id] = lastwarn;
    assert(any(strcmp(err.identifier,expected)), ...
        '%s %s/%s returned unexpected %s. %s',req.op,base,name,err.identifier,err.message);
    assert(strcmp(message,previous) && strcmp(id,previousID),'%s changed lastwarn.',req.op);
    assert(isequal(settings,warning),'%s changed warning settings.',req.op);
    return
end
error('Test:UnsafeLoad','%s accepted unsafe data inside %s/%s.',req.op,base,name);
end

function data = readBytes(file)
fid = fopen(file,'rb');
assert(fid>=0);
cleanup = onCleanup(@()fclose(fid)); %#ok<NASGU>
data = fread(fid,inf,'*uint8');
end

function release(folder,initialPath)
path(initialPath);
rmdir(folder,'s');
end
