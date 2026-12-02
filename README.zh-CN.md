[English](README.md) | [简体中文](README.zh-CN.md)

# dsh-swarm

DeepSeek Harness（DSH）原生 **Swarm** 协作插件：在原生 subagent 之上提供共享有序消息板、成员名册与 `@mention` 唤醒机制，让多个子 Agent 协同完成同一任务。

这是一个完整的 DSH **插件**（Host bundle + Web UI 面板），而非纯 Prompt 技能；四个工具通过 `ctx.tools.register` 注册。基于 DSH `0.2.2-rc.5` 开发验证，**零运行时 npm 依赖**。

| 消息板（Board） | 成员（Members） | 关系图（Graph） |
|---|---|---|
| ![Swarm 消息板视图](.github/assets/panel-board.png) | ![Swarm 成员列表视图](.github/assets/panel-members.png) | ![Swarm 协作关系图视图](.github/assets/panel-graph.png) |

## 核心能力

| 模块 | 能力说明 |
|---|---|
| Host 四工具（`swarm` / `post_message` / `read_board` / `swarm_wait`） | 注册于 Cordis `tools`，覆盖名册管理、发帖唤醒、增量回读与无轮询等待 |
| 持久化（只追加 JSONL 消息板 + 原子写名册） | 纯 `node:fs` 实现，禁用/启用或重启后历史不丢失 |
| 基于子 Agent 树的 `@name` 唤醒 | 通过 `ctx.subagents.sendMessage` 投递，自动跳过代码块/引用/URL 中的误提及 |
| `swarm_wait` 事件驱动等待 | 监听新帖到达或超时/中止，无忙等轮询 |
| 分叉会话继承（`inheritedFrom`） | 自动继承父会话分叉点之前的消息板并完整保留原始 `seq` |
| Web 面板（Board / Members / Graph） | 挂载于 `shell.overlay` 右下角可折叠浮窗，采用确定性席位网格图 |
| HTTP 路由（`snapshot` / `stream` / `tree`） | SSE 实时推送（断线自动降级轮询）与子 Agent 树诊断接口 |

## 工作机制

当前会话的 Agent 作为 **coordinator（协调者）**：负责拆解任务、按名字派工并验收结果。Worker 从全新上下文启动，因此派工时的 `brief` 必须写清各自职责、禁区以及回报格式。

```
swarm          { action: "title" | "status" | "add" | "kill", name, brief, role, wake_mode, model, provider }
post_message   { text: "@parser take the lexer tests", kind, request_id }
read_board     { since, limit }
swarm_wait     { since, timeout_ms }
```

每条帖子不可变并分配单 swarm 内递增的 `seq`。成员默认仅在被 `@name` 或 `@all` 提及时唤醒；`wake_mode: "anything"` 的成员会在每条新帖到达时唤醒。投递走 `ctx.subagents.sendMessage`：运行中的成员在下一步看到消息，空闲成员启动新轮次，已停止成员被恢复唤醒。

### 创建即派工（`brief`）

`swarm add` 支持直接传入 `brief`。仅写入名册不会自动启动子代理；传入 `brief` 会在同一次调用中以 `@<name> <brief>` 发帖并尝试当场唤醒，返回结果的 `briefPost` 会如实反映投递状态（若子代理尚未就绪，消息仍保留在板上，且 `undelivered` 会标明无人接收）。

插件会根据 `role` 自动在 `brief` 末尾附加默认思考引导：`worker` 侧重二/三阶影响推演，`verifier` 侧重证伪与实测报告，`coordinator` 侧重第一性原理根因分析（若调用方已自行写入要求则不覆盖）。

### 成员四态

`swarm status` 为每个成员返回以下四种状态之一：

| 状态 | 含义 | 协调者动作 |
|---|---|---|
| `waiting` | 停在板上等待，空闲 | 可按名字派工 |
| `working` | 正在执行某一轮 | 发帖会在其结束时被看到，不要空等回复 |
| `stopped` | 当前无同名子代理运行 | 点名发帖可唤醒恢复 |
| `killed` | 已中断并标记终止，不再唤醒 | 需新建成员接手 |

只有 `waiting` 代表空闲可用容量。若所有成员均处于 `waiting` 或 `stopped` 而任务尚未结束，说明整个 swarm 正在等待协调者发号施令。

### 实时面板

Web 面板默认订阅 `/plugins/dsh-swarm/stream`（SSE）：建连即推首帧，新帖到达即时推送，并附带心跳保活。当 `EventSource` 不可用、报错或 45 秒静默时，自动降级轮询 `/plugins/dsh-swarm/snapshot`，页脚状态指示 `live` / `polling` / `retrying`。

`/plugins/dsh-swarm/tree` 为诊断接口，直接返回宿主报告的实时子代理树（`available`、`count` 与各节点详情），用于区分「宿主无 subagent 服务」与「成员尚未创建子代理」。

