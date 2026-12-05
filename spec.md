# 大模型坦克大战 · 策略竞技场规格（spec.md）

> 原型：《坦克动荡》（Tank Trouble）类迷宫坦克。
> 玩法：模型写一次策略代码，服务器 60Hz 执行；浏览器观战；无头评测支持 10 局对指定基准策略验证、1v1 循环赛和全员混战。

---

## 1. 目标与范围

### 1.1 目标

1. 本地一条命令启动游戏服务器与观战页面。
2. 模型产出一个 `strategies/<name>.js`，服务器每个 tick 调用 `decide(obs, state)`。
3. 策略以 **60Hz（16.7ms）** 控制坦克，能做出逐 tick 的瞄准、预判、躲弹和寻路。
4. 无头 CLI 能复现地跑验证赛和锦标赛，输出胜负、击杀、自杀、错误、耗时和源码哈希。
5. `strategies/manifest.sha256.json` 冻结策略源码，支持验证后只修 bug 的赛制。
6. （v2）玩家在页面「加入战斗」，场上新增一辆自己的坦克，用键盘（方向键 / WASD + 空格）与 AI 同场对战。

### 1.2 非目标

- 道具、缩圈、弹匣、可摧毁障碍。
- 跨设备联机（多个人类席位同场对战）。
- 模型在比赛中通过 MCP/HTTP 实时操控坦克（人类席位是唯一允许实时输入的通道）。
- RL 训练、ELO、回放播放器。

---

## 2. 总体架构

```text
strategies/*.js ──读取/编译──▶ src/strategy/sandbox.js（node:vm）
                                      │ 每 tick: JSON 快照 → decide(obs, state)
                                      ▼
                            src/game/engine.js（60Hz 权威模拟）
                                      │
                              ┌───────┴────────┐
                              ▼                ▼
                     src/server.js       src/strategy/arena.js
                     HTTP + SSE 30Hz     无头 validate/tournament
                              │
                              ▼
                     public/ Canvas 观战
```

- **引擎**：唯一权威状态源，纯逻辑、不依赖 IO。
- **沙箱**：把策略源码放进 vm；传入 JSON 快照，返回虚拟按键；不能用 `require`/`process`/`fetch`/`Date`。
- **服务器**：加载 `strategies/` 名单、驱动 60Hz 循环、广播观战快照、提供开始/暂停/重置。
- **评测模块**：直接创建引擎和沙箱，不经过 HTTP；用于验证赛和锦标赛。
- **浏览器**：观战；v2 起可通过「加入战斗」用键盘操控一辆人类席位坦克（按键经 `/api/input` 刷新，经 SSE 看场面）。

### 2.1 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js ≥ 20 |
| 服务器 | 原生 `node:http`、SSE |
| 引擎 | 手写固定步长 60Hz |
| 策略沙箱 | `node:vm` + `node:crypto` |
| 前端 | 单页 HTML + Canvas 2D + 原生 JS |
| 依赖 | 运行时零第三方依赖 |

---

## 3. 游戏规则

### 3.1 场地与地图

- 画布 1280×800；外围封闭边框。
- 地图风格由 `MAP_STYLE` 选择（种子可复现）；墙为水平/垂直线段，厚度 8px，端点圆角；不可摧毁。
  - `maze`（默认）迷宫：**递归分割**，每道墙留 110px 门洞，切分线距区域两端 ≥120px，区域 ≥300×200 才继续分割，最多 8 层；出生点在四角（见下）。若某个出生点被墙封死（禁墙椭圆吃掉门洞），用同一 rng 续跑下一张图，直到全部出生点互通；同 seed 仍唯一确定。
  - `open` 开阔混战：边界墙 + 最多 10 组短墙掩体（每组 50–160px，按两条中线镜像成 4 段，最多 40 段）；掩体离边界 ≥70px、离中线 ≥45px、彼此间距 ≥60px，不形成房间，所有出生点互相可达。单次随机放置凑不满组数时整图重试（rng 连续推进，同 seed 仍唯一确定）；3/5 席因禁墙区较大可能落到 8 组左右。
- **中心椭圆出生点**（`open` 风格）：所有席位沿中心椭圆（半轴 360×230，自左上 −135° 起）等距分布并朝向场地中心，开局即进入交火距离；以 5 人为例，相邻最近约 275px。
- **maze 地图出生点**：前 3 席固定于角落区域，面朝场内：
  - P0 `(90, 90)`，45°
  - P1 `(1190, 90)`，135°
  - P2 `(90, 710)`，−45°
