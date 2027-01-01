%% 基础矩阵
A = reshape(1:12, 3, 4);
x = linspace(0, 2*pi, 101);
y = sin(x);
peak = max(y);
disp('Winc MATLAB OK');
disp('矩阵 A 的第一行');
disp(A(1,:));

%% 表格与嵌套数据
T = table(["甲";"乙";"丙"],[86;92;95], 'VariableNames',{'Group','Score'});
data = struct('sensor',struct('raw',A,'unit',"mV"), 'time',x);
C = {A, '你好'; T, data};
cube = reshape(1:60, 3, 4, 5);
disp(T);
