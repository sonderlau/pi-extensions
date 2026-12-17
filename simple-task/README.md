# pi-simple-task

Vendored copy of `@bachi/pi-coder` 的 `extensions/simple-task`（base：pi-coder **2.5.6**），
叠加个人改动（2026-11-10 起）：

1. **自适应多列排版**：可见任务 ≥ 4 条时，按 `render(width)` 排入能放下的最多列，
   每列按最宽任务格的显示宽度左对齐（中文按显示列数计），列间留 2 格。任务先从上到下、再从左到右排列。
   少于 4 条或放不下两列时保持单列，超宽行按面板宽度截断。
2. **折叠提示并入头部**：`… N more` / `… and N more` 两行独立提示删除，
   改为头部行尾追加 dim 色 `↑N ↓N`（只显示非零侧）。
3. **Nerd Font 图标**：`GLYPHS`（widget.ts 顶部）换成 NF 码点；想回退改这一个表即可。

## 接线

`~/.pi/agent/settings.json`：
- `npm:@bachi/pi-coder` 条目排除 `"!extensions/simple-task/**"`（防双份注册 task_* 工具）
- 本副本位于 pi-extensions monorepo（`~/Dev/pi-agent/simple-task/`），
  经 `~/.pi/agent/extensions/simple-task` symlink 自动发现加载

repo 根的 `node_modules` symlink 指向当前 pi release，供测试解析 peer deps
（pi 升级后记得重指）。

## 上游同步（re-vendor，可选）

pi-coder 更新后若上游 simple-task 有变化：把新版的 5 个源文件 + 4 个测试文件复制进
`simple-task/`，再保留本 README 列的三处个人改动（改动全部集中在
`widget.ts` 的 `buildWidgetLines` + `GLYPHS`，其余文件应与上游零差异）。
