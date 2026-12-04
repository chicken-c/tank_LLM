import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../strategies/doubao.js', import.meta.url), 'utf8');

function makeCtrl(seed) {
  const c = createStrategy({ source: src, filename: 'doubao.js', seed });
  if (!c.ok) { console.error(c.error); process.exit(1); }
  const orig = c.controller.decide.bind(c.controller);
  c.controller.decide = function(engine, player) {
    const t0 = process.hrtime.bigint();
    const r = orig(engine, player);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > 5) slow.push({ ms: +ms.toFixed(2), tick: calls, bullets: engine.bullets.length });
    return r;
  };
  return c.controller;
}

let slow = [], calls = 0;
for (let g = 1; g <= 10; g++) {
  const seed = `20260101-g${g}`;
  const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const ctrl = makeCtrl(seed + '#doubao');
  const a = engine.join({ name: 'doubao' });
  engine.setStrategy(a.player, ctrl);
  engine.join({ name: 'Laika', bot: true });
  engine.start();
  const before = calls;
  for (let i = 0; i < 20000; i++) {
    if (engine.phase === 'ROUND_OVER' || engine.phase === 'MATCH_OVER') break;
    calls++;
    engine.tick(1/60);
  }
  console.log(`game ${g}: ticks=${calls-before}`);
}
slow.sort((a,b)=>b.ms-a.ms);
console.log('slow >5ms:', slow.length, 'max:', slow[0]?.ms);
for (const s of slow.slice(0,15)) console.log(`  ${s.ms}ms tick=${s.tick} bullets=${s.bullets}`);
