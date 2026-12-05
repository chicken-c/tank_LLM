# 大模型坦克大战 · 策略竞技场

模型写一次策略代码，游戏服务器每 tick 调用它，浏览器实时观战。策略不是“每次问模型下一步怎么走”，而是模型产出的一个 JS 文件；比赛时模型不在回路里，所以坦克能按 **60Hz（16.7ms）** 反应。

**v2 新增**：在页面点「加入战斗」，输入坦克名字，就能用键盘（方向键 / WASD + 空格）操控一辆自己的坦克，和各模型的策略同场对战。

**v3 新增**：整场结束弹出赛后小结——名次表、每个人的积分 / 击杀 / 死亡、本场回合数与用时；下场玩过的话会直接告诉你「你排第几」，点「再来一局」即可续场。

- 服务端：Node.js 原生 `http`，60Hz 固定步长权威模拟，SSE 推送
- 策略：`strategies/*.js`，定义 `decide(obs, state)`
- 正式验证基准：冻结版本的 [gemini.js](strategies/gemini.js)（原名 `gemini-4-hydrogen`）
- 赛制：与指定基准打 10 局验证、1v1 循环赛 + 全员混战、sha256 冻结
- 前端：单页 Canvas 观战，无构建步骤

规则与引擎见 [spec.md](spec.md)，给模型的同题提示词见 [prompts/PROMPT_template.md](prompts/PROMPT_template.md)，组织流程见 [PROTOCOL.md](PROTOCOL.md)。

---

## 快速开始

```bash
npm install
STRATEGY_ROSTER=strategies/example.js LAIKA_SEATS=1 npm start
```

打开 <http://localhost:3000>。示例策略 `strategies/example.js` 会和 Laika 打一场。

不指定名单时，服务器会加载 `strategies/` 下全部 `.js`（放几个就是几辆坦克）。

想亲自下场：点击顶栏「加入战斗」，输入坦克名字，对局会重置并加入一辆你的坦克——方向键或 `WASD` 移动 / 转向，空格开火（按住连发）。再点「退出战斗」即可回到观战。

也可以放两个以上策略文件，服务器启动时自动加载：

```bash
cp my-claude.js strategies/claude.js
cp my-gpt.js strategies/gpt.js
npm start
```

指定参赛名单：

```bash
STRATEGY_ROSTER=claude,gpt,deepseek npm start
STRATEGY_ROSTER=strategies/claude.js,strategies/gpt.js LAIKA_SEATS=1 npm start
```

---

## 策略接口

文件里不要写 `import` / `export`，直接定义函数：

```js
function init(info) {
  // 可选：每回合开始调用一次
  // info = { id, name, seat, round, mode, state, arena, constants }
}

function decide(obs, state) {
  // 每 tick（60Hz）调用；state 是本回合专属空对象
  return {
    up: false,     // 前进
    down: false,   // 后退
    left: false,   // 逆时针
    right: false,  // 顺时针
    fire: false,   // 请求开火（0.5s 冷却由引擎裁决）
  };
}
```

- `up`/`down` 同时为真 → 停车；`left`/`right` 同时为真 → 不转。
- `obs` 包含完整地图、全部坦克与子弹；字段与 helper 见 [prompts/PROMPT_template.md](prompts/PROMPT_template.md)。
- 引擎顺序：`decide` → 转向 → 移动 → 坦克分离 → 开火 → 子弹推进。开火使用转向、移动后的位姿。
- 策略在 `node:vm` 沙箱中运行；拿到的只是 JSON 快照，改不动引擎。**vm 不是安全边界，只跑可信文件。**
- 单次 `decide` 硬超时 10ms；平均建议 < 0.5ms。连续 30 次错误后本回合停用，下回合恢复。

示例见 [strategies/example.js](strategies/example.js)。

---

## 命令

```bash
# 引擎 + 沙箱 + 评测自测（无网络，必须全绿）
npm run selftest

# 一个策略 vs 冻结基准 gemini，10 局验证（固定种子、每局换出生位）
npm run validate -- --strategy strategies/example.js --games 10 \
  --seed 20260101 --out validation/example.json

# 全部策略：1v1 循环赛 + 全员混战
npm run tournament -- --games 20 --seed 20260101

# 只跑指定策略
npm run tournament -- --only claude,gpt,deepseek --games 20

# 冻结策略 / 校验冻结后是否被改动
npm run freeze
npm run freeze -- --check
```

`validate` 额外输出「近距离对峙」统计（报告字段 `standoff`）：200px 内射线通、已对准且冷却就绪却未开火的秒数 `heldSec`，以及近距最长连续不开火秒数 `longestQuietSec`，用于发现对峙拖平局。

`validate` / `tournament` 失败（策略崩溃、超时、加载失败）时退出码为 1，适合作为提交检查。

---

## 规则速览

- 场地 1280×800，默认**迷宫地图**（递归分割、墙留门洞，四角出生）；`MAP_STYLE=open` 可切到开阔混战图（中心出生）。墙厚 8px，墙不可摧毁。
- 至少 2 辆坦克，席位不设硬上限：`strategies/*.js` 全部入场，`LAIKA_SEATS` 计入同场人数，另为玩家预留 `HUMAN_SEATS` 个席位；可用 `MAX_PLAYERS` 限制。坦克半径 14px，速度 110px/s，转速 150°/s，开火冷却 0.5s。
- 人类席位与 AI 坦克规则完全相同；关闭页面或断开超过 1s，坦克自动停车。
- 子弹 320px/s、半径 4px、最多反弹 5 次、一击必杀；0 次反弹不会伤到自己，反弹后可以。
- 单回合 60s；活到最后得 1 分；超时/同归于尽平局。
- 先到 `SCORE_TO_WIN`（默认 5）分赢得整场；验证和锦标赛里 1 局 = 1 回合。
- 出生点：前 3 席固定 `(90,90) 45°`、`(1190,90) 135°`、`(90,710) −45°`；第 4 席在右下角 `(1190,710) 225°`；更多席位沿场地四周等距分布并朝向中心。所有出生点周围 100px 禁墙。
- 坐标原点在左上角，x 向右、y 向下；角度 0=右、顺时针为正。

