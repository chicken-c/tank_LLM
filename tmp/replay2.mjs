import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import fs from 'node:fs';

function load(file, seed) {
  const src = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const c = createStrategy({ source: src, filename: file.split('/').pop(), seed });
  if (!c.ok) { console.error(c.error); process.exit(1); }
  return c.controller;
}

const doubaoSrc = fs.readFileSync(new URL('../strategies/doubao.js', import.meta.url), 'utf8');

const index = Number(process.argv[2] || 2);
const seed = `20260101-g${index}`;
const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const d = createStrategy({ source: doubaoSrc, filename: 'doubao.js', seed: `${seed}#doubao` }).controller;
const g = load('strategies/gemini-4-hydrogen.js', `${seed}#gemini-4-hydrogen`);
const order = index % 2 === 1 ? ['doubao', 'gemini-4-hydrogen'] : ['gemini-4-hydrogen', 'doubao'];
const ps = {};
for (const name of order) {
  const ctrl = name === 'doubao' ? d : g;
  const p = engine.join({ name });
  engine.setStrategy(p.player, ctrl);
  ps[name] = p.player;
}
engine.start();
let alive = true;
const log = [];
for (let i = 0; i < 20000; i++) {
  if (engine.phase === 'ROUND_OVER' || engine.phase === 'MATCH_OVER') break;
  engine.tick(1/60);
  const db = ps['doubao'];
  const snap = {
    t: engine.simTime, x: Math.round(db.tank.x), y: Math.round(db.tank.y),
    a: Math.round(db.tank.angle), th: db.tank.throttle, tn: db.tank.turn,
    bul: engine.bullets.map(b => `${b.ownerId}@${Math.round(b.x)},${Math.round(b.y)}x${b.bounces}`),
  };
  log.push(snap);
  if (alive && !db.tank.alive) {
    alive = false;
    console.log('=== died t=', snap.t.toFixed(2), 'pos', snap.x, snap.y);
    for (const s of log.slice(-40)) console.log(`  t=${s.t.toFixed(2)} ${s.x},${s.y} a=${s.a} ${s.th}/${s.tn} bul=${s.bul.join(' ')}`);
  }
}
console.log('winner', engine.roundWinner, 'timeLeft', engine.timeLeft.toFixed(1));
for (const p of engine.joinedPlayers()) {
  console.log(p.name, 'kills', p.kills, 'deaths', p.deaths, 'suicides', p.suicides, 'pos', Math.round(p.tank.x), Math.round(p.tank.y));
}
