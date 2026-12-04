// 用沙箱内部计时，找单次 decide 耗时最长的 tick，并记录当时 obs 规模
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';

const ME = 'claude-opus-5.5';
const src = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', 'utf8');
const baseSrc = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', 'utf8');
const load = (source, filename, seed) => createStrategy({ source, filename, seed });

const rows = [];
for (const seed of (process.argv[2] || '31337').split(',')) {
  for (let gi = 0; gi < 10; gi++) {
    const s = `${seed}-g${gi + 1}`;
    const order = gi % 2 === 0 ? [ME, 'gemini'] : ['gemini', ME];
    const a = load(src, `${ME}.js`, `${s}#${ME}`);
    const b = load(baseSrc, 'gemini-4-hydrogen.js', `${s}#gemini-4-hydrogen`);
    const engine = new GameEngine({ seed: s, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
    const p1 = engine.join({ name: order[0] });
    const p2 = engine.join({ name: order[1] });
    const mineP = order[0] === ME ? p1 : p2;
    engine.setStrategy(p1.player, order[0] === ME ? a.controller : b.controller);
    engine.setStrategy(p2.player, order[1] === ME ? a.controller : b.controller);
    engine.start();
    let now = 1_700_000_000_000;
    for (let t = 0; t < 5000; t++) {
      engine.tick(DT, now); now += DT * 1000;
      if (engine.phase === PHASE.COUNTDOWN) continue;
      if (engine.phase !== PHASE.PLAYING) break;
      if (mineP.player.strategyStats.maxMs > (mineP._seen || 0)) {
        mineP._seen = mineP.player.strategyStats.maxMs;
        rows.push({ s, t, ms: mineP.player.strategyStats.maxMs, nb: engine.bullets.length });
      }
    }
  }
}
rows.sort((x, y) => y.ms - x.ms);
console.log('单局内 maxMs 递增记录（取每局最高点）:');
const seen = new Set();
for (const r of rows) {
  if (seen.has(r.s)) continue;
  seen.add(r.s);
  if (r.ms > 3) console.log(`  ${r.s} maxMs=${r.ms.toFixed(2)} @tick${r.t} bullets=${r.nb}`);
}