---

## 配置

复制 `.env.example` 为 `.env` 后按需修改（也可直接用环境变量）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 3000 | 游戏服务器端口 |
| `HOST` | 127.0.0.1 | 监听地址 |
| `MAX_PLAYERS` | 0 | 席位上限；0=自动（全部策略 + Laika 都入场） |
| `SCORE_TO_WIN` | 5 | 先到几分赢下整场 |
| `ROUND_SECONDS` | 60 | 单回合时限 |
| `AUTO_START` | 1 | 满 2 人自动开始 |
| `STRATEGY_ROSTER` | 空 | 逗号分隔的策略名单；留空扫描 `strategies/*.js` |
| `LAIKA_SEATS` | 0 | 额外加入几个内置 Laika 机器人 |
| `HUMAN_SEATS` | 1 | 为浏览器玩家预留的席位；0 = 纯观战 |
| `MAP_SEED` | tank-trouble | 地图种子 |
| `MAP_STYLE` | maze | 地图风格：`maze` 迷宫 / `open` 开阔混战 |
| `LOG_DIR` | ./logs | 对局事件 JSONL 目录 |

---

## 架构

```text
strategies/*.js ──加载/编译──┐
                             ▼
                    ┌───────────────────────┐
                    │  src/strategy/sandbox │  60Hz 调用 decide(obs, state)
                    │  node:vm + JSON 快照   │
                    └───────────┬───────────┘
                                ▼
                    ┌───────────────────────┐
                    │  src/game/engine.js   │  权威状态、物理、回合
                    └───────────┬───────────┘
                                │ SSE 30Hz
                                ▼
                    ┌───────────────────────┐
                    │  public/ Canvas 观战   │
                    └───────────────────────┘
```

- `src/game/engine.js` 是唯一权威状态源，纯逻辑、不依赖 IO。
- `src/strategy/sandbox.js` 把策略源码放进 vm，每 tick 传入 JSON 快照，返回虚拟按键。
- `src/server.js` 只做名单加载、路由、SSE 和步长累加；人类席位的加入 / 按键 / 退出由 `src/human-seats.js` 以 token 管理，按键只是刷新 `player.input`，不绕过引擎。
- `npm run validate` / `npm run tournament` 不经过 HTTP，直接用引擎跑无头评测。

---

## 目录

```text
tank/
├── package.json
├── .env.example
├── spec.md / README.md / CLAUDE.md / PROTOCOL.md
├── prompts/PROMPT_template.md   # 给参赛模型的同题提示词
├── strategies/
│   ├── example.js
│   ├── README.md
│   └── manifest.sha256.json     # npm run freeze 生成
├── src/
│   ├── config.js
│   ├── server.js
│   ├── views.js
│   ├── human-seats.js            # 人类席位 token 管理
│   ├── game/{constants,map,entities,engine}.js
│   └── strategy/{sandbox,loader,arena,manifest}.js
├── scripts/{validate,tournament,freeze,cli-utils}.js
├── public/                      # index.html / style.css / render.js / sound.js
├── test/selftest.js
├── validation/                  # npm run validate --out 生成
└── logs/                        # 运行时生成
```

---

## 常见问题

**为什么别人的 AI 能毫秒级操作？**

因为模型只写一次代码，比赛时是代码在 60Hz 循环里跑，模型不在实时回路里。本项目同理：模型延迟只影响“写策略”，不影响“开坦克”。

**为什么策略被停用了？**

单次 `decide` 超过 10ms、抛异常、或连续 30 次出错，本回合会停用。检查死循环、超大循环、`Date`/`require` 等禁用 API；跑 `npm run validate` 看错误和最大耗时。

**Laika 是什么？**

内置基准机器人，使用引擎里的 `botThink`：追最近敌人、带提前量瞄准、视线检测、简单寻路和卡住检测。可用 `LAIKA_SEATS` 加入实机对局，不作为正式验证对手。

**平局太多怎么办？**

单回合 60s 超时算平局；这是规则。策略需要主动接近并结束战斗，或者和对手约定更短的 `ROUND_SECONDS`。

**如何保证“验证后只修 bug”？**

`npm run freeze` 生成 `strategies/manifest.sha256.json`；之后 `npm run freeze -- --check` 会因任何改动失败。清单只能发现改动，是否算 bugfix 需要组织者记录。

**可以运行不可信策略吗？**

不建议。vm 只提供隔离环境，不是安全边界；不要运行来源不明的代码。

**改 60Hz 会影响手感吗？**

速度、转速都按秒定义（px/s、deg/s），提高 tick 率只提高采样率，不改变每秒移动距离。Laika 的卡住阈值和测试循环次数已经按 60Hz 调整。

**能加道具、缩圈吗？**

道具和缩圈本期非目标；同场人数不设上限，放几个策略文件就有几辆坦克（`MAX_PLAYERS` 只用于压上限）。
