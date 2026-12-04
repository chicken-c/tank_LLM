// 验证 tracePath 的反弹是否与引擎一致：开一枪，逐帧比较真实位置与预测位置
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';

const ME = 'claude-opus-5.5';
const src = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', 'utf8');
const dbg = await import('/tmp/strat_dbg.mjs');
const bogus = 'function decide(obs){ return {up:false,down:false,left:false,right:false,fire:false}; }';
const r = createStrategy({ source: src, filename: `${ME}.js`, seed: `trace#${ME}` });
const bog = createStrategy({ source: bogus, filename: 'zombie.js', seed: 'trace#z' });

const engine = new GameEngine({ seed: process.argv[2] || 'trace-test', mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: ME });
engine.setStrategy(a.player, r.controller);
const b = engine.join({ name: 'zombie' });
engine.setStrategy(b.player, bog.controller);
b.player.tank.x = 99999; // 挪走以免被击中
engine.start();

let now = 1_700_000_000_000;
while (engine.phase === PHASE.COUNTDOWN) { engine.tick(DT, now); now += DT * 1000; }

const sc = dbg.buildScene(
  engine.walls.map((w) => [Math.min(w[0], w[2]), Math.min(w[1], w[3]), Math.max(w[0], w[2]), Math.max(w[1], w[3])]),
  1280,
  800,
);

// 让坦克朝正东开一枪，逐步比较
const me = a.player.tank;
me.angle = 0;
engine.fire(a.player);
const bl = engine.bullets[0];
const predicted = dbg.tracePath(sc, bl.x, bl.y, 0, 2, 5, 320);

const bulletPos = [];
let prevB = 0;
for (let t = 0; t < 140; t++) {
  engine.tick(DT, now);
  now += DT * 1000;
  if (engine.phase !== PHASE.PLAYING) break;
  const cur = engine.bullets.find((x) => x.id === bl.id);
  bulletPos.push(cur ? { x: cur.x, y: cur.y, b: cur.bounces } : null);
  if (cur && cur.bounces !== prevB) {
    console.log(`帧 ${t}: 引擎反弹 #${cur.bounces} 于 (${cur.x.toFixed(1)}, ${cur.y.toFixed(1)})`);
    prevB = cur.bounces;
  }
  if (!cur) { console.log(`帧 ${t}: 子弹消失`); break; }
}

// 预测里的反弹点
let lastB = 0;
for (let k = 0; k < predicted.n; k++) {
  if (predicted.bs[k] !== lastB) {
    console.log(`预测反弹 #${predicted.bs[k]} ~帧 ${k} 于 (${predicted.xs[k].toFixed(1)}, ${predicted.ys[k].toFixed(1)}) t=${predicted.ts[k].toFixed(3)}s`);
    lastB = predicted.bs[k];
  }
}
console.log(`\n真实存活 ${bulletPos.length} 帧，预测采样 ${predicted.n} 个`);
let maxDiv = 0;
for (let k = 0; k < Math.min(bulletPos.length, predicted.n); k++) {
  if (!bulletPos[k]) break;
  const dv = Math.hypot(bulletPos[k].x - predicted.xs[k], bulletPos[k].y - predicted.ys[k]);
  if (dv > maxDiv) maxDiv = dv;
}
console.log(`逐帧最大位置偏差 ${maxDiv.toFixed(2)}px`);
