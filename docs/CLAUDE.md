# docs/ 目录说明

这里放 Agent Home 的项目文档：开发规范、架构设计、接口约定等给开发者看的内容。面向用户的使用说明写在根目录 [README.md](../README.md)。

## 文档索引

| 文件 | 内容 |
| ---- | ---- |
| [COMMIT_CONVENTION.md](COMMIT_CONVENTION.md) | Commit 与 PR 标题规范：type、scope、提交粒度、commitlint 配置 |
| [PRODUCT.md](PRODUCT.md) | 产品结构：项目、资产、Bot、会话的关系和规则 |
| [DESIGN.md](DESIGN.md) | 界面设计规范：配色、文字、圆角、间距、状态颜色 |
| [design/index.html](design/index.html) | 全部界面的设计稿：颜色和文字、组件、每个画面，用浏览器打开，可以操作。不引用外部资源 |

新增、重命名或删除文档时，同步更新这张表。

## 写作规范

- **语言**：用中文写正文；代码、命令、文件路径、包名、协议名（ACP、IPC）保持英文原样。
- **文件名**：全大写加下划线，例如 `ARCHITECTURE.md`、`IPC_API.md`。本文件 `CLAUDE.md` 例外。
- **结构**：开头一两句话说明这份文档讲什么、给谁看；然后用二级、三级标题分节，不要超过三级。
- **表格**：列举类信息（如 type、scope、接口字段）优先用表格。
- **代码块**：都要标注语言，例如 `bash`、`ts`、`json`。shell 命令一条一个代码块，不带 `$` 提示符。
- **链接**：引用仓库里的文件用相对路径，例如 `[core](../packages/core)`。
- **示例**：用本项目的真实场景，比如 Claude Code、Codex、`window.agentHome`，不要用和项目无关的通用例子。

## 与代码保持同步

文档描述的是当前代码的真实状态。改动以下内容时，要在**同一个提交**里更新对应文档：

- 子包划分或目录结构：更新 `packages/` 相关的说明，以及 [COMMIT_CONVENTION.md](COMMIT_CONVENTION.md) 里的 scope 表和 commitlint 的 `scope-enum`
- `window.agentHome` 桥接接口、`AgentEvent` 事件模型
- 本地会话存储结构、用户配置文件格式
- 开发、构建、打包命令（同时检查根目录 README）
- 界面的样子：更新 [design/index.html](design/index.html) 里对应的组件和画面。设计稿都画在这一个文件里，不另建文件；新画面怎么加，写在文件开头的注释里

还没实现的设计写进文档时，要明确标注"计划中"，不要写得像已经实现了一样。

## 提交

只改文档的提交用 `docs` 类型，scope 写 `docs`，例如：

```
docs(docs): 补充 IPC 接口说明
```

完整规范见 [COMMIT_CONVENTION.md](COMMIT_CONVENTION.md)。
