# CLAUDE.md

Hutling（开发代号 agent-home，仓库、包名和代码里用的是代号）是一个桌面 App（macOS + Windows），把本地的 coding agent（Claude Code、Codex、Gemini CLI 等）接进来，在统一的窗口里聊天。技术栈：Electron + React + TypeScript，pnpm workspace。

本文件是全仓库通用的规则。更具体的规则写在子目录的 CLAUDE.md 里，在那个目录下工作时会一起生效：

| 文件 | 适用范围 |
| ---- | -------- |
| [packages/CLAUDE.md](packages/CLAUDE.md) | 写代码：子包职责、依赖方向、IPC、跨平台、验证方式 |
| [docs/CLAUDE.md](docs/CLAUDE.md) | 写文档：文档索引、写作规范、文档与代码同步 |

## 常用命令

都在仓库根目录执行。pnpm 由 corepack 提供，第一次使用先运行 `corepack enable`。

```bash
pnpm install
```

```bash
pnpm dev
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm build
```

## 提交规范

提交代码前，先阅读 [docs/COMMIT_CONVENTION.md](docs/COMMIT_CONVENTION.md)，commit message、scope、提交粒度都按其中的规范执行。PR 标题同样遵循该规范。

## 人与 agent 协同写代码

### 动手之前

- **先读再改**：先读相关目录的 CLAUDE.md 和要改的代码，再动手。不确定的 API、库的用法要查源码或文档确认，不要凭印象编造。
- **需求不清楚就问**：目标、范围或验收标准不明确时，先提问，不要自己猜一个方向做下去。
- **大改动先给方案**：涉及多个子包、改动 IPC 约定或数据结构、预计改动较大时，先说明打算怎么做，等人确认后再写代码。
- **人已经做的决定不要反复推翻**：有不同意见可以说一次并讲清理由，最终由人决定。

### 改动范围

- **只做被要求的事**：顺手发现的问题（bug、可以重构的地方）先告诉人，不要直接改。
- **不动别人的代码**：不删除、不覆盖人写的代码或文件，除非人明确要求。需要大段改动人写的代码时，先确认。
- **改动保持小而聚焦**：一次改动只解决一个问题，方便人审查。
- **以下改动必须先征得同意**：
  - 新增或升级依赖
  - 修改构建、打包、CI 配置
  - 放宽安全设置（CSP、`sandbox`、`contextIsolation`）
  - 删除文件、修改 git 历史

### 验证与汇报

- **说"完成"之前先验证**：至少跑通 `pnpm typecheck`、`pnpm test` 和 `pnpm build`；涉及界面的改动，用 `pnpm dev` 实际看一下。
- **如实汇报**：说清楚改了什么、为什么改、验证了什么、**没验证什么**。测试或构建失败就贴出报错，不要说"应该没问题"。
- **说明遗留问题**：没做完的部分、已知的限制、需要人后续处理的事，都要明确列出来。

### Git

- **方案确认后，agent 可以在功能分支上自行 commit、push 和开 PR**，不用逐次询问；方案确认之前，或者不在功能分支上时，不提交、不推送。
- **agent 不合并 PR**，合并由人来做。
- **代码按 `dev` → `test` → `main` 的顺序合并**：`dev` 是日常开发，`test` 是发版前测试，`main` 是发版。完整流程见[分支与合并](docs/COMMIT_CONVENTION.md#分支与合并)。
- 功能分支从最新的 `origin/dev` 拉，PR 开到 `dev`（`gh pr create --base dev`）。不直接在 `dev`、`test`、`main` 上提交。
- 把 `dev` 合并到 `test`、把 `test` 合并到 `main` 的 PR，人要求时才开。
- 禁止 `git push --force` 到 `dev`、`test`、`main`，禁止改写已推送的历史。
- 不提交密钥、token、`.env` 等敏感文件。

## CLAUDE.md 要持续进化

CLAUDE.md 不是写完就不管的文档，要随项目一起更新。它写得越准，agent 犯同样错误的次数就越少。

### 什么时候更新

- 人纠正了 agent 的做法，而且这条纠正以后还会用到
- 团队定下了新的约定（命名、目录结构、技术选型）
- 架构或目录结构变了，原来的规则已经不对
- 踩到了不明显的坑，下次还可能再踩（写进下面的"经验记录"）

### 怎么更新

- **agent 提议，人确认**：agent 发现该更新时，先说明要加或改哪条规则，人同意后再改。人明确要求时直接改。
- **写在最具体的那一层**：全仓库通用的写在根目录，只和代码有关的写在 `packages/CLAUDE.md`，只和文档有关的写在 `docs/CLAUDE.md`。某个子包需要专门的规则时，可以在该子包下新建 CLAUDE.md。
- **写成可执行的规则**：用"做什么 / 不做什么"的句式，不明显的规则附上原因。
- **删掉过时的内容**：规则失效了就删掉或改掉，不要只往上加。
- **不重复其他文档**：其他文档里已经写过的内容，这里放链接，不要再抄一遍。
- **保持精简**：根目录 CLAUDE.md 每次对话都会被读到，只放最重要的内容。

### 提交

单独修改 CLAUDE.md 时，用 `docs` 类型，在 subject 里写明改了哪条规则，例如：

```
docs: CLAUDE.md 补充依赖升级需先征得同意
```

### 经验记录

不明显、但下次还可能踩到的坑，记在这里。已经过时的条目要删除。

- pnpm 12 不再读取 `.npmrc` 里的 `node-linker` 这类配置，workspace 级设置写在 [pnpm-workspace.yaml](pnpm-workspace.yaml) 里（如 `nodeLinker`、`allowBuilds`）。
- 根目录 `package.json` 的脚本内部调用的是 `pnpm` 命令，没执行过 `corepack enable` 时会报 `pnpm: command not found`。
