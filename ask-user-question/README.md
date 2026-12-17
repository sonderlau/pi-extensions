# ask-user-question

Vendored copy of `@bachi/pi-coder` 的 `extensions/ask-user-question`（base：pi-coder **2.6.1**）。
个人改动只有一处：自由输入行把焦点传给 pi-tui `Editor`，让硬件光标（`CURSOR_MARKER`）落在光标上。否则 CJK 输入法会锚在满宽底边的行尾，也就是屏幕右边。

改动在 `view.ts`：组件实现 `focused`，`render` 里 `editor.focused = focused && state.inputMode`。

## 接线

`~/.pi/agent/settings.json`：
- `npm:@bachi/pi-coder` 条目排除 `"!extensions/ask-user-question/**"`（防双份注册 `ask_user_question`）
- 本副本经 `~/.pi/agent/extensions/ask-user-question` symlink 自动发现加载

## 上游同步（re-vendor，可选）

把新版目录复制进来，再保留 `view.ts` 里上面那一处。其余文件应与上游零差异。
