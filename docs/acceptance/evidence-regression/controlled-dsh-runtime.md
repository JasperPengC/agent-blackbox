# 受控 DSH runtime 重试验收

这是一个显式本地验收入口，不属于默认 npm test。它用当前安装的 DSH Electron runtime 启动临时 Cordis 组合和临时 JSONL 会话，再将同一份 DSH 写出的日志交给 e001da8 与当前源码的适配器/分类器，并用独立 raw-row oracle 对照。

~~~sh
node scripts/accept-dsh-controlled-retry.mjs
~~~

默认检查 /Applications/DSH NEXT.app 和 /Applications/DSH.app。其他位置可指定：

~~~sh
DSH_APP_PATH="/path/to/DSH NEXT.app" node scripts/accept-dsh-controlled-retry.mjs
~~~

该入口不打开 GUI，也不读取用户 DSH profile、会话、provider 或凭据。它以精简环境运行，使用新的临时 HOME/DSH_HOME 和工作目录；唯一 provider 是脚本内的 stub，只能连接临时启动的 127.0.0.1 HTTP server。Socket guard 拒绝非 loopback TCP、所有 UDP 和 DNS 解析调用，并统计被拦截的网络操作；stub 第一次响应一个可重试 503，单次重试请求保持等待。等待期间脚本通过 DSH 的 Session API 追加一个 allowlisted DSH 内部遥测事件，复现该分类边界，再保存日志快照并释放请求。单次 retry 预算和清理定时器的有界超时避免重试循环或悬挂。

验收日志、临时 DSH 数据和 detached e001da8 worktree 都在本次专属临时目录内，结束时删除；如果 Git 拒绝移除基线 worktree，脚本会保留其目录并报错，避免留下失效的 worktree 注册。脚本只输出匿名计数，要求结果为 before=0、candidate=1、oracle=1，loopback 请求共 2 次且被拦截的非 loopback 网络操作为 0。缺少本机 DSH app 时会以非零状态提示设置 DSH_APP_PATH。

此结果证明受控的本机 DSH runtime 能真实写出目标事件组合，并验证了产品规则在同一份样本上的前后差异。它不代表真实生产 provider 或既有用户会话已经观察到该问题。