- 第 4 席补右下角 `(1190, 710)`，225°；第 5 席起沿场地四周等距分布并朝向中心。
- 生成墙体时避开**所有**出生点周围 100px 的禁墙区。

### 3.2 坦克

| 参数 | 值 |
|---|---|
| 碰撞半径 | 14px |
| 前进/后退速度 | 110px/s |
| 旋转速度 | 150°/s |
| 开火冷却 | 0.5s |
| 炮口偏移 | 车头前 20px |
| 车身 | 26×26 圆角方形 + 炮管 + 白圈徽记 + 名称 |

- 虚拟按键语义：`up`/`down` 同时为真停车；`left`/`right` 同时为真不转。
- 移动采用轴分离步进，允许沿墙滑动；坦克之间做软碰撞分离。

### 3.3 子弹

| 参数 | 值 |
|---|---|
| 速度 | 320px/s |
| 半径 | 4px |
| 最大反弹次数 | 5 次（随后消失） |
| 伤害 | 一击必杀 |
| 自伤 | 0 次反弹时免疫；反弹后可击中发射者 |

- 撞墙按墙面轴向反射：垂直墙翻转 `vx`，水平墙翻转 `vy`。
- 子弹以 ≤3px 子步推进，避免穿墙。
- 观战中子弹为黑色小圆点。

### 3.4 回合与计分

```
waiting ──(≥2 参赛者)──▶ countdown(3s) ──▶ playing
   ▲                                        │
   │                              ┌─────────┴─────────┐
   │                              │ 仅剩 1 辆存活      │ 超时 60s
   │                              ▼                   ▼
   │                        round_over(2s) ◀──────────┘
   │                              │
   │              ┌───────────────┴──────────────┐
   │              ▼                              ▼
   │        某席位达 5 分                   未达 5 分
   │              │                              │
   │        match_over                     下一回合 countdown
   │
   └── reset
```

- 回合开始：所有参赛坦克复活，子弹清空，倒计时 3 秒。
- 回合结束：活到最后者 +1 分；同归于尽或超时无人得分。
- 整场结束：某席位先到 `SCORE_TO_WIN`（默认 5）分。
- 验证赛和锦标赛里 1 局 = 1 回合（`scoreToWin: 1`）。

---

## 4. 策略接口

### 4.1 文件契约

`strategies/<name>.js`，不写 `import`/`export`：

```js
function init(info) {
  // 可选；每回合开始一次
}

function decide(obs, state) {
  return { up: false, down: false, left: false, right: false, fire: false };
}
```

- `state`：本回合专属空对象，每回合重置；用于跨 tick 记忆。
- `init(info)`：可选；`info = { id, name, seat, round, mode, state, arena, constants }`。
- `decide` 必须同步；引擎只会在 `phase === playing` 且坦克存活时调用。
- `fire: true` 是请求，冷却由引擎裁决。
- 连续错误达到 `STRATEGY.maxConsecutiveErrors`（30）时本回合停用，下回合恢复。

### 4.2 `obs`

```js
{
  me, time, round, phase, time_left?, countdown?,
  arena: { width, height },
  constants: { ARENA, TANK, BULLET, WALL_THICKNESS },
  walls: [[x1, y1, x2, y2], ...],
  tanks: [{
    id, name, me, alive, x, y,
    angle,        // 度，0..360，0=右，顺时针为正
    speed,        // 有符号速度 px/s
    throttle, turn, canFire,
    distance, bearing_deg,   // 相对自己；正数=右侧
  }],
  bullets: [{ x, y, vx, vy, dir_deg, owner, bounces_left }],
  scores: [{ id, name, score }],
  events: [string],
}
```

- 坐标原点在左上角，x 向右、y 向下。
- `bearing_deg` 归一化到 `(-180, 180]`，正数表示目标在右侧。
- `obs` 是 JSON 快照；策略修改它不会影响引擎。

### 4.3 沙箱 helper

| helper | 说明 |
|---|---|
| `normDeg(a)` | 归一到 `[0, 360)` |
| `angleDiff(from, to)` | `to` 相对 `from` 的差，`(-180, 180]`，正数=右转 |
| `deg(rad)` / `rad(deg)` | 角度/弧度互转 |
| `dist(x1, y1, x2, y2)` | 距离 |
| `lineBlocked(x1, y1, x2, y2, margin=6, walls=obs.walls)` | 视线是否被墙挡 |
| `circleHitsWalls(x, y, r, walls=obs.walls)` | 圆是否碰墙 |
| `nextWaypoint(x, y, lookahead=3)` | 基于引擎 nav 网格的下一个路径点 `[x, y]` 或 `null` |
| `log(...args)` | 最多保留 20 条，报告中可读 |

