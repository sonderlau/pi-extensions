# background-settle

让 pi 在后台任务结果影响结论时先等待，再输出最终总结。

## 行为

- 跟踪 `bg_run`、`bg_delegate`、Fusion 和 ACP delegate。
- 模型准备最终收尾时，如果还有未分类任务，先把过早的最终总结替换成一行提示，再要求调用 `background_classify`。
- `important`：结果影响结论，必须等待完成及完成通知进入上下文后才允许最终总结。
- `detached`：常驻服务、watcher 等，不阻塞最终总结；原有完成通知保持启用，后续失败仍可唤醒模型。
- 对没有自动完成唤醒的任务，扩展补发一次隐藏完成消息，避免模型永远等不到结果。
- 模型连续忽略分类提示时，将未分类任务升级为关键任务，防止无限循环。
- 用户要求停止等待或取消任务时，优先 `bg_kill` 并交接后台工作；取消覆盖 `important`，终止工具结果本身即可作为完成证据。

## 依赖与接线

依赖 `pi-background-tasks` 的公开 EventBus 协议。运行时通过：

```sh
ln -s ~/Dev/pi-agent/background-settle ~/.pi/agent/extensions/background-settle
```

加载后执行 `/reload`。

## 测试

```sh
node --test background-settle/*.test.ts
```
