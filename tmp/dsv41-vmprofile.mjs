// 在真实 vm 沙箱里跑对局，包装 decide 记录慢 tick 的特征。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { buildStrategyView } from '../src/views.js';
import { createStrategy } from '../src/strategy/sandbox.js';

const src = fs.readFileSync('strategies/deepseek-v4.1-flash.js', 'utf8');
const baseSrc = fs.readFileSync('strategies/gpt-6.2-astra.js', 'utf8');

function make(file, srcText) {
  const r = createStrategy({ source: srcText, filename: file, seed: `vmprof#${file}` });
  if (!r.ok) throw new Error(r.error);
  return r.controller;
}

const seed = process.argv[2] || '20260101-g1';
const engine = new GameEngine({ seed, mapStyle: 'open', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: 'ours' }).player;
const b = engine.join({ name: 'base' }).player;
const ours = make('ours.js', src);
const base = make('base.js', baseSrc);
engine.setStrategy(b, base);

const slow = [];
const ctrl = {
  name: 'ours',
  hash: null,
  startRound(eng, p) { ours.startRound(eng, p); },
  decide(eng, p) {
    const view = buildStrategyView(eng, p);
    const t0 = performance.now();
    try {
      const out = ours.decide(eng, p);
      const dt = performance.now() - t0;
      if (dt > 2) slow.push({ t: view.time, ms: +dt.toFixed(2), d: nearest(view), bullets: view.bullets.length, out: { ...out }, walls: view.walls.length });
      return out;
    } catch (e) {
      const dt = performance.now() - t0;
      slow.push({ t: view.time, ms: +dt.toFixed(2), d: nearest(view), bullets: view.bullets.length, err: String(e && e.code || e), walls: view.walls.length });
      throw e;
    }
  },
};
function nearest(view) {
  let best = null;
  for (const t of view.tanks) if (t.alive && !t.me && (!best || t.distance < best.distance)) best = t;
  return best ? +best.distance.toFixed(0) : -1;
}
engine.setStrategy(a, ctrl);
engine.start();

let now = 1_700_000_000_000;
let ticks = 0;
while (ticks < 5000) {
  engine.tick(1 / 60, now);
  now += 1000 / 60;
  ticks += 1;
  if (engine.phase === 'round_over' || engine.phase === 'match_over') break;
}
const stats = a.strategyStats;
console.log(`seed=${seed} ticks=${ticks} winner=${engine.roundWinner || 'draw'} calls=${stats.calls} errors=${stats.errors} timeouts=${stats.timeouts} avg=${(stats.totalMs / stats.calls).toFixed(2)} max=${stats.maxMs.toFixed(2)}`);
slow.sort((x, y) => y.ms - x.ms);
console.log('slow>2ms', slow.length);
for (const s of slow.slice(0, 20)) console.log(JSON.stringify(s));
