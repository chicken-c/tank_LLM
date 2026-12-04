// 直接对策略做纯算法压测：构造大量随机观测，统计 p50/p99/max 与超时次数
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { buildStrategyView } from '/Users/lkm/Documents/Claude/tank_LLM/src/views.js';
import fs from 'node:fs';

const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const r = createStrategy({ source: src, filename: file.split('/').pop(), seed: `bench#x` });
if (!r.ok) throw new Error(r.error);

const bogus = 'function decide(){ return {up:false,down:false,left:false,right:false,fire:false}; }';
const bog = createStrategy({ source: bogus, filename: 'zombie.js', seed: 'z#z' });
const engine = new GameEngine({ seed: 'perf-1', mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: 'me' });
engine.setStrategy(a.player, r.controller);
const b = engine.join({ name: 'zombie' });
engine.setStrategy(b.player, bog.controller);
b.player.tank.alive = false; // 不干扰
engine.start();
let now = 1_700_000_000_000;
while (engine.phase === PHASE.COUNTDOWN) { engine.tick(DT, now); now += DT * 1000; }

// 构造人工观测：在 60 tick 内用引擎真实状态（含墙/子弹），但直接调沙箱决定
const times = [];
const bullet = { x: 0, y: 0, vx: 320, vy: 0, owner: -1, bounces_left: 5 };
for (let i = 0; i < 600; i++) {
  // 随机放置我方与若干来弹
  const me = a.player.tank;
  me.x = 100 + Math.random() * 1000;
  me.y = 100 + Math.random() * 600;
  me.angle = Math.random() * 360;
  engine.bullets = [];
  const nb = Math.floor(Math.random() * 6);
  for (let k = 0; k < nb; k++) {
    engine.bullets.push({
      id: 1000 + k, x: me.x + (Math.random() - 0.5) * 300, y: me.y + (Math.random() - 0.5) * 300,
      vx: Math.cos(Math.random() * 6.28) * 320, vy: Math.sin(Math.random() * 6.28) * 320,
      ownerId: -1, bounces: 1, removed: false,
    });
  }
  engine.tick(DT, now); now += DT * 1000;
  const view = buildStrategyView(engine, a.player);
  const t0 = performance.now();
  try { r.controller(view, null); } catch (e) { /* ignore */ }
  times.push(performance.now() - t0);
}
times.sort((x, y) => x - y);
const q = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))];
console.log(`${file.split('/').pop()}  n=${times.length} p50=${q(0.5).toFixed(2)} p90=${q(0.9).toFixed(2)} p99=${q(0.99).toFixed(2)} max=${times[times.length - 1].toFixed(2)} >10ms=${times.filter((v) => v > 10).length}`);
