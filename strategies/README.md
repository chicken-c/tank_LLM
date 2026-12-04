# strategies/

每个 `.js` 文件就是一个参赛策略。服务器启动时默认加载本目录下所有 `.js`（最多 3 个），也可以用 `STRATEGY_ROSTER` 指定。

## 文件格式

不写 `import` / `export`，直接定义函数：

```js
function init(info) {
  // 可选：每回合开始调用一次
  // info = { id, name, seat, round, mode, state, arena, constants }
}

function decide(obs, state) {
  // 必须：每个 tick（60Hz）调用一次
  // state 是本回合专属空对象，每回合重置
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    fire: false,
  };
}
```

- `up` / `down` 同时为真 → 停车；`left` / `right` 同时为真 → 不转。
- `fire: true` 表示本 tick 请求开火，0.5s 冷却由引擎裁决。
- 引擎顺序：`decide` → 转向 → 移动 → 坦克分离 → 开火 → 子弹推进。开火使用转向、移动后的位姿。
- 只应读 `obs`、写 `state`；`obs` 是 JSON 快照，改它不会影响引擎。
- 平均决策 < 0.5ms，单次硬超时 10ms；同步函数，不要用 `fetch` / `require` / `process` / `Date`。
- 可用 helper：`normDeg`、`angleDiff`、`deg`、`rad`、`dist`、`lineBlocked`、`circleHitsWalls`、`nextWaypoint`、`log`。

完整规则和 `obs` 字段见 [prompts/PROMPT_template.md](../prompts/PROMPT_template.md)。

## 命令

```bash
# 与指定基准 gemini-4-hydrogen 打 10 局验证
npm run validate -- --strategy strategies/example.js --games 10 --out validation/example.json

# 全部策略的 1v1 循环赛 + 全员混战
npm run tournament -- --games 10

# 冻结 / 校验（验证后只允许修 bug）
npm run freeze
npm run freeze -- --check
```

## 命名

文件名去掉 `.js` 就是策略名，例如 `strategies/claude.js` → `claude`。一个文件只能注册一个策略。
