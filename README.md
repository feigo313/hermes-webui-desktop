# Hermes WebUI Desktop

Hermes WebUI 的 Electron 桌面客户端，为 [hermes-web-ui](https://github.com/EKKOLearnAI/hermes-web-ui) 提供原生桌面体验。

> 原项目地址：https://github.com/EKKOLearnAI/hermes-web-ui
> 官网：https://ekkolearnai.com

## 功能特性

- 内置 hermes-web-ui 服务端，开箱即用
- 系统托盘常驻，支持快速操作（重启服务/网关、检查更新）
- 自动检测并下载 WebUI 更新
- 支持 Hermes 网关管理（需安装 hermes-agent）
- 中文界面

## 下载

前往 [Releases](https://github.com/feigo313/hermes-webui-desktop/releases) 页面下载：

- **Hermes WebUI Setup 1.0.0.exe** — NSIS 安装版（推荐）
- **Hermes WebUI Portable.exe** — 便携版，免安装直接运行

## 系统要求

- Windows 10/11 (x64)
- Node.js（安装 hermes-agent 时会自动安装）

## 开发

`ash
# 安装依赖
npm install

# 开发模式运行
npm run dev

# 构建
npm run build

# 打包 Windows 安装包
npm run package
`

## 技术栈

- Electron 33
- electron-vite 4
- TypeScript 5.8
- 内置 hermes-web-ui 服务端

## 项目结构

`
src/
  main/
    index.ts           # 主进程入口，窗口管理、托盘菜单
    hermes-server.ts   # WebUI 服务端管理（启动/停止/重启）
    hermes-gateway.ts  # Hermes 网关管理
    updater.ts         # 自动更新检查
  preload/
    index.ts           # 预加载脚本，IPC 通信桥接
  renderer/
    index.html         # 加载界面
resources/
  web-ui/              # 内置 hermes-web-ui 服务端
  icon.ico             # 应用图标
`

## 许可证

MIT