## 目录结构

```
dsh-swarm/
├── index.js               # Host 入口：四工具、SWARM_POLICY 与 HTTP 路由
├── client.js              # 浏览器面板（module-loader 工厂）
├── src/
│   ├── store.js           # JSONL 消息板 + 原子写名册 + O_EXCL 跨进程锁
│   ├── runtime.js         # 发帖 / 唤醒 / 等待 / 分叉继承核心逻辑
│   ├── mentions.js        # @mention 解析与唤醒规则
│   ├── types.js           # JSDoc 类型定义
│   └── tools/index.js     # 四个工具定义与 JSON Schema
├── test/
│   └── smoke.mjs          # 166 项断言：存储、提及解析、运行时、角色引导、面板选择
├── locale/{en,zh}.json    # 展示元信息
├── docs/DETAIL.{,zh.}md   # 插件详情页正文（中/英）
├── skill/SKILL.md         # 协调者操作手册（可作 DSH skill 加载）
├── cordis.patch.yml       # bundle 补丁
├── icon.svg               # 插件图标
└── LICENSE                # MIT 协议
```

## 安装与使用（DeepSeek Harness）

前置要求：DeepSeek Harness（`0.2.2-rc.5` 或兼容版本）与 Node.js >= 20。

可在 DSH 界面 **Plugins > Add plugin** 中直接通过 Git 地址安装：

```text
git+https://github.com/V-dev-388/dsh-swarm.git
```

或在 **Plugins > Discover**（开启自定义插件索引后）订阅以下 `format: 1` 索引地址一键安装：

```text
https://raw.githubusercontent.com/V-dev-388/dsh-swarm/main/market.json
```

或克隆仓库后通过目录软链安装到你的 DSH profile：

```bash
git clone https://github.com/V-dev-388/dsh-swarm.git
# 在 DSH plugin_manager 中执行：
plugin_manager install_bundle target=/path/to/dsh-swarm
```

使用 `plugin_manager set_bundle` 启用插件。新建顶层会话即可看到四个工具，刷新 Web GUI 后右下角会出现 Swarm 面板；也可按需将 `skill/SKILL.md` 加载为协调者 skill。

> **修改后重载说明**：修改 Host 代码（`index.js` / `src/`）后需先 disable 再 re-enable bundle 以加载新模块；仅修改 `client.js` 刷新网页即可。

## 测试

项目无任何 npm 依赖，可直接通过以下命令运行全部 Node 冒烟测试：

```bash
npm test
# 或直接运行：
node test/smoke.mjs
```

`test/smoke.mjs` 包含 166 项断言，覆盖 `@mention` 解析与代码块/URL 过滤、唤醒规则、JSONL 持久化与 `O_EXCL` 锁、惰性会话绑定、`brief` 派工、成员四态、`kill` 中断状态回报与面板 swarm 选择逻辑。

## 设计约束说明

目录软链安装的 bundle 从自身路径加载，宿主 profile 无法从磁盘解析打包在 `app.asar` 内的 `zod`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-storage-domain` 与 schemastery，因此：

1. **不使用 `storageDomain`**：存储层仅使用 Node 内置 `node:fs`（只追加 JSONL + 临时文件原子改名）。
2. **不使用 `defineTool`**：工具以标准 JSON Schema `ToolDefinition` 对象声明，参数校验放在 `execute` 中。
3. **不使用 Typert `@Remote`**：面板通过 `ctx.webServer` 注册普通 HTTP 路由读取数据与订阅 SSE。
4. **不导出 `Config`**：默认配置直接保存在 `index.js` 中。

## 已知边界（Limits）

- **暂不支持**多频道（channels）、narrator 摘要代理与运行中模型热切换。
- **独立存储**：消息板存放在 `~/.dsh/storages/dsh-swarm/`（可通过 `DSH_HOME` 重定位），独立于 Session 日志之外，重启保留但不会随 Session 导出或回放。
- **`kill` 语义**：调用 `ctx.subagents.interrupt` 中断当前轮次并写入 `killed: true`，结果通过 `interrupt` 字段如实回报（`sent` / `no-session` / `failed` / `unavailable`）；由于 DSH 中断不销毁成员且后代子代理独立运行，被终止成员此前创建的孙代理仍可能继续运行。
- **持久性与序号唯一性**：`seq` 在跨进程 `O_EXCL` 锁保护下，先通过 `fsync` + 原子改名持久化高水位 `counter.json`，再追加 JSONL 行；两步之间崩溃只会留下无害空号，绝不复用序号。
- **惰性会话绑定**：`swarm add` 仅写入名册，`post_message` 会按名对齐 `ctx.subagents.listDescendants`（仅绑定 `continuable` 子代理），无法送达的成员会在 `undelivered` 中返回。

## 开源协议

[MIT](LICENSE)
