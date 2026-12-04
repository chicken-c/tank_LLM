// 离线对比三种瞄准方式的命中率：
//   A 当前：0.3s 平均速度 + 飞行时间提前量
//   B 不提前量
//   C 按敌车 throttle 方向 + 1.0x 速度外推（前进沿车头、倒车沿车尾）
// 用真实引擎回放，逐枪记录它实际最近距离
import { runGame } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/arena.js';
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT, TANK, BULLET } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import { tracePath, buildScene } from '/tmp/strat_dbg.mjs';
import fs from 'node:fs';

const ME = 'claude-opus-5.5';
const src = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', 'utf8');
const baseSrc = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', 'utf8');
const load = (source, filename, seed) => createStrategy({ source, filename, seed });

const R = Math.PI / 180;
function judge(sc, mx, my, ang, foe, fvx, fvy) {
  // 返回「按此角度开火、敌车按 fv 匀速运动」时的最近距离
  const tr = tracePath(sc, mx, my, ang / R, 2, 5, 320);
  let best = Infinity;
  for (let i = 0; i < tr.n; i++) {
    const dx = tr.xs[i] - (foe.x + fvx * tr.ts[i]);
    const dy = tr.ys[i] - (foe.y + fvy * tr.ts[i]);
    const d = Math.hypot(dx, dy);
    if (d < best) best = d;
  }
  return best;
}

const stats = { A: 0, B: 0, C: 0, D: 0, n: 0, dist: [0,0,0,0,0] };
for (const base of ['20260101', '424242', '31337', '777777']) {
  for (let gi = 0; gi < 10; gi++) {
    const seed = `${base}-g${gi + 1}`;
    const order = gi % 2 === 0 ? [ME, 'gemini'] : ['gemini', ME];
    const a = load(src, `${ME}.js`, `${seed}#${ME}`);
    const b = load(baseSrc, 'gemini-4-hydrogen.js', `${seed}#gemini-4-hydrogen`);
    const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
    const p1 = engine.join({ name: order[0] });
    const p2 = engine.join({ name: order[1] });
    const mineP = order[0] === ME ? p1 : p2;
    const foeP = order[0] === ME ? p2 : p1;
    engine.setStrategy(p1.player, order[0] === ME ? a.controller : b.controller);
    engine.setStrategy(p2.player, order[1] === ME ? a.controller : b.controller);
    engine.start();
    const sc = buildScene(engine.walls.map((w) => [Math.min(w[0], w[2]), Math.min(w[1], w[3]), Math.max(w[0], w[2]), Math.max(w[1], w[3])]), 1280, 800);
    let now = 1_700_000_000_000;
    const hist = [];
    let prev = new Set();
    for (let t = 0; t < 5000; t++) {
      engine.tick(DT, now); now += DT * 1000;
      if (engine.phase === PHASE.COUNTDOWN) continue;
      if (engine.phase !== PHASE.PLAYING) break;
      const me = mineP.player.tank;
      const foe = foeP.player.tank;
      hist.push({ x: foe.x, y: foe.y, thr: foe.throttle, ang: foe.angle });
      if (hist.length > 25) hist.shift();
      for (const bl of engine.bullets) {
        if (prev.has(bl.id) || bl.ownerId !== mineP.player.id) continue;
        const i0 = Math.max(0, hist.length - 19);
        const n = hist.length - 1 - i0;
        const vx = n > 0 ? (foe.x - hist[i0].x) / (n * DT) : 0;
        const vy = n > 0 ? (foe.y - hist[i0].y) / (n * DT) : 0;
        const d0 = Math.hypot(foe.x - me.x, foe.y - me.y);
        const tf = d0 / BULLET.speed;
        const mx = bl.x, my = bl.y;
        // B: 不提前量
        const aimB = Math.atan2(foe.y - my, foe.x - mx);
        // A: 平均速度
        const aimA = Math.atan2(foe.y + vy * tf - my, foe.x + vx * tf - mx);
        // C: 按油门方向
        const head = foe.angle;
        const sp = foe.throttle === 'forward' ? TANK.speed : foe.throttle === 'backward' ? -TANK.speed : 0;
        const cvx = Math.cos(head) * sp, cvy = Math.sin(head) * sp;
        const aimC = Math.atan2(foe.y + cvy * tf - my, foe.x + cvx * tf - mx);
        // 用"敌车真实未来位移"作参照不现实；这里用无提前量判定会低估，故统一按匀速外推评分
        const jA = judge(sc, mx, my, aimA, { x: foe.x, y: foe.y }, vx, vy);
        const jB = judge(sc, mx, my, aimB, { x: foe.x, y: foe.y }, vx, vy);
        const jC = judge(sc, mx, my, aimC, { x: foe.x, y: foe.y }, cvx, cvy);
        // D: 0.5 倍平均速度的折中
        const aimD = Math.atan2(foe.y + vy * tf * 0.5 - my, foe.x + vx * tf * 0.5 - mx);
        const jD = judge(sc, mx, my, aimD, { x: foe.x, y: foe.y }, vx, vy);
        stats.A += jA <= 18 ? 1 : 0;
        stats.B += jB <= 18 ? 1 : 0;
        stats.C += jC <= 18 ? 1 : 0;
        stats.D += jD <= 18 ? 1 : 0;
        if (stats.n < 200) stats.dist[Math.min(4, Math.floor(jA / 10))]++;
        stats.n++;
      }
      prev = new Set(engine.bullets.map((x) => x.id));
    }
  }
}
console.log(`枪数 ${stats.n}`);
console.log(`A 平均速度提前量: ${stats.A} (${(stats.A / stats.n * 100).toFixed(0)}%)`);
console.log(`B 不提前量      : ${stats.B} (${(stats.B / stats.n * 100).toFixed(0)}%)`);
console.log(`C 按油门方向    : ${stats.C} (${(stats.C / stats.n * 100).toFixed(0)}%)`);
console.log(`D 半速提前量    : ${stats.D} (${(stats.D / stats.n * 100).toFixed(0)}%)`);