### 4.4 执行顺序

每个 tick：

1. `decide(obs, state)`；
2. 转向（150°/s）；
3. 沿新朝向移动（110px/s）；
4. 坦克软分离；
5. 开火；
6. 子弹子步推进、反弹、命中判定。

开火使用**转向、移动后的位姿**。策略若在本 tick 同时转向和开火，子弹角度是转向后的角度。

### 4.5 沙箱限制

| 项 | 值 |
|---|---|
| 单次 `decide` 硬超时 | 10ms |
| 单次 `init` 硬超时 | 100ms |
| 单文件大小上限 | 64KB |
| 连续错误停用阈值 | 30 |
| `obs.events` 条数 | 12 |
| `log` 保留条数 | 20 |

- 无 `require` / `process` / `fetch` / `setTimeout` / `Date` / `console`。
- `Math.random` 使用种子化实现；同一 seed 可复现。
- `vm` 不是安全边界，只运行可信策略文件。

---

## 5. HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/events` | SSE，30Hz 观战快照；首帧含地图 |
| POST | `/api/start` | 开始/下一场 |
| POST | `/api/pause` | `{paused?: boolean}` 切换或设置暂停 |
| POST | `/api/reset` | 清空比分并回到 waiting |
| POST | `/api/join` | `{name}` 加入人类席位：重置对局后新增一辆坦克，返回 `{token, seat, name, color}`；名称非法 / 重名 / 无空席 → 409 |
| POST | `/api/attach` | `{token}` 页面刷新后重新附着；token 失效 → 401 |
| POST | `/api/input` | `{token, keys: {up,down,left,right,fire}}` 刷新人类席位按键；token 无效 → 401 |
| POST | `/api/leave` | `{token}` 退出并释放席位 |
| GET | `/*` | 静态文件（public/） |

- 服务默认只监听 `127.0.0.1`。
- 不放模型在环的 token、心跳和实时动作接口；比赛输入只来自策略文件，人类席位是唯一例外（必须带 join 时发放的 token）。
- 人类席位按键超过 `HUMAN.inputStaleMs`（1s）未刷新即停车，防止页面关闭后坦克继续行驶。

### 5.1 SSE 快照

```jsonc
{
  "phase": "playing",
  "round": 2,
  "maxPlayers": 5,
  "humanSeats": 1,
  "countdown": null,
  "timeLeft": 41.3,
  "paused": false,
  "matchWinner": null,
  "players": [{
    "seat": 0, "name": "claude", "color": "#2a9d5c",
    "alive": true, "x": 640, "y": 400, "angle": 1.57,
    "cooldown": 0.2, "bot": false, "human": true, "score": 1,
    "kills": 2, "deaths": 1, "suicides": 0,
    "lastAction": "code: forward + left",
    "error": null,
    "strategy": {
      "name": "claude", "hash": "…", "calls": 1234,
      "errors": 0, "timeouts": 0, "avgMs": 0.12, "maxMs": 2.4,
      "disabled": false
    }
  }],
  "bullets": [{ "x": 100, "y": 200, "angle": 0.7, "bouncesLeft": 4 }],
  "particles": [],
  "events": [{ "t": 1730000000000, "type": "kill", "text": "claude 击毁 gpt" }],
  // 仅 phase = "match_over" 时出现；其余阶段为 undefined
  "summary": {
    "winner": "claude",
    "rounds": 5,
    "durationSec": 161,
    "players": [{
      "seat": 0, "name": "claude", "color": "#2a9d5c",
      "score": 5, "kills": 7, "deaths": 2, "suicides": 0,
      "human": false, "bot": false, "rank": 1
    }]
  },
  "map": { "walls": [[0, 0, 1280, 0], "..."] }
}
```

- `kills` / `deaths` / `suicides` 是**按场统计**：每场第一回合开始（`beginMatch`）清零，重开一场不会带入上一场数据。
- `summary.players` 按积分 → 击杀 → 死亡少 → 席位排序，`rank` 从 1 开始；`durationSec` 为本场开始（第一回合倒计时）到结束的模拟时间。

`map.walls` 仅在连接建立时发送一次。

---

## 6. 引擎实现

### 6.1 固定步长

- `TICK_HZ = 60`，`DT = 1/60s`；`setInterval` 驱动，累计真实时间补偿，上限 8 步/次。
- `engine.tick(dt)` 纯逻辑，不依赖 IO。
- 策略作为 controller 注入引擎；引擎不 import 沙箱或 views。

### 6.2 每 tick 顺序

