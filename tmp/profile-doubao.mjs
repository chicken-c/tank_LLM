import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../strategies/doubao.js', import.meta.url), 'utf8');
const ctrl = createStrategy({ source: src, filename: 'doubao.js' });
if (!ctrl.ok) { console.error(ctrl.error); process.exit(1); }

const origDecide = ctrl.controller.decide.bind(ctrl.controller);
ctrl.controller.decide = function(engine, player) {
  const t0 = process.hrtime.bigint();
  const r = origDecide(engine, player);
  const t1 = process.hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  if (ms > 3) slow.push({ ms: +ms.toFixed(2), bullets: engine.bullets.length, walls: engine.walls.length, phase: engine.phase });
  return r;
};
let slow = [];

async function run(seed, mapStyle) {
  slow = [];
  const engine = new GameEngine({ seed, mapStyle, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const a = engine.join({ name: 'doubao' });
  engine.setStrategy(a.player, ctrl.controller);
  engine.join({ name: 'Laika', bot: true });
  engine.start();
  let calls = 0;
  const DT = 1/60;
  for (let i = 0; i < 20000; i++) {
    if (engine.phase === 'ROUND_OVER' || engine.phase === 'MATCH_OVER') break;
    engine.tick(DT);
    calls++;
  }
  slow.sort((a,b)=>b.ms-a.ms);
  console.log(`seed=${seed} map=${mapStyle} calls=${calls} slow(>3ms)=${slow.length} max=${slow[0]?.ms||0}`);
  for (const s of slow.slice(0,10)) console.log(`  ${s.ms}ms bullets=${s.bullets} walls=${s.walls}`);
}

await run('20260101-g1', 'maze');
await run('20260101-g2', 'maze');
await run('20260101-g3', 'open');
