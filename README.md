# MATLAB 工作台 · Winc

在 Winc 左侧编写 MATLAB 脚本，右上查看工作区和 MAT 文件，右下直接输入命令。脚本、选区、`%%` 分节和命令行共用一个 MATLAB 会话。图形在 MATLAB 原生窗口中打开。

[下载最新版本](https://github.com/chengrui1120/winc-matlab/releases/latest) · [使用说明](plugins/matlab/README.md) · [更新日志](plugins/matlab/CHANGELOG.md)

## 安装

1. 准备 Windows、Winc 0.4.0 或更高版本，以及已授权的 MATLAB。将 64 位 **Node.js 26.9.0 或更高版本**加入 PATH。表格快捷键和草稿加密依赖 `node:ffi`，该模块从 [26.1.0](https://nodejs.org/en/blog/release/v26.1.0) 引入，从 [26.9.0](https://nodejs.org/en/blog/release/v26.9.0) 默认启用。
2. 在 Winc 的 **设置 → 插件 → 添加插件** 中导入 `winc-matlab-<版本>.zip`。文件名带 `windows-x64` 或 `windows-arm64` 的 ZIP 只含启动器，由 Winc 自动下载和校验。
3. 核对权限后启用插件。打开 [示例脚本](examples/winc_demo.m)，按 **Ctrl+Alt+F5** 运行。若未找到 MATLAB，请在插件设置中指定 `matlab.exe`。

曾使用 `local.matlab` 测试版的用户，请先保存待写入的 MAT 文件并停用测试版。发布版 `cr.winc-matlab` 使用独立的设置和草稿目录。

启用「中断时保留工作区」后仍显示批处理模式，可能是 Windows PowerShell 默认执行策略阻止了 `engine.ps1`。请参阅[运行与中断](plugins/matlab/README.md#运行与中断)。

## 常用操作

| 目标 | 操作 |
| --- | --- |
| 运行选区或当前分节 | Ctrl+Alt+F9 或 Ctrl+Alt+F6 |
| 浏览嵌套数据 | 单击变量或字段，双击 cell 元素。点路径中的上级返回，点当前层刷新 |
| 连续编辑 MAT | 双击单元格输入，按 Enter 或点击别处提交。跨变量修改后按 Ctrl+S 统一写回 |
| 复制、粘贴、撤销、重做 | 拖选表格范围，使用 Ctrl+C、Ctrl+V、Ctrl+Z、Ctrl+Y |
| 使用命令行 | 在 `>>` 后输入，Enter 执行，Shift+Enter 换行，↑ 和 ↓ 查看历史 |

只打开可信的脚本、MAT 和 FIG 文件。插件通过本机回环地址与 MATLAB 通信，支持在项目目录外读写文件。请先了解[权限、备份和数据存储](plugins/matlab/README.md#数据与许可)。已在 Windows x64 验证，ARM64 启动器尚未在真机验证。

## 从源码构建

在 Windows 上安装 Go、Node.js、Winc 和 [wp](https://github.com/Niox1337/wp)，在仓库根目录运行以下命令。

```powershell
node --test
matlab -wait -batch "addpath('tests'); test_missing_class"
wp build plugins/matlab
wp check plugins/matlab
wp test plugins/matlab
winc plugin check plugins/matlab
```

启动器 [main.go](plugins/matlab/main.go) 连接 Winc 和本机 Node.js，实际插件入口为 [main.cjs](plugins/matlab/main.cjs)。[构建工作流](.github/workflows/launcher.yml) 从同一份源码交叉编译两种 Windows 架构的启动器。`wp release` 将构建产物打包并记录大小和 SHA-256。`winc plugin pack` 生成供用户导入的完整插件 ZIP。

## 许可

本社区插件采用 [MIT 许可](LICENSE)，由 chengrui1120 维护。MATLAB 需要单独安装和授权。本项目与 MathWorks 和 Winc 官方团队无隶属关系。
