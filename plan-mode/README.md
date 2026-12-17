# pi-plan-mode

Vendored `plan-mode` extension from `@bachi/pi-coder` 2.5.6, plus the personal
plan-review overlay UI (scrollable plan view, `L123:` line comments, clickable
buttons with double-confirm).

## Why vendored

The overlay used to work by overwriting `review-ui.ts` inside the installed
npm package at every startup. Upstream 2.5.6 deleted that seam and switched
approval to a plain `ui.select`. A separate extension cannot replace that
dialog through any public hook, so the customized plan-mode lives here as a
vendored copy instead.

## What's frozen vs auto-updating

- **Frozen**: only this `plan-mode/` directory (plus the tiny
  `sandbox-mode.ts`, which is a `globalThis` singleton and stays compatible
  with upstream's copy).
- **Auto-updating**: pi itself and every other pi-coder extension — settings
  excludes `!extensions/plan-mode/**` from the npm package; this copy is
  auto-discovered via the `~/.pi/agent/extensions/plan-mode` symlink into the
  pi-extensions monorepo.

## Re-vendor procedure (when you want upstream's newer plan-mode)

1. `diff` the new `extensions/plan-mode` against this one; copy the new files over.
2. Re-apply the review integration:
   - `index.ts`: import `showPlanReview`/`PlanReviewResult`, the
     `ApprovalContext` + `resolvePlanApproval` block after the `CHOICE_*`
     constants, and the `const approval = await resolvePlanApproval(ctx, plan)`
     verdict branch inside `exit_plan_mode` (reject / revise / doc-only /
     execute + `formatApprovalNotes(notes)`).
   - `plan-text.ts`: `buildRevisionMessage` + `formatApprovalNotes`.
   - Keep `review-ui.ts` (ours), `review-lines.ts(.test.ts)`, `sandbox-mode.ts`.
3. `node --test plan-mode/` (uses the `node_modules` symlink to the
  active pi release).
4. Restart pi.

## 计划文件

批准 `exit_plan_mode` 后，扩展会把审阅的 Markdown 原文直接保存到项目内
`.pi/plans/<date>-<slug>.md`，并将同一份快照交给实施流程；保存失败不会离开只读模式。
旧会话中尚未完成的模型写文件步骤不会被信任，需要重新审批。

`/plan` 不带参数仍切换 plan mode。计划库命令：

- `/plan list`：列出项目计划。
- `/plan show [file.md]`：查看文件，省略文件名时选列表末项。
- `/plan edit [file.md]`：在宿主编辑器修改计划；检测到并发变更时可另存、重载或取消。
- `/plan implement [file.md]`：重新审阅文件内容；仅当审批期间文件未改变才实施该快照。
- `/plan export <file.md> <project-relative-destination>`：在项目内新建导出副本，不覆盖已有文件。

编辑后的计划不会自动实施，必须重新运行 `/plan implement` 并批准。计划操作不允许通过
路径遍历或项目内符号链接访问计划目录之外的文件。

## 快速测试审阅界面

修改后先在 Pi 中运行 `/reload`，再输入 `/plan-demo`。命令直接打开固定中文示例，复用正式计划的审阅界面，可测试点击输入框、全文评论、行评论与中文输入。

演示中的批准、发送、只写文档和打回只结束演示；不会调用模型、写计划文件或改变当前权限模式。评论仅用于本次测试，关闭窗口后丢弃。

## 审阅输入法与终端焦点

自动切换依赖终端的 DEC 1004 焦点事件（`ESC[I` / `ESC[O`），只在当前 agent 所在的 tab / pane 获得焦点时执行。后台打开审阅会等待切回；失焦、会话切换和退出会撤销该 agent 的待执行请求。初始焦点未知或终端不提供此协议时不自动切换，右 Command 手动切换照常。Herdr 是否正确转发焦点事件需要实机确认。

macOS 鼠须管配套模块为 `rime/pi_ime_window.lua`，安装到 `~/Library/Rime/lua/`。现有 `input_route_probe.lua` 中用 `local ime = require("pi_ime_window")` 替代旧的请求/状态函数；只在 F18 分支调用 `ime.apply_request(ctx, env)`，F19 手动切换之后调用 `ime.remember_live(ctx, env)`。删除普通按键上的 `apply_request` 调用。更新 Lua 后运行 `/Library/Input Methods/Squirrel.app/Contents/MacOS/Squirrel --reload`，Pi 中运行 `/reload`。

请求携带 agent 标识和焦点代次，鼠须管仅接受与该 agent 当前租约一致、两秒内的请求。焦点恢复不会把其他应用的输入模式记为审阅偏好。该机制依赖终端及时报告失焦；全局 F18 与系统焦点变化并非原子操作，极快切换仍需实机验证。`PI_PLAN_IME=off` 可禁用自动切换。

`node --test plan-mode/ime-window.test.ts` 验证焦点状态和 Lua 协议（需要 `lua`；缺失时 Lua 子测试会跳过）。手动用 `/plan-demo` 检查：切到其他软件/另一个 agent tab 时不切换，返回时恢复浏览或评论状态，右 Command 的各窗口偏好仍被记住。

## 维护

这个目录是 plan-mode 的自有 extension 副本，作为 pi-extensions monorepo
（`~/Dev/pi-agent`）的一部分维护。运行时通过 `~/.pi/agent/extensions/plan-mode`
symlink 自动发现加载，避免 `@bachi/pi-coder` 更新时覆盖审阅界面定制；改动直接
在 monorepo 里提交。

上游 re-vendor 是**可选**的（不强制同步，fork 可独立演化）：只复制需要的基础
文件，然后重新应用本项目的审阅层改动；不要直接覆盖整个目录。


```sh
PI_TEST_PI_ENTRY=~/.pi/agent/install/releases/$(cat ~/.pi/agent/install/current-version)/node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js \
  node --test plan-mode/
```

The repo-root `node_modules` symlink points at the active pi release
(`~/.pi/agent/install/releases/<version>/node_modules`) so `@earendil-works/*`
and `typebox` resolve for all extension tests. Re-point it after a pi version
bump if tests fail to resolve peers.
