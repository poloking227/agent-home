# Hutling

一个桌面 App，把本地的 coding agent 接进来，在统一的窗口里聊天。现在支持 Codex 和 Antigravity，以后会接入 Claude Code 等更多的。

agent-home 是它的开发代号，仓库、包名和代码里用的是这个名字。

技术栈：Electron + React + TypeScript，pnpm workspace。

## 目录结构

```
packages/
├─ core/     # 运行在 Electron 主进程（Node）：agent 管理、会话、ACP 适配
├─ ui/       # React 界面
└─ desktop/  # Electron 壳：主进程、preload、打包配置
```

## 开发

需要 Node 22.18+。第一次使用先启用 corepack（会按 package.json 里固定的版本提供 pnpm）：

```bash
corepack enable
pnpm install
pnpm exec install-electron   # 下载 Electron，第一次安装和升级 Electron 后需要
pnpm dev          # 开发模式，热更新
pnpm typecheck    # 类型检查
pnpm test         # 运行测试
pnpm build        # 构建到 packages/desktop/out
pnpm dist:mac     # 打包 macOS（.dmg）
pnpm dist:win     # 打包 Windows（.exe 安装包）
```

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。代码从 `dev` 分支拉，PR 也开到 `dev`；`main` 是发版用的。

## 许可证

[MIT](LICENSE)。agent 的图标和名称是各自公司的商标，不在这个许可范围内，图标来源见 [packages/ui/src/assets/agents](packages/ui/src/assets/agents)。
