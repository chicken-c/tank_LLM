// 每枪：反弹前段的最近距离 vs 反弹后段；以及子弹飞行期敌车位移总量
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';
const ME = 'claude-opus-5.5';
function load(file, seed) {
  const r = createStrategy({ source: fs.readFileSync(file, 'utf8'), filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}
const seed = process.argv[2] || '20260101-g3';
const mine = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', `${seed}#${ME}`);
const foe = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', `${seed}#gemini`);
const engine = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: ME }); engine.setStrategy(a.player, mine.controller);
const b = engine.join({ name: 'gemini' }); engine.setStrategy(b.player, foe.controller);
engine.start();
let now = 1_700_000_000_000;
let prev = new Map();
const shots = new Map();
let stats = { straight: 0, bounce: 0, straightHit: 0, bounceHit: 0 };
for (let t = 0; t < 5000; t++) {
  engine.tick(DT, now); now += DT * 1000;
  if (engine.phase === PHASE.COUNTDOWN) continue;
  if (engine.phase !== PHASE.PLAYING) break;
  const ft = b.player.tank;
  const cur = new Map();
  for (const bl of engine.bullets) cur.set(bl.id, bl.bounces);
  for (const bl of engine.bullets) {
    if (bl.ownerId === a.player.id && prev.get(bl.id) === undefined) {
      shots.set(bl.id, { id: bl.id, t, fx0: ft.x, fy0: ft.y, minD2: Infinity, minD2B: Infinity, bt: 0, maxB: 0, foePath: [] });
    }
    const s = shots.get(bl.id); if (!s) continue;
    const d2 = (bl.x - ft.x) ** 2 + (bl.y - ft.y) ** 2;
    if (bl.bounces === 0 && d2 < s.minD2) s.minD2 = d2;
    else if (bl.bounces > 0 && d2 < s.minD2B) s.minD2B = d2;
    if (bl.bounces > 0 && s.bt === 0) s.bt = t - s.t;
    if (bl.bounces > s.maxB) s.maxB = bl.bounces;
  }
  prev = cur;
}
for (const s of shots.values()) {
  const hit = s.minD2 < 18 * 18;
  const isB = s.maxB > 0;
  if (isB) { stats.bounce++; if (hit) stats.bounceHit++; } else { stats.straight++; if (hit) stats.straightHit++; }
}
console.log(`${seed} shots=${shots.size}`);
console.log(`直线弹: ${stats.straight}，其中命中 ${stats.straightHit}`);
console.log(`反弹弹: ${stats.bounce}，其中命中 ${stats.bounceHit}`);
console.log('\n直线弹最近距离:', [...shots.values()].filter(s => s.maxB === 0).map(s => Math.sqrt(s.minD2).toFixed(0)).join(' '));
console.log('反弹弹 反弹前/反弹后最近:', [...shots.values()].filter(s => s.maxB > 0).map(s => `${Math.sqrt(s.minD2).toFixed(0)}/${s.minD2B === Infinity ? '-' : Math.sqrt(s.minD2B).toFixed(0)}@${(s.bt*DT).toFixed(2)}s`).join(' '));
