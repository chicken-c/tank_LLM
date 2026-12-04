// 局面检查：真实引擎 + 真实沙箱，逐条核对题目第三节的行为表。
// 每 tick 之后把敌车复活并复位（否则回合会因击杀立即结束、状态被冻结）。
import { GameEngine } from '../src/game/engine.js';
import { buildNavGrid } from '../src/game/map.js';
import { PHASE, TANK, DT } from '../src/game/constants.js';
import { loadStrategyFile } from '../src/strategy/loader.js';

const FILE = 'strategies/claude-opus-5.5.js';
const BORDER = [
  [0, 0, 1280, 0],
  [1280, 0, 1280, 800],
  [1280, 800, 0, 800],
  [0, 800, 0, 0],
];

function setup(walls) {
  const nav = buildNavGrid(walls);
  const engine = new GameEngine({
    seed: 'scenario',
    maxPlayers: 2,
    autoStart: false,
    scoreToWin: 99,
    roundSeconds: 60,
    walls,
    nav,
    spawns: [
      { x: 200, y: 400, angleDeg: 0 },
      { x: 600, y: 400, angleDeg: 180 },
    ],
  });
  const loaded = loadStrategyFile({ file: FILE, seed: 'scenario' });
  if (!loaded.ok) throw new Error(loaded.error);
  const a = engine.join({ name: 'subject' });
  engine.setStrategy(a.player, loaded.controller);
  const b = engine.join({ name: 'ghost' });
  engine.setStrategy(b.player, {
    name: 'ghost',
    hash: 'x',
    decide() {
      return { up: false, down: false, left: false, right: false, fire: false };
    },
  });
  engine.start();
  for (let g = 0; g < 1000 && engine.phase === PHASE.COUNTDOWN; g++) engine.tick(DT);
  return { engine, walls, me: a.player, foe: b.player };
}

// 跑 n tick：起始摆好自己；每 tick 前复位敌车（含冷却），结算后记录。
function run(ctx, n, mePose, foePose, perTick) {
  const { engine, me, foe } = ctx;
  Object.assign(me.tank, {
    x: mePose.x, y: mePose.y, angle: (mePose.a * Math.PI) / 180,
    cooldown: 0, throttle: 'stop', turn: 'none', alive: true,
  });
  const log = [];
  for (let i = 0; i < n; i++) {
    engine.phase = PHASE.PLAYING;
    engine.timeLeft = 60;
    Object.assign(foe.tank, {
      x: foePose.x, y: foePose.y, angle: (foePose.a * Math.PI) / 180,
      cooldown: foePose.cd || 0, throttle: 'stop', turn: 'none', alive: true,
    });
    if (!foePose.keepBullets && i === 0) engine.bullets = [];
    const cd0 = me.tank.cooldown;
    engine.tick(DT);
    const rec = {
      i,
      fire: me.tank.cooldown > cd0,
      alive: me.tank.alive,
      throttle: me.tank.throttle,
      turn: me.tank.turn,
      x: me.tank.x,
      y: me.tank.y,
      angle: Math.round(((me.tank.angle * 180) / Math.PI) * 10) / 10,
    };
    log.push(rec);
    if (perTick) perTick(rec, engine);
  }
  return log;
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  — ${detail}` : ''}`);
}

// 1：面朝右，静止敌车正前方 100px
{
  const ctx = setup(BORDER);
  const l = run(ctx, 1, { x: 400, y: 400, a: 0 }, { x: 500, y: 400, a: 180 });
  check('1 静止敌车正前方 100px 本 tick 开火', l[0].fire, JSON.stringify(l[0]));
}

// 2：敌车 80px 处侧对，每隔几 tick 前后换向
{
  const ctx = setup(BORDER);
  const l = run(ctx, 6, { x: 400, y: 400, a: 0 }, { x: 480, y: 400, a: 90 });
  check('2 侧对目标本 tick 开火', l[0].fire, JSON.stringify(l[0]));
}

// 3：敌车 120px 车头对着我
{
  const ctx = setup(BORDER);
  const l = run(ctx, 1, { x: 400, y: 400, a: 0 }, { x: 520, y: 400, a: 180 });
  check('3 120px 对枪立即开火', l[0].fire, JSON.stringify(l[0]));
}

// 4：敌车在侧面（90° 外），静止无遮挡
{
  const ctx = setup(BORDER);
  const l = run(ctx, 60, { x: 400, y: 400, a: 0 }, { x: 400, y: 280, a: 90 });
  const at = l.findIndex((x) => x.fire);
  let flips = 0;
  for (let i = 1; i < l.length; i++) {
    if (l[i].turn !== 'none' && l[i - 1].turn !== 'none' && l[i].turn !== l[i - 1].turn) flips += 1;
  }
  check('4 侧向目标持续转向后开火', at >= 0 && at <= 40 && flips === 0,
    `第 ${at} tick 开火，转向翻转 ${flips} 次，末位置 ${l[l.length - 1].x.toFixed(0)},${l[l.length - 1].y.toFixed(0)}`);
}