1. 按 `phase` 推进计时器。
2. `playing`：
   - 每辆存活坦克：策略/Laika 决策 → 转向 → 移动 → 冷却递减；
   - 坦克两两软碰撞分离；
   - 处理本 tick 的开火请求；
   - 子弹子步进、反弹、命中；
   - 死亡与回合胜负判定；
   - 粒子更新、事件裁剪。
3. 服务器每 2 tick 组装快照交给 SSE。

### 6.3 碰撞

- 圆 vs 轴对齐线段：点到线段距离 < `r + 4`（半墙厚）即碰撞。
- 坦克移动：位移拆成 ≤4px 子步，x/y 分轴尝试，允许贴墙滑动。
- 子弹：位移拆成 ≤3px 子步；撞墙按墙轴翻转速度分量、反弹次数 +1。
- 子弹命中坦克：距离 < `TANK.radius + BULLET.radius`；发射者在 0 次反弹时免疫。

### 6.4 事件与统计

- `kill`：`"{shooter} 击毁 {victim}"` 或 `"{victim} 被自己的弹片击中"`。
- `round_start` / `round_end` / `match_end` / `strategy_error`。
- 每位玩家统计 `kills` / `deaths` / `suicides` 与策略 `calls` / `errors` / `timeouts` / `totalMs` / `maxMs`。
- 事件同时写入 `logs/match-<ts>.jsonl` 和 SSE 快照。

---

## 7. 观战前端

- 顶部栏：标题、SSE 状态点、回合数、计时/倒计时、阶段、加入战斗、开始/暂停/重置、音效开关（快捷键 M，偏好存 localStorage）。
- 加入战斗（v2）：点击后提示输入坦克名字 → `POST /api/join`（服务端重置对局并新增人类席位）→ 按钮变为「退出战斗」（`POST /api/leave`）。token 存 `sessionStorage`，刷新页面后 `/api/attach` 恢复。`humanSeats` 为 0 时按钮禁用。
- 键位：方向键或 `WASD` 移动 / 转向，空格开火（按住连发，受 0.5s 冷却限制）；按键变化立即发送，加入期间每 150ms 重发一次作为心跳，窗口失焦时松开所有键。
- 主画布：白色场地 + 深灰墙线 + 坦克 + 黑点子弹 + 爆炸粒子 + 炮口火光 + 名称；自己的坦克带虚线描边环。
- 右侧选手卡：色块、名称、比分、击杀/阵亡/自毁、策略错误；人类席位带「你」标签；键盘可视化 ↑↓←→ 对应快照 `throttle`/`turn`，开火键在检测到开火时闪烁，底条为装填进度（`cooldown / fireCooldown`）。
- 开火检测：同一回合内 `cooldown` 跳升即视为开火；`alive` 由真变假视为击毁。
- 赛后小结（v3）：整场结束（`match_over`）时中央弹层换成小结卡片——冠军、回合数、用时、名次表（积分/击杀/死亡/自杀），人类席位整行高亮并显示「你排第 N / M 名」，底部「再来一局」直接调 `/api/start`。数据全部来自快照 `summary`，前端不自行累计。
- 音效：`public/sound.js` 用 Web Audio 合成开火与击毁声，按坦克横坐标左右声像；默认关闭，需用户手势开启。
- 快照 30Hz 到达；键盘卡片按帧原地更新，顶栏/覆盖层节流，Canvas 用 `requestAnimationFrame` 绘制。
- 所有用户可控文本用 `textContent`/DOM API 渲染，禁止拼 `innerHTML`。

---

## 8. 评测与赛制

### 8.1 验证赛

```bash
npm run validate -- --strategy strategies/claude.js --games 10 \
  --seed 20260101 --out validation/claude.json
```

- 对手固定为 `strategies/gemini.js`（原名 `gemini-4-hydrogen`），开赛前校验基准 SHA-256，报告记录对手及其哈希。不能用基准与自己对战。
- 1 局 = 1 回合；每局轮换出生位；固定种子序列。
- 报告：胜/平/负、胜率、击杀、死亡、自杀、错误、超时、平均/最大耗时、sha256。
- 近距离对峙统计 `standoff`（每局 `players[]` 与 `summary[]` 均有，只读不影响模拟；阈值见 `STANDOFF`）：`closeSec` 与最近敌车射线通且 ≤200px 的秒数；`aimedSec` 其中冷却就绪且炮管误差 ≤ 0.5×asin(18/d) 的秒数；`heldSec` 其中未开火的秒数；`longestQuietSec` 近距有射线时最长连续不开火秒数（汇总取最大）。
- 策略运行错误或超时 → 退出码 1。

### 8.2 锦标赛

```bash
npm run tournament -- --games 20 --seed 20260101 --json validation/tournament.json
```

