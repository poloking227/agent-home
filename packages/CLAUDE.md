# packages/ 开发说明

Agent Home 的源码都在这里，是一个 pnpm workspace，分为三个子包。统一使用 TypeScript，配置继承根目录的 [tsconfig.base.json](../tsconfig.base.json)。

## 子包职责

| 包 | 运行环境 | 职责 |
| -- | -------- | ---- |
| [`@agent-home/core`](core) | Node（Electron 主进程） | agent 检测与进程管理、会话、ACP 适配、本地存储 |
| [`@agent-home/ui`](ui) | 浏览器（Electron 渲染进程） | React 界面、组件、样式 |
| [`@agent-home/desktop`](desktop) | Electron | 主进程入口、窗口、preload 桥接、渲染进程入口、打包配置 |

界面通过 `window.agentHome` 创建会话、发消息，并接收 `SessionEvent`。在普通浏览器里单独预览 ui 时没有这个对象，只能看界面，不能对话。

## 依赖方向

```
desktop ──▶ core
   │
   └──────▶ ui ──▶ core（只允许 import type）
```

- **core 不依赖 Electron**：不要在 core 里 `import 'electron'`。core 要能脱离 Electron 单独运行（例如以后作为本地服务给浏览器访问）。Electron 相关的事（窗口、对话框、IPC 注册）放在 desktop 的主进程里。
- **ui 不依赖 Node 和 Electron**：ui 运行在沙箱化的渲染进程里，不能用 `fs`、`child_process`、`electron`。需要系统能力时，通过 preload 暴露的 `window.agentHome` 调用。
- **ui 只能从 core 引入类型**：用 `import type { ... } from '@agent-home/core'`，不要引入 core 的运行时代码。
- core 和 ui 都不能反过来依赖 desktop。

## 进程与安全模型

- `BrowserWindow` 保持 `contextIsolation: true`、`sandbox: true`，不开启 `nodeIntegration`。
- 渲染进程和主进程之间**只**通过 preload 里的 `contextBridge.exposeInMainWorld('agentHome', ...)` 通信，不要把 `ipcRenderer` 直接暴露给页面。
- 经过 IPC 的参数和返回值必须可序列化（普通对象、数组、字符串、数字），不能传函数、类实例或 Node 对象。
- 外部链接用 `shell.openExternal` 在系统浏览器打开（主进程里已经通过 `setWindowOpenHandler` 处理）。
- 不要放宽 [index.html](desktop/src/renderer/index.html) 里的 Content-Security-Policy，除非有明确理由，并在提交说明里写清楚。

## 新增一个 IPC 方法

`window.agentHome` 是 core、desktop、ui 三方共享的约定，要一起改，并放在**同一个提交**里：

1. 在 core 里实现功能，并更新 `window.agentHome` 的类型 `AgentHomeApi`，在 [core/src/api.ts](core/src/api.ts)。
2. 在 [desktop/src/main](desktop/src/main) 里用 `ipcMain.handle` 注册，调用 core。
3. 在 [desktop/src/preload/index.ts](desktop/src/preload/index.ts) 里用 `ipcRenderer.invoke` 暴露对应方法。
4. 在 ui 里调用。

接口不兼容的改动要按[提交规范](../docs/COMMIT_CONVENTION.md)标注 `BREAKING CHANGE`。

## 依赖管理

所有命令都在仓库根目录执行，用 `--filter` 指定子包：

```bash
pnpm --filter @agent-home/ui add <包名>
```

```bash
pnpm --filter @agent-home/desktop add -D <包名>
```

- **desktop 的 npm 依赖默认都放 `devDependencies`**：electron-vite 会把它们打包进产物，最终安装包里不带 node_modules。
- **原生模块例外**（如 better-sqlite3、node-pty）：放进 desktop 的 `dependencies`，需要针对 Electron 重新编译，并在 [electron.vite.config.ts](desktop/electron.vite.config.ts) 里确认它没有被打包进去。
- 包之间互相引用用 `workspace:*`。
- 需要运行安装脚本的新依赖，要加到根目录 [pnpm-workspace.yaml](../pnpm-workspace.yaml) 的 `allowBuilds` 里。

## TypeScript 约定

