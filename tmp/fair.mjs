// 与 runGame 完全对齐（策略种子 = seed#name、座位按局号轮换），记录击杀事件
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';
const ME = 'claude-opus-5.5';
const FOE = 'gemini-4-hydrogen';
const FILES = { [ME]: '/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', [FOE]: '/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js' };
function load(name, seed) {
  const r = createStrategy({ source: fs.readFileSync(FILES[name], 'utf8'), filename: `${name}.js`, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}
export function play(seed, gi, opts = {}) {
  const order = gi % 2 === 0 ? [ME, FOE] : [FOE, ME];
  const strategies = {};
  for (const n of order) strategies[n] = load(n, `${seed}#${n}`);
  const events = [];
  const engine = new GameEngine({ seed, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60, onEvent: (e) => events.push(e) });
  const players = {};
  for (const n of order) { const j = engine.join({ name: n }); players[n] = j.player; engine.setStrategy(j.player, strategies[n].controller); }
  engine.start();
  let now = 1_700_000_000_000;
  for (let t = 0; t < 5000; t++) {
    if (opts.onTick) opts.onTick(t, engine, players, order);
    engine.tick(DT, now); now += DT * 1000;
    if (engine.phase === PHASE.COUNTDOWN) continue;
    if (engine.phase !== PHASE.PLAYING) break;
  }
  return { engine, players, events, order };
}
if (process.argv[1].endsWith('fair.mjs')) {
  const base = process.argv[2] || '20260101';
  for (let gi = 0; gi < 10; gi++) {
    const seed = `${base}-g${gi + 1}`;
    const r = play(seed, gi);
    const kills = r.events.filter((e) => e.type === 'kill').map((e) => e.text);
    const p = r.players[ME];
    console.log(`${seed} seat=${p.seat} ${r.engine.roundWinner || 'DRAW'} ${(60-r.engine.timeLeft).toFixed(0)}s kills=${p.kills} D=${p.deaths} su=${p.suicides} | ${kills.join(' ; ')}`);
  }
}
