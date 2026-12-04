// 局面检查：用真实沙箱 + 引擎构造题目第三节的场景，打印实际动作。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { borderWalls } from '../src/game/map.js';
import { PHASE } from '../src/game/constants.js';

const src = fs.readFileSync('strategies/deepseek-v4.1-flash.js', 'utf8');

function fresh(walls) {
  const engine = new GameEngine({
    seed: 'scenario',
    walls: walls || borderWalls(),
    maxPlayers: 2,
    autoStart: false,
    scoreToWin: 1,
    roundSeconds: 60,
  });
  const a = engine.join({ name: 'ours' }).player;
  const b = engine.join({ name: 'enemy' }).player;
  const loaded = createStrategy({ source: src, filename: 'ours.js', seed: 'scenario' });
  if (!loaded.ok) throw new Error(loaded.error);
  engine.setStrategy(a, loaded.controller);
  engine.phase = PHASE.PLAYING;
  engine.timeLeft = 60;
  // 真实对局会在倒计时调用 startRound（沙箱重置 state）；这里手动补上，避免用到预热状态。
  loaded.controller.startRound(engine, a);
  a.tank.alive = true;
  b.tank.alive = true;
  b.tank.throttle = 'stop';
  b.tank.turn = 'none';
  return { engine, a, b };
}

function setTank(t, x, y, angleDeg, cooldown = 0) {
  t.x = x;
  t.y = y;
  t.angle = (angleDeg * Math.PI) / 180;
  t.cooldown = cooldown;
  t.throttle = 'stop';
  t.turn = 'none';
  t.alive = true;
}

function scenario(name, opts) {
  const { engine, a, b } = fresh(opts.walls);
  opts.place(a, b);
  if (opts.after) opts.after(engine, a, b);
  let first = '';
  let firedAt = -1;
  const actions = [];
  const ticks = opts.ticks || 1;
  for (let i = 0; i < ticks; i += 1) {
    if (opts.eachTick) opts.eachTick(i, engine, a, b);
    const before = engine.bullets.length;
    engine.tick(1 / 60, 1_700_000_000_000 + (i * 1000) / 60);
    const fired = engine.bullets.length > before || a.tank.cooldown > 0.49;
    const action = a.lastAction.replace('code: ', '');
    if (i === 0) first = action;
    if (fired && firedAt < 0) firedAt = i;
    if (i < 8) actions.push(`${i}:${action}${fired ? '*' : ''}`);
    if (engine.phase !== PHASE.PLAYING) break;
  }
  console.log(`\n${name}`);
  console.log(`  首 tick: ${first || '—'} | 首次开火 tick: ${firedAt < 0 ? '未开火' : firedAt}`);
  console.log(
    `  位置 ${a.tank.x.toFixed(0)},${a.tank.y.toFixed(0)} | 角度 ${((a.tank.angle * 180) / Math.PI).toFixed(0)} | 存活 ${a.tank.alive} | 子弹 ${engine.bullets.length}`,
  );
  if (actions.length) console.log(`  前几拍: ${actions.join('  ')}`);
  return { firedAt, engine, a };
}

console.log('=== 局面检查（真实沙箱，开阔无墙 / 指定掩体）===');

scenario('1) 面朝右，静止敌车在正前方 100px', {
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 500, 400, 180);
  },
});

scenario('2) 敌车 80px 侧对（90°），静止', {
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 480, 400, 90);
  },
});

scenario('3) 敌车 120px 车头对着我，双方可开火', {
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 520, 400, 180);
  },
});

scenario('4) 敌车在正侧方（90°）静止，持续转向并开火', {
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 400, 500, 270);
  },
  ticks: 150,
});

scenario('5) 正前方有掩体，不向墙盲射并绕出射线', {
  walls: [...borderWalls(), [460, 320, 460, 480]],
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 540, 400, 180);
  },
  ticks: 360,
});

scenario('6) 敌车刚开过火，150px 外来弹（先躲再找射机）', {
  place(a, b) {
    setTank(a.tank, 400, 400, 0);
    setTank(b.tank, 520, 400, 180);
    b.tank.cooldown = 0.5; // 本 tick 不能还击
  },
  after(engine, a, b) {
    engine.bullets.push({
      id: 9001,
      x: 550,
      y: 400,
      vx: -320,
      vy: 0,
      ownerId: b.id,
      bounces: 0,
      removed: false,
    });
  },
  ticks: 40,
});
