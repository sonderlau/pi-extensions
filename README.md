# pi-extensions

Self-made [pi coding agent](https://github.com/earendil-works/pi-coding-agent)
extensions, maintained as one monorepo — one extension per top-level entry.
Runtime wiring is symlinks from `~/.pi/agent/extensions/` into this repo:
edit here, commit, `/reload`.

## 扩展一览

### `image-gen.ts` — 生图模型接入

把生图模型注册成 pi 的普通 provider，agent 可以像选聊天模型一样选生图模型、被路由到生图任务。当前后端是 CodeAPI（codeapi.icu，OpenAI Images 协议，与 codeapi 聊天 provider 共用密钥）：`gpt-image-2`、`gpt-image-2.5-sunburst`、`gpt-image-2.5-flare`。纯文本提示词走 `/images/generations`，带输入图走 `/images/edits`（图生图）。设计上后端可插拔：以后接入其他生图服务时在此文件追加 provider/model 即可。密钥经 `!cat ~/.pi/agent/secrets/codeapi-key` 读入，不入库。


### `model-filter.ts` — 隐藏已停用内置模型

从 Pi 自带目录动态过滤模型，不复制模型元数据：xAI 隐藏 `grok-4.3`、`grok-4.5`，智谱隐藏 `glm-5.3`、`glm-5.3-flash`。其余模型和认证行为保持不变。
### `effort.ts` — /effort 思考档位（模型感知）

`/effort` 直接调 `pi.setThinkingLevel()`，且只显示/接受当前模型真正支持的档位：从模型的 `thinkingLevelMap` 解析（`null` = 不支持；未映射的档位默认支持到 high，xhigh/max 需显式映射）。`/effort` 无参数弹出选择器（仅列出可用档位并标当前值），`/effort <level>` 校验后设置，选了不支持的档位会报错并列出可用项。逻辑在 `supportedLevels()`，测试 `effort.test.ts`。

### `background-settle/` — 后台任务收口

模型启动 `bg_run` / `bg_delegate` / Fusion 或 ACP subagent 后，若这些结果会影响结论，最终总结前必须先等待；长期运行的服务、watcher 可标为 `detached`，不阻塞收口，但后续失败仍会按原通知机制唤醒模型。扩展在模型准备收尾时替换掉过早的最终总结，只显示一行“需要确认/仍在等待”，并通过 `background_classify` 工具让模型区分关键任务与常驻任务。状态机与扩展测试在 `background-settle/*.test.ts`。

### `compress-recover.ts` — billion-context 压缩被写成文本时续跑

glm-5.4 在 pi 1.9.0 上多次把 billion-context 的 `compress` 调用写成最终回复里的纯文本（`<compress>{ "content": … }`，`stopReason=stop`、没有 toolCall）：没有任何东西执行它，上下文不变，回合就当成普通回答结束了，表现为“压缩完会话就终止”。不是参数大小问题（同一模型在 1.8.x 上成功发过 30K 字符的 compress 调用）。扩展在 `turn_end` 识别这种“未执行的 compress 文本”，追加一条隐藏消息要求模型改用真正的工具调用并继续原任务（与 `background-settle` 同一套 `entries + continue: true` 契约）；连续 2 次仍失败则停止并提示。判定条件很窄：只认 `<compress>` / `<acp_compress>` 后紧跟 `{ content:` 且整条消息没有 toolCall，对 3.4 万条历史 assistant 消息只命中那 3 次真实失败。逻辑与测试在 `compress-recover.ts` / `compress-recover.test.ts`。

### `ghostty-status/` — Ghostty 终端状态

向 Ghostty 报告 pi 运行状态：标签页标题（OSC 0 / OSC 9;3）显示当前活动（正在跑的工具 / waiting for you），标签栏下沿进度标记（OSC 9;4），以及面向未来终端的 OSC 7501 program-status。需要保持 `terminal.showTerminalProgress` 关闭，否则其 keepalive 会盖掉「等待用户」状态。

### `pir-shell/` — pir 远程交互式 shell

只在 `PI_WORKSPACE_HOST` / `PI_WORKSPACE_HOME` 存在时注册 `/shell`。命令会等当前 agent 空闲，然后暂时停下 pi TUI，用带 PTY 的 SSH 进入远程 bash；退出后恢复 pi，并把远程 cwd 同步回 `workspace.ts`，后续工具、`!cd` 状态和 `@` 补全继续使用新目录。临时 rc/状态文件会自动清理；普通本地 pi 不加载该命令。

pir 启动页的 DIR 和底栏首行显示 SSH host，状态行显示 `<host>:<remote-cwd>`，不显示本地启动器目录或 `SSH@v2:` 前缀。

### `ui-polish/` — UI 微调（聚合入口）

`index.ts` 聚合加载目录内的单文件扩展：

- **diy-logo**：启动首页在 Ghostty 里贴一张约十行高、背景透明的 plague doctor 像素画；图嵌在 `diy-logo-art.ts` 里，运行时不读图片文件，换图用 `diy-logo.py <图片>` 重新生成。右边顶部是问候语 `Greetings, Baitian !`（名字在 `GREETING_NAME`），下面是统一 Material Design 图标、红色加羊皮纸配色的状态栏：模型、目录、git 分支与改动数、最近提交、AGENTS.md、技术栈标记、会话数与主题。没有 Kitty 贴图的终端退回同一张图的半块字符版，窄终端只留图。`PI_LOGO=off` 关闭。要生效还得排除 `@bachi/pi-coder` 的 `extensions/startup-logo/**`，否则后加载的 pi 标志会盖掉它。
- **mode-status-highlight**：底栏里的权限模式、ponytail、rewind、ssh 各用一种能看清的颜色。权限模式额外加粗，模式名是安全信息不是装饰。
- **editor-layout**：`@` 和斜杠补全画在输入框上方，盖住上面的内容，不把底栏往下挤。短屏幕的空白也挪到输入框上方，底栏贴着终端最后一行。
- **stable-footer-height**：底栏锁定 2 行。Starship 随 git/状态宽度在 1–2 行间回流，就是闪烁的来源；空 footer 保持隐藏。
- **smooth-page-scroll**：PageUp/PageDown 单次翻页约 150ms 滑过去，视线能跟上重叠的那几行。连按或按住重复键则取消动画直接跳。方向键和滚轮仍是瞬间的。
- **task-progress-nudge**：中途提醒模型推进任务清单（simple-task 的补充）。清单有 in_progress 项且模型 90 秒没碰清单时，在下一个工具结果后追加一行提示，防止弱模型把 `task_update` 攒到回合末一次性补齐。
- **step-ledger**：每次请求前，在每条工具结果末尾附上到这一步为止的步数和一行结论（最近 8 步，头上是全量）。账本只取决于该结果所在回合的开头到它为止，所以发新消息时旧回合的字节不变、前缀缓存不断（早先只给最后一回合加，每发一条消息都会撤掉上一回合的账本，导致缓存整段失效）。只改发给模型的拷贝，不写入会话。
### `plan-mode/` — 计划模式 + 审阅界面（vendored fork）

`@bachi/pi-coder` plan-mode（base 2.5.6）的个人副本，叠加自研审阅界面：整份计划可滚动查看、`L123:` 行评论、双确认按钮（批准/打回/只写文档/修改后实施）。批准后计划原文存入项目 `.pi/plans/`。命令族：`/plan`、`/plan list|show|edit|implement|export`、`/plan-demo`（固定示例快速测审阅 UI）。上游 2.5.6 删除了审阅 UI 的接入缝，无法用独立扩展替换审批对话框，只能 vendor。详见 [plan-mode/README.md](plan-mode/README.md)。

### `simple-task/` — 任务清单（vendored fork）

`@bachi/pi-coder` simple-task（base 2.5.6）的个人副本：会话级任务清单，agent 自主管理（`task_set` / `task_update`），无需 plan 模式。个人改动：任务多时自动折成多列（可见 ≥4 条且宽度放得下才折，窄终端回退单列）、折叠数并入头部行尾 dim `↑N ↓N`、图标换 Nerd Font 码点。详见 [simple-task/README.md](simple-task/README.md)。

### `ask-user-question/` — 问卷（vendored fork）

`@bachi/pi-coder` ask-user-question（base 2.6.1）的个人副本。个人改动：自由输入把焦点传给 Editor，输入法锚在光标上，而不是屏幕右边。详见 [ask-user-question/README.md](ask-user-question/README.md)。

### `transcript-viz/` — 会话转录图表（已停止开发）

把会话转录渲染成终端图表（stat·kpis、progress·jobs、diverging·pnl 等图族），用于回看长会话。**2026-11-12 起停止开发**，保留存档；接线仍在，但不再维护。

## Wiring（新机器恢复）

1. `~/.pi/agent/extensions/` 下建 symlink 指向本 repo 对应条目：
   `image-gen.ts`、`model-filter.ts`、`effort.ts`、`compress-recover.ts`、`background-settle`、`ghostty-status`、`pir-shell`、`ui-polish`、`plan-mode`、`simple-task`、`ask-user-question`、`transcript-viz`
2. `~/.pi/agent/settings.json` 的 `npm:@bachi/pi-coder` 条目排除
   `"!extensions/plan-mode/**"`、`"!extensions/simple-task/**"`、`"!extensions/ask-user-question/**"`、`"!extensions/startup-logo/**"`（防双份注册；这些路径指 npm 包内部路径，与本 repo 目录结构无关）
3. repo 根：`ln -s ~/.pi/agent/install/releases/$(cat ~/.pi/agent/install/current-version)/node_modules node_modules`（测试解析 peer deps 用，pi 升级后重指）

## Tests

```sh
cd ~/Dev/pi-agent
PI_TEST_PI_ENTRY=~/.pi/agent/install/releases/$(cat ~/.pi/agent/install/current-version)/node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js \
  node --test .
```
### 为什么没有 package.json

本 repo 的依赖只有一个：pi 本体（`@earendil-works/pi-coding-agent` 及其 `pi-tui`），且是 peer 性质——代码里 import 的版本必须与**正在运行的 pi** 一致，自己 `npm install` 一份反而可能与运行时漂移。所以不做依赖安装，直接把根目录 `node_modules` symlink 到当前 pi release 的 node_modules：

```sh
ln -sfn ~/.pi/agent/install/releases/$(cat ~/.pi/agent/install/current-version)/node_modules ~/Dev/pi-agent/node_modules
```

克隆后首次跑测试、以及每次 pi 升级后，重跑上面同一条命令即可（`-sfn` 原子替换旧链接）。若未来某扩展真的需要第三方 npm 依赖，再单独为它引入依赖管理也不迟。


## 上游同步策略

`plan-mode/`、`simple-task/` 与 `ask-user-question/` 是 vendored fork：与上游**可选同步**，不强制。
re-vendor 步骤见各自 README（复制基础文件 → 重放个人改动 → 测试）。

## 不入库的内容

`node_modules`、`.pi/`、`.DS_Store`（见 `.gitignore`）；`pi-safety-guards` 的
`config.json` 等本机配置；密钥文件。
