// 每枪记录：开火时 my 位姿、敌车位置、引擎实际弹道最近距离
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
let prevIds = new Set();
const shots = new Map();
for (let t = 0; t < 5000; t++) {
  const foePos = { x: b.player.tank.x, y: b.player.tank.y };
  engine.tick(DT, now); now += DT * 1000;
  if (engine.phase === PHASE.COUNTDOWN) continue;
  if (engine.phase !== PHASE.PLAYING) break;
  for (const bl of engine.bullets) {
    if (bl.ownerId === a.player.id && !prevIds.has(bl.id)) {
      shots.set(bl.id, { id: bl.id, x0: bl.x, y0: bl.y, vx: bl.vx, vy: bl.vy, minD2: Infinity, minT: 0, t: t, bounce: 0, bounces: 0 });
    }
  }
  prevIds = new Set(engine.bullets.map((b) => b.id));
  // 追每颗我方子弹与敌车的最近距离
  for (const bl of engine.bullets) {
    const s = shots.get(bl.id);
    if (!s) continue;
    const d2 = (bl.x - b.player.tank.x) ** 2 + (bl.y - b.player.tank.y) ** 2;
    if (d2 < s.minD2) { s.minD2 = d2; s.minT = (t - s.t) * DT; s.at = [bl.x, bl.y]; s.foe = [b.player.tank.x, b.player.tank.y]; }
  }
}
const arr = [...shots.values()];
let closest = arr.map((s) => Math.sqrt(s.minD2)).sort((x, y) => x - y);
console.log(`${seed}: shots=${arr.length} winners=${engine.roundWinner}`);
console.log('最近距离分布(px):', closest.map((v) => v.toFixed(0)).join(' '));
console.log('前 6 枪细节:');
for (const s of arr.slice(0, 6)) {
  console.log(`  id=${s.id} t=${(s.t * DT).toFixed(2)}s 出膛=(${s.x0.toFixed(0)},${s.y0.toFixed(0)}) v=(${s.vx.toFixed(0)},${s.vy.toFixed(0)}) 最近=${Math.sqrt(s.minD2).toFixed(1)}px @${s.minT.toFixed(2)}s 点=(${s.at?.map(v=>v.toFixed(0))}) 敌=(${s.foe?.map(v=>v.toFixed(0))})`);
}
