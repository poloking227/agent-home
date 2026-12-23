# Commit 规范

Agent Home 遵循 [Conventional Commits 1.0.0](https://www.conventionalcommits.org/zh-hans/v1.0.0/) 规范。统一的提交格式便于阅读历史、自动生成 CHANGELOG 和发版说明，以及按类型筛选提交。

## 格式

```
<type>(<scope>): <subject>

<body>

<footer>
```

- 第一行（header）**必填**，其余可选。
- header、body、footer 之间各空一行。
- header 不超过 **72 个字符**。

### 示例

```
feat(acp): 接入 Claude Code 的 ACP 适配器

通过 stdio 启动 ACP 适配器进程，把 session/update 通知转换成统一的
AgentEvent（message_delta、tool_call、permission_request）推给界面。
暂不支持会话恢复，后续单独实现。

Closes #12
```

## type（必填）

| type       | 说明                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `feat`     | 新功能                                                               |
| `fix`      | 修复 bug                                                             |
| `docs`     | 仅文档变更（README、docs/、注释）                                    |
| `style`    | 不影响逻辑的格式调整（空格、缩进、分号等）                           |
| `refactor` | 重构，既不是新功能也不是修 bug                                       |
| `perf`     | 性能优化（如长对话渲染、流式消息合并）                               |
| `test`     | 新增或修改测试                                                       |
| `build`    | 构建、打包或依赖变更（electron-vite、electron-builder、pnpm workspace、tsconfig） |
| `ci`       | CI 配置变更（GitHub Actions 的 macOS / Windows 构建等）              |
| `chore`    | 其他不修改源码和测试的杂项（.gitignore、脚本等）                     |
| `revert`   | 回滚之前的提交                                                       |

> `style` 指代码格式，**不是** UI 样式。调整 Tailwind 类名、界面样式属于 `feat` 或 `fix`。

## scope（推荐）

表示影响范围，使用小写。前三个对应 `packages/` 下的子包，其余是跨包的功能模块：

| scope      | 范围                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `core`     | `packages/core`：主进程里的 agent 管理、会话、存储                   |
| `ui`       | `packages/ui`：React 界面、组件、状态管理                            |
| `desktop`  | `packages/desktop`：Electron 主进程、窗口、菜单、托盘、preload       |
| `ipc`      | 主进程与界面之间的通信约定（preload 暴露的 `window.agentHome` 及其实现） |
| `acp`      | ACP 协议客户端与各 agent 的接入（Claude Code、Codex、Gemini CLI 等） |
| `session`  | 会话生命周期、会话恢复、历史记录存储                                 |
| `release`  | 打包、代码签名、macOS 公证、自动更新                                 |
| `deps`     | 依赖升级                                                             |
| `docs`     | 项目文档                                                             |

scope 也可以写到更细的模块，例如 `feat(chat-input): ...`、`fix(permission-dialog): ...`。变更跨多个范围时可省略 scope。

只影响某一个平台时，在 subject 里写明平台，例如 `fix(desktop): 修复 Windows 下找不到 .cmd 形式的 agent 命令`。

## subject（必填）

- 用中文或英文均可，**同一仓库内保持一致**（本项目推荐中文）。
- 简明描述**做了什么**，而不是怎么做的。
- 英文使用祈使句、小写开头（`add`，而不是 `Added` / `Adds`）。
- 结尾不加句号。

| ✅ 推荐                                               | ❌ 不推荐        |
| ---------------------------------------------------- | --------------- |
| `fix(core): 修复从 Dock 启动时检测不到 claude 命令`   | `fix: 修bug`    |
| `feat(ui): 工具调用卡片支持折叠长输出`                | `update`        |
| `refactor(acp): 拆分事件转换逻辑到独立模块`           | `改了一些东西。` |
| `build(release): 增加 macOS arm64 与 x64 双架构打包`  | `打包`          |

## body（可选）

- 说明**为什么**改，以及和之前行为的差异。
- 涉及某个 agent 或平台的特殊行为时，写清楚是哪个 agent、哪个版本、哪个系统。
- 每行建议不超过 100 个字符。
- 改动较小、subject 已说清楚时可以省略。

## footer（可选）

### 关联 Issue

```
Closes #12
Refs #34, #35
```

### 破坏性变更（Breaking Change）

以下变更不兼容旧版本时，**必须**标注：

- `window.agentHome` 桥接接口（IPC 约定）
- 统一事件模型 `AgentEvent` 的字段或类型
- 本地会话存储的数据结构（升级后旧会话无法读取）
- 用户配置文件的格式

两种写法任选其一，也可以同时使用：

```
feat(ipc)!: prompt 改为返回消息 id

BREAKING CHANGE: window.agentHome.prompt() 的返回值从 void 改为 { messageId }，
界面层需同步修改调用方。
```

- 在 type/scope 后加 `!`
- footer 写 `BREAKING CHANGE: <说明>`（必须大写）

### 回滚

```
revert: feat(acp): 接入 Claude Code 的 ACP 适配器

This reverts commit 1a2b3c4.
```

## 提交粒度

- **一个提交只做一件事**：不要把新功能、重构和格式化混在一起。
- 修改 IPC 约定时，core 的实现、preload 和 ui 的调用方放在**同一个提交**里，保证每个提交都能正常运行。
- 新增原生依赖（如 better-sqlite3、node-pty）时，依赖、构建配置和用到它的代码放在同一个提交里。
- `pnpm-lock.yaml` 和对应的 `package.json` 变更一起提交，不要单独提交 lockfile。
- 不提交无法运行、无法通过 `pnpm typecheck` 的中间状态（在个人分支上用 fixup 整理后再合并）。

## 分支与合并

有三个长期分支，代码按 `dev` → `test` → `main` 的顺序往上合并：

| 分支 | 用途 | 代码从哪来 |
| ---- | ---- | ---------- |
| `dev` | 日常开发 | 功能分支的 PR |
| `test` | 发版前测试 | `dev` |
| `main` | 发版，每个版本打一个 tag，例如 `v0.2.0` | `test` |

- **开发**：从最新的 `dev` 拉分支，PR 开到 `dev`。
- **测试时发现 bug**：同样从 `dev` 拉分支修，合并到 `dev` 后再合并到 `test`。不直接在 `test` 上改，否则 `dev` 里没有这个修复。
- **已发布的版本有紧急 bug**：从 `main` 拉 `hotfix/` 开头的分支，合并到 `main` 后，马上再把 `main` 合并到 `test` 和 `dev`。只有这种情况不按上面的顺序走。
- **都通过 PR 合并**，不直接推送到这三个分支。
- **只用普通合并（Create a merge commit）**，不用 squash 和 rebase。它们会生成新的提交，三个分支的历史对不上，以后每次合并都容易冲突。
- **PR 标题**也须符合本规范。长期分支之间的 PR 写成 `chore: 把 dev 合并到 test`。
- **不要删除长期分支**：把 `dev` 合并到 `test` 后，GitHub 也会显示 Delete branch 按钮，不要点。

### 分支名

用 `<type>/<简短的英文说明>`，例如 `feat/sessions`、`fix/codex-path`。type 用上面表格里的，紧急修复用 `hotfix`。

不能用 `dev/`、`test/`、`main/` 开头：git 不允许 `test` 和 `test/xxx` 同时存在。只改测试的分支用 `chore/`，例如 `chore/session-tests`。

## 工具（可选）

可以用 commitlint + husky 在本地提交时自动校验格式。在仓库根目录安装：

```bash
pnpm add -w -D @commitlint/cli @commitlint/config-conventional husky
```

```bash
pnpm exec husky init
```

在仓库根目录创建 `commitlint.config.mjs`（根 `package.json` 不是 ESM 包，所以用 `.mjs` 后缀）：

```js
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      1,
      'always',
      ['core', 'ui', 'desktop', 'ipc', 'acp', 'session', 'release', 'deps', 'docs'],
    ],
    'subject-case': [0], // 允许中文 subject
    'header-max-length': [2, 'always', 72],
  },
};
```

然后把 `.husky/commit-msg` 的内容设为：

```bash
pnpm exec commitlint --edit "$1"
```
