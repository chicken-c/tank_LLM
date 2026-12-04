// 复盘一局的决策：逐 tick 记录角度误差、视线、距离、动作与开火。
import { GameEngine } from '../src/game/engine.js';
import { PHASE, DT, BULLET, TANK } from '../src/game/constants.js';
import { lineBlocked } from '../src/game/map.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import fs from 'node:fs';

const SEED = process.argv[2] || '20260101-g1';
const TRACE = process.argv[3] || null;

function load(file, seed) {
  const src = fs.readFileSync(file, 'utf8');
  const r = createStrategy({ source: src, filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}

const mine = load('strategies/claude-opus-5.5.js', `${SEED}#claude-opus-5.5`);
const base = load('strategies/gemini-4-hydrogen.js', `${SEED}#gemini-4-hydrogen`);

const engine = new GameEngine({ seed: SEED, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: 'claude-opus-5.5' });
engine.setStrategy(a.player, mine.controller);
const b = engine.join({ name: 'gemini-4-hydrogen' });
engine.setStrategy(b.player, base.controller);
engine.start();

let now = 1_700_000_000_000;
const rows = [];
let prevCd = 0;
let t = 0;
const maxTicks = 4000;
while (t < maxTicks) {
  engine.tick(DT, now);
  now += DT * 1000;
  t += 1;
  if (engine.phase !== PHASE.PLAYING) {
    if (engine.phase === PHASE.COUNTDOWN) continue;
    break;
  }
  const me = a.player.tank;
  const foe = b.player.tank;
  const d = Math.hypot(foe.x - me.x, foe.y - me.y);
  const bearing = Math.atan2(foe.y - me.y, foe.x - me.x);
  let err = Math.abs(bearing - me.angle) % (Math.PI * 2);
  if (err > Math.PI) err = Math.PI * 2 - err;
  const los = !lineBlocked(me.x, me.y, foe.x, foe.y, engine.walls, BULLET.radius);
  const fired = me.cooldown > prevCd;
  prevCd = me.cooldown;
  rows.push({
    t: +engine.timeLeft.toFixed(2),
    d: +d.toFixed(0),
    err: +(err * 180 / Math.PI).toFixed(1),
    los,
    fired,
    thr: me.throttle,
    turn: me.turn,
    me: [+me.x.toFixed(0), +me.y.toFixed(0), +(me.angle * 180 / Math.PI).toFixed(0)],
    foe: [+foe.x.toFixed(0), +foe.y.toFixed(0), +(foe.angle * 180 / Math.PI).toFixed(0), foe.throttle],
  });
}

console.log(`seed=${SEED} ticks=${rows.length} winner=${engine.roundWinner}`);
if (TRACE) {
  const lines = rows.map((r) => `${r.t}\td=${r.d}\terr=${r.err}\tlos=${r.los ? 1 : 0}\tfired=${r.fired ? 1 : 0}\t${r.thr}/${r.turn}\tme=${r.me}\tfoe=${r.foe}`);
  fs.writeFileSync(TRACE, lines.join('\n'));
  console.log('trace ->', TRACE);
} else {
  // 概览：每 20 tick 打一行
  for (let i = 0; i < rows.length; i += 20) {
    const r = rows[i];
    console.log(`${r.t}\td=${r.d}\terr=${r.err}\tlos=${r.los ? 1 : 0}\t${r.thr}/${r.turn}\tme=${r.me}\tfoe=${r.foe}`);
  }
}
