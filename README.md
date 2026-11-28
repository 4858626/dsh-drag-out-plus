# 拖出增强版 · dsh-drag-out-plus

把 DeepSeek Harness 对话末尾的**交付卡片**直接拖进微信、Word、资源管理器或模拟器，落地的是磁盘上的真实文件。

这是 `dsh-drag-out` 的增强分支，重点解决原生拖拽按钮长期显示「准备中…」的问题。

![拖出增强版](docs/hero.png)

## 它改了什么

- **卡片出现即预热**：组件挂载、宿主就绪、窗口获得焦点都会触发缓存；
- **模块级缓存**：按卡片的 actionUrl 缓存拖拽句柄，卡片重新挂载也不会重新准备；
- **双通道并行**：路径 prepare 与字节 prepare 同时启动，谁先成功用谁；
- **就绪提示**：缓存完成后按钮出现绿色圆点，悬停显示「已准备好，可直接拖出」；
- **原生优先**：原生句柄就绪时使用 `dshDesktop.fileDrag`，只有原生不可用才用 HTML5 兜底；
- **失败可见**：通道失败时按钮提示会显示具体错误，不再只有「准备中」。

![工作方式](docs/how-it-works.png)

## 安装

从 Git 安装：

```powershell
dsh plugin add github:4858626/dsh-drag-out-plus
```

安装后**完全退出 DSH 再启动**，客户端 bundle 不会热加载。

本地安装：

```json
// <profile>/package.json
"dependencies": { "dsh-drag-out-plus": "file:<本地目录>" },
"dsh": { "profile": { "bundles": ["...", "dsh-drag-out-plus"] } }
```

## 使用

1. 让 DSH 在对话末尾交付文件；
2. 鼠标放到「⠿ 拖出」上，等绿色圆点；
3. 按住按钮拖到微信 / Word / 资源管理器 / 模拟器。

绿色圆点表示缓存已完成，正常拖拽不需要再等「准备中」。

## 已知限制

- 原生拖拽依赖 DSH 桌面壳的 `dshDesktop.fileDrag`；
- Electron 主进程 `prepare` 仍会做一次 sha256 和 `getFileIcon`，首次准备可能较慢；本插件通过提前缓存降低等待；
- 部分目标程序不接受 HTML5 File 拖拽，此时应使用原生通道或「打开所在文件夹」。

## 来源

基于 [RDYRD/dsh-drag-out](https://github.com/RDYRD/dsh-drag-out) 修改，MIT License。
