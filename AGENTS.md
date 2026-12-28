# BangumiPlan 协作指南

BangumiPlan 是用 TypeScript 编写的 VS Code 扩展，用 `.bp` 文件记录动画/媒体观看计划，提供语法高亮、悬浮提示、BGM 链接、条目时间操作和 Bangumi 收藏同步。

## 核心文件

- `src/core/parser.ts`：条目解析、片段定位、BGM 链接扫描、当前时间格式化。
- `src/extension.ts`：扩展入口，注册 VS Code provider 和 code action，调用 `parser.ts`。
- `src/core/plan.ts`：解析整个 `.bp` 文件并重新生成内容，条目行的解析调用 `parser.ts`。
- `src/core/sync.ts`：比较本地条目和 Bangumi 收藏，列出要做的更改；不联网。
- `src/core/bangumiApi.ts`：访问 Bangumi 接口。
- `src/syncCommand.ts`：同步命令、访问令牌保存、确认界面和写入。
- `syntaxes/bangumiplan.tmLanguage.json`：TextMate 语法高亮。
- `language-configuration.json`：语言括号和自动闭合配置。
- `*.test.ts`：自动测试，放在被测源码旁边，例如 `src/core/parser.test.ts` 测试 `src/core/parser.ts`。
- `scripts/bundle.mjs`：用 esbuild 把扩展打包成 `dist/extension.js`。
- `test/samples/*.bp`：手动查看语法高亮用的样例文件，自动测试不读取。

## BangumiPlan 格式

```text
正在看:
    动画:
        [512190]琉璃的宝石 √√√√√√√ (进度说明)
        [524707]作品名 <2024-12-15> (完成日期)
```

- 状态标题：0 个空格，例如 `正在看:`。
- 分类：4 个空格，例如 `    动画:`。
- 条目：8 个空格，例如 `        [123]作品名`。
- 条目格式：`[bgmId]标题 进度标记(说明) <日期>(说明)`。
- 进度标记支持：`√☑✅✓✔🗸`。
- 另一种进度格式：`[正在观看 详情]`。

## 必守规则

- `src/core/` 不能导入 `vscode`，这样测试不用启动 VS Code。
- 条目解析正则必须在 `src/core/parser.ts` 的 `ENTRY_REGEX_SOURCE` 和 `syntaxes/bangumiplan.tmLanguage.json` 保持同步，捕获组 1-7 的语义不能漂移。
- 改动条目语法时，同步更新解析、TextMate 高亮、hover/code action 相关逻辑和 `src/core/parser.test.ts`。
- Hover 使用 `locateEntrySegments()` 按字符位置判断标题、进度、说明、日期等片段；新增 token 时要维护对应 range。
- BGM ID 使用 `[123456]`，链接目标是 `https://bgm.tv/subject/{id}`。
- `src/core/parser.ts` 导出的解析工具供扩展和测试共用，不要把重复解析逻辑写回 `src/extension.ts`。
- 同步时，本地文件和 Bangumi 的任何写入都必须先经用户勾选确认；看不懂的行要报错停止，不能跳过，否则重新生成文件时会丢失内容。
- 改动同步规则时，同步更新 `README.md` 的“同步规则”和 `src/core/sync.test.ts`。

## TextMate Scope

- `constant.numeric.bgm-id`：BGM ID。
- `entity.name.title`：作品标题。
- `string.progress`：进度标记。
- `string.date`：日期。
- `comment.note`：说明或备注。

## 开发命令

```bash
pnpm install          # 安装依赖
pnpm run check        # 只做类型检查
pnpm run build        # 编译到 out/，并打包成 dist/extension.js
pnpm test             # 运行 src/core 的测试
pnpm run test:vscode  # 在 VS Code 里运行同步命令的测试
pnpm run test:all     # 构建并运行全部测试
pnpm run package      # 生成安装包
```

- 工具和目录结构与 [maa-node-test](https://github.com/he0119/maa-node-test) 保持一致，需要 Node.js 22 或更高版本和 pnpm 12。
- `pnpm test` 和 `pnpm run test:vscode` 运行的是编译结果，改完源码要先 `pnpm run build`。
- `src/core` 的测试用 `node:test`；`src/*.test.ts` 要启动 VS Code，用 Mocha 编写，由 `@vscode/test-cli` 运行。没有显示器的 Linux 上要在命令前加 `xvfb-run -a`。
- `dist/` 和 `out/` 是生成的文件，不提交。每次打包会清空 `dist/`。
- 代码格式：4 个空格缩进，每行最多 120 个字符，花括号内侧不加空格。
- 手动调试扩展时，在 VS Code 中按 F5 启动 Extension Development Host。

## 发布新版本

1. 用 `bump-my-version bump <major|minor|patch>` 更新版本号和更新日志，合入 `main`。不要手动创建标签。
2. 在 GitHub Actions 里从 `main` 手动运行 `Release` 工作流。它会测试、打包、创建 `v<版本>` 标签和 GitHub Release，再发布到 VS Code 插件商店。
3. 如果只有商店发布失败，重跑失败的任务；也可以重新运行工作流并勾选 `publish_existing`，上传 Release 里已有的安装包。

- 商店发布使用 Trusted Publishing，不保存商店令牌。发布者 `he0119` 的管理页面里必须有对应本仓库 `release.yml` 的策略，改工作流文件名时要同步更新策略。
- `@vscode/vsce` 不能低于 4.1.0，更早的版本换取发布凭据时会失败。
- GitHub Release 的说明来自 Release Drafter 的草稿，不要手动公开草稿，否则会提前创建标签。
- Open VSX 是可选的，没有配置 `OPEN_VSX_TOKEN` 时跳过。

## 提交规范

- 提交信息使用约定式提交格式，例如 `feat: 添加当前时间代码操作`。
- 新建分支使用约定式提交风格的类型前缀，例如 `feat/add-current-time-action` 或 `fix/entry-parser-date`。
- PR 标题使用约定式提交格式，例如 `feat: 添加当前时间代码操作`。
- 提交信息、PR 标题和 PR 描述使用中文。
