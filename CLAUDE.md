# CLAUDE.md

大模型坦克大战：本地策略竞技场。模型写一次 `strategies/*.js`，服务器 60Hz 执行，Canvas 观战；v2 起玩家可在页面「加入战斗」，用键盘操控一辆坦克与 AI 同场对战；v3 起整场结束弹出赛后小结（名次表 + 本场战绩）。无头 CLI 支持 10 局对冻结版 gemini 验证、1v1 循环赛 + 全员混战、sha256 冻结。规格以 [spec.md](spec.md) 为准；给参赛模型的同题提示词见 [prompts/PROMPT_template.md](prompts/PROMPT_template.md)。

## 常用命令

```bash
npm install
npm start                         # 加载 strategies/*.js，观战页 http://127.0.0.1:3000
LAIKA_SEATS=1 npm start           # 示例策略 + 内置 Laika
STRATEGY_ROSTER=claude,gpt,deepseek npm start
HUMAN_SEATS=0 npm start           # 纯观战（与 v1 一致）
npm run selftest                  # 引擎 + 沙箱 + 评测 + 冻结 + 人类席位自测（无网络，必须全绿）
npm run validate -- --strategy strategies/example.js --games 10 --out validation/example.json
npm run tournament -- --games 10  # 全部策略的 1v1 + 混战
npm run freeze                    # 生成 strategies/manifest.sha256.json
npm run freeze -- --check         # 校验冻结后是否被改动
```

## 架构不变量

- `src/game/engine.js` 是唯一权威状态源，纯逻辑、不依赖 IO；`tick(dt)` 固定步长 **60Hz**。
- 席位不设硬上限：容量 = 策略数 + `LAIKA_SEATS` + `HUMAN_SEATS`（可用 `MAX_PLAYERS` 覆盖）；引擎按容量生成出生点与地图禁墙，地图风格 `MAP_STYLE` 默认 `open`（开阔混战：掩体镜像对称、互不相连，出生点集中在中心椭圆 `OPEN_SPAWN`）；`maze` 风格的 ≤3 席出生点与地图必须与旧版一致。
- 所有可调数值放 `src/game/constants.js`；行为改动必须补 `test/selftest.js` 断言。
- 策略以 controller 注入引擎；引擎不 import 沙箱、loader、views，避免层反转。
- 每 tick 顺序固定：**decide → 转向 → 移动 → 坦克分离 → 开火 → 子弹推进**；开火使用转向/移动后的位姿，改动顺序必须补测试。
- 人类席位是第三种决策来源（`player.human`）：`/api/input` 只刷新 `player.input`，引擎每 tick 用与策略相同的映射转成油门/转向/开火；超过 `HUMAN.inputStaleMs` 未刷新即停车。无头评测不传 `human`，行为与 v1 一致。
- 赛后小结：`kills`/`deaths`/`suicides` 是**按场统计**，每场第一回合由 `engine.beginMatch()` 清零并记录 `matchStartedAt`；`views.buildMatchSummary` 只在 `match_over` 快照里下发 `summary`，前端只渲染、不自行累计。
- `src/server.js` 只做名单加载、路由、SSE 和步长累加（每轮最多 8 步），不写游戏规则；60Hz 模拟、约 30Hz 广播快照。
- `src/views.js` 负责两种视图：策略完整观测 `buildStrategyView` 与观战快照 `buildSpectatorSnapshot`。
- `src/strategy/sandbox.js` 在 `node:vm` 中运行策略；只传 JSON 快照与字符串，策略不能直接改引擎对象；禁用 `require`/`process`/`fetch`/`Date`/`console`，`Math.random` 必须种子化。
- **vm 不是安全边界**：只运行可信策略文件；不可信代码应改用 worker/子进程并加资源限制。
- 策略文件契约：不写 `import`/`export`，定义 `decide(obs, state)`（可选 `init(info)`）；文件基名即策略名。
- 每局新建沙箱（评测）或每回合重置 `state`（实机）；不要依赖跨局模块状态。
- 策略冻结清单 `strategies/manifest.sha256.json` 记录源码 hash；验证后只允许修 bug，修复需重新验证并重新冻结。
- 前端 `public/` 无构建步骤、无框架；所有用户输入（名称、事件）必须用 `textContent`/DOM API 渲染，禁止拼 `innerHTML`。
- MCP 实时玩法已移除；比赛输入只来自策略文件。不要重新引入模型在环的 token、心跳或实时动作接口。**唯一例外**是人类席位：`/api/join`、`/api/attach`、`/api/input`、`/api/leave` 必须带 join 时发放的 token，只刷新 `player.input`，不直接改引擎状态。

## 文件职责

| 文件 | 职责 |
|---|---|
| `src/config.js` | `.env` + 环境变量解析 |
| `src/server.js` | 策略名单加载、HTTP API、SSE、主循环 |
| `src/views.js` | 策略观测 / 观战快照（含 `human` 标记）/ 赛后小结 |
| `src/human-seats.js` | 人类席位 token ↔ 玩家映射：join / attach / input / leave |
| `src/game/map.js` | 开阔/迷宫地图生成、点线几何、导航网格 |
| `src/game/engine.js` | 移动、子弹反弹、击杀、回合状态机、策略调度、Laika |
| `src/game/entities.js` | 坦克/子弹/粒子工厂 |
| `src/strategy/sandbox.js` | vm 沙箱、种子随机、超时、哈希、obs 注入 |
| `src/strategy/loader.js` | 策略文件读取、大小/路径校验、名单解析 |
| `src/strategy/arena.js` | 无头 runGame / runSeries / 座位轮换 |
| `src/strategy/manifest.js` | 冻结清单生成与校验 |
| `scripts/validate.js` | 10 局对冻结版 gemini 验证 CLI |
| `scripts/tournament.js` | 1v1 循环赛 + 混战 CLI |
| `scripts/freeze.js` | 冻结清单 CLI |
| `public/render.js` | EventSource + 选手键盘卡片 + 开火检测 + Canvas 绘制 + 「加入战斗」与键盘操控 + 赛后小结弹层 |
| `public/sound.js` | Web Audio 合成音效与开关偏好 |

## 修改指南

- **新手感数值**：只改 `constants.js`，再跑 `npm run selftest`。
- **新规则/状态**：先改 `engine.tick` 的状态机，再补测试，最后更新 `spec.md` 与 `README.md`。
- **策略接口/helper**：同步更新 `src/strategy/sandbox.js`、`src/views.js`、`prompts/PROMPT_template.md`、`strategies/README.md`，并补沙箱断言。
- **评测/公平性**：改 `src/strategy/arena.js` 时保持固定种子、座位轮换、每局新沙箱；报告按实际回合数算胜率。
- **冻结**：策略验证通过后运行 `npm run freeze`；不要手工编辑 `manifest.sha256.json`。
- **前端**：快照约 30Hz 到达，DOM 面板节流，Canvas 用 `requestAnimationFrame` 插值绘制。
- 中文 UI 文案；代码注释保持简短中文。ESM（`"type": "module"`），不使用第三方运行时依赖。

## 已知边界（本期非目标）

弹匣/换弹、可摧毁障碍、道具、缩圈、ELO/回放、跨设备联机（多人类席位同场）、RL 训练。不要顺手扩这些功能。
