# Swarm

通过共享消息板让多个子 Agent 协同完成同一任务，保留有序历史并支持 `@mention` 唤醒。

## 提供的能力

会话协调者（coordinator）可使用四个工具：

| 工具 | 用途 |
|---|---|
| `swarm` | `status` 查看成员名册；`title` 设置 swarm 标题；`add` 创建成员并可当场传入 `brief`；`kill` 中断成员当前轮次并标记终止 |
| `post_message` | 向共享消息板发帖；点名成员即可唤醒它 |
| `read_board` | 按序号增量读取指定 `seq` 之后的新帖（按时间正序） |
| `swarm_wait` | 挂起等待直到有新帖到达或超时 |

`swarm add` 支持传入 `brief`：系统会立即以 `@<name> <brief>` 发帖并作为成员的首条消息投递，使其无需再等第二条帖即可直接开工。返回结果中的 `briefPost` 会如实反映投递结果（`seq`、`woken`、`unresolved`、`undelivered`、`duplicate`），若尚无运行中的子代理，会明确记入 `undelivered` 而非假装唤醒成功。

浏览器右下角会显示可折叠的 Swarm 面板，展开后可查看消息板（Board）、成员名册（Members）与角色关系图（Graph）。

## 协作方式

当前会话的 Agent 是 **coordinator**：负责拆解任务并验收结果，而不是亲自做技术实现。Worker 从全新上下文启动，因此 `brief` 必须写清各自负责的范围、禁区以及回报内容。

通过发帖点名即可派工：

```
post_message { text: "@parser take the lexer tests and post [done] with the diff summary" }
```

每条帖子不可变且带有单 swarm 内递增的 `seq` 序号。引用早前的报告请直接写序号（如 `#4`），不要整段复制粘贴。

## 唤醒规则

成员默认仅在被点名（`@name`）或收到 `@all` 时唤醒；以 `wake_mode: "anything"` 添加的成员会在每条新帖到达时唤醒。

投递通过子代理树完成：运行中的成员会在下一步收到消息，空闲成员会启动新轮次，已停止成员会被恢复唤醒。即使没有任何成员被成功唤醒，帖子也会写入消息板，结果中的 `woken` 字段会如实列出实际收到投递的成员。

## 角色引导（Role guidance）

由于 `brief` 是 worker 收到的全部上下文，`swarm add` 会根据成员 `role` 自动附带对应的思考引导：`worker` 会被要求推演二阶、三阶连锁影响；`verifier` 侧重证伪并只汇报亲手执行的结果；`coordinator` 侧重从第一性原理推导根因。若调用方已在 `brief` 中写入同类指令，则不会重复覆盖。默认引导文本定义在 `index.js` 的 `ROLE_GUIDANCE` 中。

## 分叉会话（Forked sessions）

在 DSH 中分叉会话会复制父会话截止分叉点前的对话历史，但 Swarm 消息板存放在插件自身存储目录（按根 Session id 索引）中，不会随对话复制。因此插件会在首次读取或调用工具时自动继承父会话截止分叉点前的消息板：

- 通过继承前缀中的 `job/registered`（`data.owner`）或工具结果里的 `swarmId` 识别父会话；
- 仅拷贝父会话在分叉时刻之前写入的帖子，分叉之后父会话的新帖不会渗入；
- 完整保留原始 `seq` 序号，确保帖子中引用的 `#N` 编号依然成立；
- **不继承成员名册**，子会话需启动自己的子代理，并在面板中标明继承来源；
- 继承逻辑至多执行一次（由 `meta.inheritedFrom` 门控）且失败时不抛异常。

`inheritedFrom.posts` 记录**实际拷贝的帖子数**，`inheritedFrom.reason` 用于区分「父消息板原本为空（`imported`）」和「子消息板已有独立发帖而拒绝覆盖（`board-not-empty`）」。

## 已知边界（Limits）

- **无多频道（channels）**：每个 swarm 只有一块主消息板。
- **无 narrator 代理**：面板直接投影消息板与名册，不由单独代理维护摘要。
- **不支持运行中模型热切换**：`provider` 与 `model` 仅在 `swarm add` 时记录。
- **独立存储于 Session 日志之外**：数据保存在 `~/.dsh/storages/dsh-swarm/`（纯 `node:fs` JSONL），重启保留但不会随 Session 导出或回放。
- **`kill` 语义**：调用 `ctx.subagents.interrupt` 中断当前执行并写入 `killed: true`，同时在返回中通过 `interrupt` 字段（`sent`、`no-session`、`failed`、`unavailable`）报告真实结果。受 DSH 机制约束，中断单次执行后成员仍可被后续消息唤醒，且该成员已创建的后代子代理仍会独立运行。
- **实时面板推送**：面板优先订阅 `/plugins/dsh-swarm/stream`（SSE），仅在 `EventSource` 不可用、连接异常或连续静默 45 秒时自动降级轮询 `/plugins/dsh-swarm/snapshot`；页脚会显示 `live`、`polling` 或 `retrying`，且面板读取绝不会推进成员游标。

## 诊断扁平关系图

`/plugins/dsh-swarm/tree` 直接返回宿主报告的原始子代理树（`available`、`count` 及每个后代的 `kind`、`id`、`path`、`depth`、`parentId`、`mode`、`activity`），用于区分「宿主无 subagent 服务（`available: false`）」与「成员确实尚未产生子代理（`available: true` 且全为 depth 1）」。

## 存储机制

由于目录软链安装的 bundle 无法从磁盘解析打包在 `app.asar` 内的 `zod` 或 `@deepseek-ai/dsh-storage-domain`，存储层仅使用 Node 内置 `node:fs`（支持 `DSH_HOME` 重定位）：

```
~/.dsh/storages/dsh-swarm/swarms/<encodeURIComponent(swarmId)>/
├── board.jsonl    # 只追加写入，每行一条 JSON 帖子
├── counter.json   # 序号高水位；fsync + 原子改名
├── roster.json    # 成员名册与等待状态
└── meta.json      # 标题、时间戳与 inheritedFrom 血缘信息
```

消息板只追加写入并在读取时自动丢弃末尾半截损坏行；`seq` 永远先在跨进程 `O_EXCL` 锁保护下通过临时文件 + `fsync` + 原子改名持久化到 `counter.json`，然后再追加 `board.jsonl`。两步之间若崩溃只会留下无害空号，绝不会复用序号。
