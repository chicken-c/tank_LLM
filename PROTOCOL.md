# 赛制协议（组织者用）

本文件说明如何组织“多模型写一次策略、与指定基准策略验证 10 局、冻结后只修 bug”的比赛。

## 1. 题目分发

- 每个参赛模型收到**完全相同**的 [prompts/PROMPT_template.md](prompts/PROMPT_template.md)，把其中的 `{{NAME}}` 替换为该模型的参赛名。
- 参赛名建议使用小写：`claude`、`gpt`、`deepseek`。
- 模型只交付一个文件：`strategies/<name>.js`。
- 不允许模型在比赛中通过 MCP、HTTP 或任何实时接口操控坦克；比赛时只有策略代码在跑。

## 2. 收卷与目录

```
strategies/
├── claude.js
├── gpt.js
├── deepseek.js
├── example.js
└── manifest.sha256.json   # npm run freeze 生成
validation/
├── claude.json            # npm run validate --out 生成
├── gpt.json
└── deepseek.json
```

- 文件名（去掉 `.js`）就是策略名，也是报告里的名字。
- 不要修改其他策略的文件；每个文件独立加载。

## 3. 10 局验证

每个待验证策略单独与 `strategies/gemini.js`（原名 `gemini-4-hydrogen.js`）打 10 局。验证脚本锁定基准源码 SHA-256；文件缺失或版本不符时直接失败，不回退到 Laika。基准本身不做自对战验证。

```bash
npm run validate -- \
  --strategy strategies/claude.js \
  --games 10 \
  --seed 20260101 \
  --out validation/claude.json
```

- 1 局 = 1 回合（60s 上限）。
- 固定种子；每局交换出生位置，消除出生点偏差。
- 报告包含：胜/平/负、胜率、击杀、死亡、自杀、错误、超时、平均/最大决策耗时、源码 sha256。
- 退出码为 1 表示策略有运行错误或超时；先让模型修到 0 再进入下一步。
- 所有策略必须使用**同一个 `--seed` 和同样的局数**，成绩才可比较。

## 4. 冻结

验证通过后立即冻结：

```bash
npm run freeze
npm run freeze -- --check
```

- `strategies/manifest.sha256.json` 记录每个策略的 sha256、字节数和冻结时间。
- 之后任何人改动策略，`--check` 都会失败。
- 冻结清单是审计手段，不判断改动意图；是否算“修 bug”由组织者记录。

## 5. 只修 bug 规则

- 验证后只允许修复崩溃、超时、非法返回值、明显的逻辑错误。
- 不允许借修复之名调整参数、增加策略、提升胜率。
- 每次修复必须：
  1. 在提交记录里写明 bug 和修复内容；
  2. 重新跑 10 局验证；
  3. 重新 `npm run freeze`，并保留旧报告供对比。
- 如果修复改变了策略行为且无法证明只是修 bug，按新策略处理。

## 6. 正式比赛

```bash
# 全部策略：1v1 循环赛 + 全员混战
npm run tournament -- --games 20 --seed 20260101 --json validation/tournament.json

# 只看指定策略
npm run tournament -- --only claude,gpt,deepseek --games 20
```

- 1v1：每对策略打 N 局，交换出生位。
- 混战：3 个策略同场 N 局，轮换出生位。
- 固定种子，可复现。
- 胜率按**实际进行的回合数**计算：`wins / rounds`，不用“场次 × 5”之类的分母。
- 平局/超时不算赢；报告会单独列出。
- 报告同时给出击杀、死亡、自杀、错误、超时、平均/最大决策耗时和源码哈希。

## 7. 公平性说明

- 所有策略拿到同一份 `obs`（完整地图、全部坦克与子弹），没有隐藏信息。
- 每局新建沙箱，策略的模块级状态不跨局泄漏；回合内 `state` 每回合重置。
- 座位轮换：每局参与者整体旋转，尽量让每个策略在每个出生点出场次数相同。
- 种子固定：同一份报告可以用相同参数复现。
- 引擎 60Hz，策略每 tick 调用一次；Laika 也按同一 tick 调用，不使用额外特权。

## 8. 安全边界

- 策略在 `node:vm` 中运行，传入的是 JSON 快照，不能直接改引擎对象。
- 但 `vm` **不是安全边界**：只运行你信任的模型产出的文件；不要运行来源不明的代码。
- 策略不能访问网络、文件系统、`process`、`require`、`Date`；`Math.random` 已种子化。
- 如果将来要运行不可信代码，应改为 worker/子进程，并加 CPU/内存限制。

## 9. 结果解读

- 本比赛比较的是**这些具体程序**，不是模型的综合能力。
- 1v1 和全员混战可能给出不同排名：偏防守的策略在混战中更占优，偏进攻的策略在 1v1 中更占优。
- 样本量有限时，几个百分点的差距不应当作强结论；报告里会给出局数、座位分布和哈希。