- 开启了 `strict` 和 `noUncheckedIndexedAccess`：数组下标和 Record 取值的类型都可能是 `undefined`，要显式处理。
- 开启了 `verbatimModuleSyntax`：只用作类型的导入必须写成 `import type`。
- 开启了 `noUnusedLocals` / `noUnusedParameters`：不留未使用的变量和参数。
- 注释用 `/** */`，写代码本身看不出来的信息：谁产生、谁使用、容易用错的地方。
- 代码注释用中文（配置文件里的也是），其余一律用英文：界面文案、日志、报错、脚本输出。注释里提到界面上的字时，写它实际显示的英文。
- core 和 ui 直接以源码（`src/index.ts`）被引用，不单独编译，所以不需要写 build 脚本。

## 跨平台（macOS + Windows）

- 路径一律用 `node:path` 的 `join`、`delimiter`，不要手写 `/` 或 `:`。
- 从 Dock 或 Finder 启动的 macOS 应用拿不到用户 shell 的 PATH，查找 `claude`、`codex` 等命令前要先读取登录 shell 的 PATH。
- Windows 上 npm 全局命令是 `.cmd` 文件，启动时要单独处理（例如 `spawn` 时用 `shell: true`，或者直接解析出真实路径）。
- 不要依赖只在某个平台存在的命令，比如 `which`、`grep`。
- 平台相关的 UI 用 `process.platform` 判断，比如 macOS 的标题栏拖拽区和红绿灯按钮的留白。

## 界面

- 配色、字号、圆角、间距按[界面设计规范](../docs/DESIGN.md)，不要自己另定数值。
- 样式用 Tailwind CSS v4，入口是 [ui/src/styles.css](ui/src/styles.css)。ui 包在渲染进程根目录之外，所以靠 `@source` 指令扫描类名，新增目录不用额外配置。
- macOS 隐藏了标题栏：窗口顶部需要保留拖拽区（`[-webkit-app-region:drag]`），可点击的元素不要放在拖拽区里。

## 测试

用 Node 自带的 `node:test`，放在各子包的 `test/` 目录里，文件名是 `*.test.ts`。每个 PR 都会在 [CI](../.github/workflows/ci.yml) 里跑一遍，Windows 上也跑。

- **改 core 或 [chatState.ts](ui/src/chat/chatState.ts) 的逻辑时，带上测试**；修 bug 时，先写一个能重现它的测试。React 组件和 agent 进程目前没有测试，要用 `pnpm dev` 看。
- 读写文件的测试用 [helpers.ts](core/test/helpers.ts) 里的 `createWorkspace`，它给每个测试单独的临时目录。不要碰用户的 `~/.agent-home`，也不要启动真实的 agent。
- 路径用 `path.join`、`path.resolve` 拼，不要写死 `/`，否则在 Windows 上会失败。
- Node 直接运行 TypeScript 源码，所以被测试的文件里，除了 `import type`，引入别的文件都要写 `.ts` 后缀；也不能用 `enum`、构造函数参数属性这类要编译才能运行的语法。
- IPC 频道名在 `ipcMain.handle` 和 `ipcRenderer.invoke` 里直接写成字符串，[测试](desktop/test/ipcChannels.test.mts)靠它核对两边是否一致。它只核对名字，参数和返回值的类型仍要自己对。

## 改完后验证

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm build
```

涉及窗口或界面的改动，再跑开发模式看一下实际效果：

```bash
pnpm dev
```

用真实的 Codex 测试会消耗用户的用量，所以：

- 模型固定用 `gpt-6.2-sol`，推理强度用 `low`。在测试里指定，不要改用户的 `~/.codex/config.toml`：写一个包装脚本执行 `codex -c model=gpt-6.2-sol -c model_reasoning_effort=low "$@"`，用环境变量 `CODEX_PATH` 指向它。
- 界面状态、出错处理这类不依赖模型的，用模拟数据测；真实的只跑必要的一次。
- 用 `AGENT_HOME_DIR` 指向临时目录，不要动用户的 `~/.agent-home`。

提交前阅读[提交规范](../docs/COMMIT_CONVENTION.md)，scope 用 `core`、`ui`、`desktop` 或对应的功能模块。
