// 包装 controller，找出耗时 >5ms 的调用，并记录当时的观测规模
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';

const ME = 'claude-opus-5.5';
const src = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', 'utf8');
const baseSrc = fs.readFileSync('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', 'utf8');

function load(source, filename, seed) {
  const r = createStrategy({ source, filename, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}

const slow = [];
for (const seed of (process.argv[2] || '31337').split(',')) {
  for (let gi = 0; gi < 10; gi++) {
    const s = `${seed}-g${gi + 1}`;
    const order = gi % 2 === 0 ? [ME, 'gemini'] : ['gemini', ME];
    const a = load(src, `${ME}.js`, `${s}#${ME}`);
    const b = load(baseSrc, 'gemini-4-hydrogen.js', `${s}#gemini-4-hydrogen`);
    const ctrl = { c: null, g: null };
    const wrapA = (obs, st) => {
      const t0 = performance.now();
      const out = a.controller(obs, st);
      const dt = performance.now() - t0;
      if (dt > 4) slow.push({ s, who: ME, t: +dt.toFixed(2), nb: (obs.bullets || []).length, nt: (obs.tanks || []).length, ph: obs.phase });
      return out;
    };
    const wrapB = (obs, st) => b.controller(obs, st);
    const engine = new GameEngine({ seed: s, mapStyle: 'maze', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
    const p1 = engine.join({ name: order[0] });
    const p2 = engine.join({ name: order[1] });
    engine.setStrategy(p1.player, order[0] === ME ? wrapA : wrapB);
    engine.setStrategy(p2.player, order[1] === ME ? wrapA : wrapB);
    engine.start();
    let now = 1_700_000_000_000;
    for (let t = 0; t < 5000; t++) {
      engine.tick(DT, now); now += DT * 1000;
      if (engine.phase === PHASE.COUNTDOWN) continue;
      if (engine.phase !== PHASE.PLAYING) break;
    }
  }
}
slow.sort((x, y) => y.t - x.t);
console.log(`>4ms 的调用 ${slow.length} 次`);
for (const x of slow.slice(0, 15)) console.log(`  ${x.s} ${x.t}ms bullets=${x.nb} tanks=${x.nt}`);
