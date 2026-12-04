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

function timed(ctrl, label, sink) {
  const orig = ctrl.decide.bind(ctrl);
  ctrl.decide = function(engine, player) {
    const t0 = process.hrtime.bigint();
    const r = orig(engine, player);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > 4) sink.push({ label, ms: +ms.toFixed(2), tick: sink.tick, bullets: engine.bullets.length,
      x: Math.round(player.tank.x), y: Math.round(player.tank.y) });
    return r;
  };
  return ctrl;
}

function runGame(index) {
  const seed = `20260101-g${index}`;
  const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const sink = []; sink.tick = 0;
  const d = timed(createStrategy({ source: doubaoSrc, filename: 'doubao.js', seed: `${seed}#doubao` }).controller, 'doubao', sink);
  const g = timed(load('strategies/gemini-4-hydrogen.js', `${seed}#gemini-4-hydrogen`), 'gemini', sink);
  const order = index % 2 === 1 ? ['doubao', 'gemini-4-hydrogen'] : ['gemini-4-hydrogen', 'doubao'];
  const ps = [];
  for (const name of order) {
    const ctrl = name === 'doubao' ? d : g;
    const p = engine.join({ name });
    engine.setStrategy(p.player, ctrl);
    ps.push(p.player);
  }
  engine.start();
  let calls = 0;
  for (let i = 0; i < 20000; i++) {
    if (engine.phase === 'ROUND_OVER' || engine.phase === 'MATCH_OVER') break;
    sink.tick = ++calls;
    engine.tick(1/60);
  }
  sink.sort((a,b)=>b.ms-a.ms);
  console.log(`g${index} ticks=${calls} winner=${engine.roundWinner}`);
  const byLabel = {};
  for (const s of sink) { byLabel[s.label] = (byLabel[s.label]||0)+1; }
  console.log('slow counts', JSON.stringify(byLabel));
  for (const s of sink.slice(0,10)) console.log(`  ${s.label} ${s.ms}ms tick=${s.tick} bullets=${s.bullets} @${s.x},${s.y}`);
}

runGame(9);