// 5：正前方有掩体
{
  const walls = [...BORDER, [480, 330, 480, 470]];
  const ctx = setup(walls);
  let wallCross = 0;
  let moveTick = -1;
  const l = run(ctx, 300, { x: 400, y: 400, a: 0 }, { x: 620, y: 400, a: 180 }, (rec) => {
    const mx = rec.x + 20 * Math.cos((rec.angle * Math.PI) / 180);
    if (rec.fire && mx > 480 && Math.abs(rec.y - 400) < 70) wallCross += 1;
    if (moveTick < 0 && Math.hypot(rec.x - 400, rec.y - 400) > 40) moveTick = rec.i;
  });
  check('5 掩体前不盲射且绕行', wallCross === 0 && moveTick > 0 && ctx.me.suicides === 0,
    `穿墙射击 ${wallCross}，第 ${moveTick} tick 让位，自杀 ${ctx.me.suicides}，开火 ${l.filter((x) => x.fire).length}`);
}

// 6：敌车刚开过火，一颗子弹从 150px 外飞来
{
  const ctx = setup(BORDER);
  const { engine, me, foe } = ctx;
  Object.assign(me.tank, { x: 400, y: 400, angle: 0, cooldown: 0, alive: true });
  Object.assign(foe.tank, { x: 550, y: 400, angle: Math.PI, cooldown: TANK.fireCooldown, alive: true });
  engine.phase = PHASE.PLAYING;
  engine.timeLeft = 60;
  engine.bullets = [
    { id: 1, x: 530, y: 400, vx: -320, vy: 0, ownerId: foe.id, bounces: 0, removed: false },
  ];
  let fired = false;
  for (let i = 0; i < 30; i++) {
    const cd0 = me.tank.cooldown;
    engine.tick(DT);
    if (me.tank.cooldown > cd0) fired = true;
    if (!me.tank.alive) break;
  }
  check('6 150px 来弹：活下来且仍开火', me.tank.alive && fired,
    `存活 ${me.tank.alive}，开火 ${fired}，位置 ${me.tank.x.toFixed(0)},${me.tank.y.toFixed(0)}`);
}

// 7：敌车在近处绕圈躲避 —— 不站着不开火，也不原地往返
{
  const ctx = setup(BORDER);
  const { engine, me, foe } = ctx;
  Object.assign(me.tank, { x: 400, y: 400, angle: 0, cooldown: 0, alive: true });
  Object.assign(foe.tank, { x: 560, y: 400, angle: 90, cooldown: 99, alive: true });
  engine.phase = PHASE.PLAYING;
  engine.timeLeft = 60;
  let fired = 0;
  let spanMin = 1e9;
  let spanMax = -1e9;
  let lastFireAt = -1;
  let longestQuiet = 0;
  const x0 = 400;
  for (let i = 0; i < 240; i++) {
    // 手动让敌车沿垂直方向往返（模拟躲避型对手），位置在 180px 半径上摆动
    const k = i % 90;
    const off = k < 45 ? k * 2 : (90 - k) * 2;
    foe.tank.x = 560 + (off - 45) * 0.4;
    foe.tank.y = 400 + off * 0.9;
    foe.tank.angle = Math.atan2(400 - foe.tank.y, 400 - foe.tank.x);
    foe.tank.alive = true;
    foe.tank.cooldown = 99;
    engine.phase = PHASE.PLAYING;
    const cd0 = me.tank.cooldown;
    engine.tick(DT);
    if (me.tank.cooldown > cd0) { fired += 1; lastFireAt = i; }
    else if (lastFireAt >= 0) longestQuiet = Math.max(longestQuiet, i - lastFireAt);
    if (Math.hypot(me.tank.x - x0, me.tank.y - 400) < spanMin) spanMin = Math.hypot(me.tank.x - x0, me.tank.y - 400);
    if (Math.hypot(me.tank.x - x0, me.tank.y - 400) > spanMax) spanMax = Math.hypot(me.tank.x - x0, me.tank.y - 400);
  }
  check('7 近距躲避目标：持续开火或改变站位', fired >= 4 && spanMax > 30,
    `开火 ${fired} 次，最长不开火 ${(longestQuiet * DT).toFixed(2)}s，站位变化 ${spanMin.toFixed(0)}~${spanMax.toFixed(0)}px`);
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 项通过`);
process.exit(bad.length ? 1 : 0);
