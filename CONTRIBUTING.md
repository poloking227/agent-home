# 参与贡献

欢迎提 issue 和 PR。这份文档写给想给 Agent Home 提交代码的人。

## 开始之前

- **改动较大时先开 issue**：新功能、改界面布局、改数据格式或 `window.agentHome` 接口，先说明想怎么做，免得写完才发现方向不合适。修 bug 和改文案可以直接提 PR。
- 环境要求、安装和运行的命令见 [README](README.md#开发)。
- 代码怎么分包、依赖方向和跨平台的要求见 [packages/CLAUDE.md](packages/CLAUDE.md)。它也是给 coding agent 看的规则，用 agent 写代码时会自动读到。

## 提交 PR

1. Fork 仓库并 clone 到本地，然后从本仓库的 `dev` 拉分支。**不要从 `main` 拉**：`main` 是发版用的，会比 `dev` 旧。GitHub 在 fork 时默认只复制 `main`，所以要先添加本仓库：

   ```bash
   git remote add upstream https://github.com/poloking227/agent-home.git
   ```

   ```bash
   git fetch upstream
   ```

   ```bash
   git switch -c fix/codex-path --no-track upstream/dev
   ```

2. 写代码。改 core 或聊天状态的逻辑时带上测试，写法见 [packages/CLAUDE.md](packages/CLAUDE.md#测试)。
3. 提交前跑一遍检查：

   ```bash
   pnpm typecheck
   ```

   ```bash
   pnpm test
   ```

   ```bash
   pnpm build
   ```

4. Commit 和 PR 标题按[提交规范](docs/COMMIT_CONVENTION.md)写，分支名也在里面。
5. 开 PR，**目标分支选 `dev`**。GitHub 默认选的是 `main`，要手动改；选错了可以在 PR 页面点 Edit 改过来，不用重开。

PR 里写清楚改了什么、怎么验证的、有什么没验证。改了界面的附上截图。

第一次提 PR 时，自动检查要等维护者批准才会运行。检查通过后由维护者合并。

## 测试时注意

- 用环境变量 `AGENT_HOME_DIR` 换一个数据目录，免得动到自己平时用的 `~/.agent-home`。
- 和真实的 agent 对话会消耗你自己的用量。

## 许可证

提交代码即表示你同意以本项目的 [MIT 许可证](LICENSE)发布它。引入别人的代码或素材时，写明来源并保留原来的许可证。
