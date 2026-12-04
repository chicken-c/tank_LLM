import { GameEngine } from '../src/game/engine.js';
import { buildStrategyView } from '../src/views.js';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../strategies/doubao.js', import.meta.url), 'utf8');
const sandbox = { Math, JSON, Array, Object, Number, Int32Array, Uint8Array, isFinite, isNaN, Math };
sandbox.nextWaypoint = (x, y) => [x, y];
sandbox.log = () => {};
const vm = await import('node:vm');
const ctx = vm.createContext(sandbox);
vm.runInContext(src, ctx);
const decide = ctx.decide;

function runGame(index) {
  const seed = `20260101-g${index}`;
  const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const p1 = engine.join({ name: 'doubao' }).player;
  engine.join({ name: 'Laika', bot: true });
  engine.start();
  const state = {};
  const slow = [];
  let calls = 0;
  for (let i = 0; i < 20000; i++) {
    if (engine.phase === 'ROUND_OVER' || engine.phase === 'MATCH_OVER') break;
    const obs = buildStrategyView(engine, p1);
    const t0 = process.hrtime.bigint();
    decide(obs, state);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    engine.tick(1/60);
    calls++;
    if (ms > 3) slow.push({ ms: +ms.toFixed(2), tick: calls, bullets: obs.bullets.length, enemies: obs.tanks.filter(t=>!t.me&&t.alive).length, walls: obs.walls.length, x: Math.round(p1.tank.x), y: Math.round(p1.tank.y) });
  }
  slow.sort((a,b)=>b.ms-a.ms);
  console.log(`g${index} ticks=${calls} slow=${slow.length} max=${slow[0]?.ms||0}`);
  for (const s of slow.slice(0,10)) console.log(`  ${s.ms}ms tick=${s.tick} b=${s.bullets} e=${s.enemies} w=${s.walls} @${s.x},${s.y}`);
}
runGame(9);