- 加载 `strategies/*.js`（或 `--only` 指定）。
- 1v1 循环赛：每对 N 局，交换座位。
- 全员混战：N 局，轮换座位，同场人数 = 全部参赛策略（3 个起）。
- 按实际回合数算胜率：`wins / rounds`；平局/超时单独统计。
- 报告每对胜负矩阵、混战排名、击杀/死亡/自杀、错误/超时、耗时、哈希。

### 8.3 冻结

```bash
npm run freeze
npm run freeze -- --check
```

- 清单 `strategies/manifest.sha256.json` 记录每个策略的 sha256、字节数、冻结时间。
- `--check` 发现修改、删除、新增即退出 1。
- 赛制约定：验证后只允许修 bug；每次修复需记录原因、重新验证、重新冻结。

### 8.4 公平性

- 所有策略拿同一份 `obs`，没有隐藏信息。
- 每局新建沙箱，模块级状态不跨局泄漏；回合内 `state` 每回合重置。
- 座位轮换：参与者整体旋转，尽量让每个策略在每个出生点出场次数相同。
- 固定种子，结果可复现。
- Laika 使用同一 60Hz tick，不使用额外特权。

---

## 9. 配置

`.env` / 环境变量（均可选）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 3000 | 游戏服务器端口 |
| `HOST` | 127.0.0.1 | 监听地址 |
| `MAX_PLAYERS` | 0 | 席位上限；0=自动（策略数 + `LAIKA_SEATS`） |
| `SCORE_TO_WIN` | 5 | 先到几分赢得整场 |
| `ROUND_SECONDS` | 60 | 单回合时限 |
| `AUTO_START` | 1 | 满 2 人自动开始 |
| `STRATEGY_ROSTER` | 空 | 逗号分隔的策略名单；空=扫描 `strategies/*.js` |
| `LAIKA_SEATS` | 0 | 额外加入几个 Laika 机器人 |
| `HUMAN_SEATS` | 1 | 为浏览器玩家预留的席位；0 = 纯观战（容量与 v1 一致） |
| `MAP_SEED` | tank-trouble | 地图种子 |
| `MAP_STYLE` | maze | 地图风格：`maze` 迷宫（默认，角落出生）/ `open` 开阔混战（实机与 validate/tournament 共用） |
| `LOG_DIR` | ./logs | 对局事件 JSONL 目录 |

---

## 10. 验证清单

| # | 场景 | 期望 |
|---|---|---|
| 1 | `npm run selftest` | 地图/物理/回合/沙箱/评测/冻结断言全绿 |
| 2 | `STRATEGY_ROSTER=strategies/example.js LAIKA_SEATS=1 npm start` | 示例策略和 Laika 自动开局，页面正常渲染 |
| 3 | `npm run validate -- --strategy strategies/example.js --games 10` | 输出 10 局结果与汇总，退出码 0 |
| 4 | `npm run tournament -- --games 10` | 两个以上策略时输出 1v1 矩阵和混战排名 |
| 5 | `npm run freeze && npm run freeze -- --check` | 生成清单并通过校验；改文件后校验失败 |
| 6 | 沙箱异常 | 死循环触发超时；连续错误后停用；引擎不崩 |
| 7 | 策略视图 | 完整墙体、全部坦克/子弹；修改快照不影响引擎 |
| 8 | 观战页 | SSE 30Hz；侧栏显示每名选手键盘可视化、比分、战绩；音效开关可用；整场结束后弹出赛后小结（名次表）与「再来一局」 |
| 9 | 加入战斗 | 点击 → 输入名字 → 对局重置并自动开局；方向键/WASD 移动、空格连发；刷新页面仍可操控；退出后席位释放；关闭页面 1s 内坦克停车 |
| 10 | `HUMAN_SEATS=0` | 加入按钮禁用，容量与观战行为与 v1 一致 |

---

## 11. 文件清单

```text
tank/
├── package.json
├── .env.example
├── spec.md / README.md / CLAUDE.md / PROTOCOL.md
├── prompts/PROMPT_template.md
├── strategies/
│   ├── example.js
│   ├── README.md
│   └── manifest.sha256.json
├── src/
│   ├── config.js
│   ├── server.js
│   ├── views.js
│   ├── human-seats.js
│   ├── game/{constants,map,entities,engine}.js
│   └── strategy/{sandbox,loader,arena,manifest}.js
├── scripts/{validate,tournament,freeze,cli-utils}.js
├── public/{index.html,style.css,render.js,sound.js}
├── test/selftest.js
├── validation/          # 运行时生成
└── logs/                 # 运行时生成
```
