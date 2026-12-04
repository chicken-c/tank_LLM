// 双方同一局的开火数/命中数与平均飞行距离
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';
const files = {
  claude: '/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js',
  gemini: '/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js',
};
function load(file, seed) {
  const r = createStrategy({ source: fs.readFileSync(file, 'utf8'), filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}
for (const seed of process.argv.slice(2)) {
  const eng = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const ca = load(files.claude, `${seed}#claude`);
  const cb = load(files.gemini, `${seed}#gemini`);
  const a = eng.join({ name: 'claude' }); eng.setStrategy(a.player, ca.controller);
  const b = eng.join({ name: 'gemini' }); eng.setStrategy(b.player, cb.controller);
  eng.start();
  let now = 1_700_000_000_000;
  let prev = new Set();
  const st = { claude: { shots: 0, hits: 0, dsum: 0 }, gemini: { shots: 0, hits: 0, dsum: 0 } };
  let baseKills = 0, claudeKills = 0;
  for (let t = 0; t < 5000; t++) {
    const deathsBefore = { claude: a.player.deaths, gemini: b.player.deaths };
    const lastFire = { claude: null, gemini: null };
    // 记录开火前距离
    const shotsThisTick = [];
    eng.tick(DT, now); now += DT * 1000;
    if (eng.phase === PHASE.COUNTDOWN) continue;
    if (eng.phase !== PHASE.PLAYING) break;
    const who = { [a.player.id]: 'claude', [b.player.id]: 'gemini' };
    for (const bl of eng.bullets) {
      if (!prev.has(bl.id)) {
        const k = who[bl.ownerId];
        st[k].shots++;
        const other = k === 'claude' ? b.player.tank : a.player.tank;
        const own = k === 'claude' ? a.player.tank : b.player.tank;
        st[k].dsum += Math.hypot(other.x - own.x, other.y - own.y);
      }
    }
    prev = new Set(eng.bullets.map((x) => x.id));
  }
  // 用顶层 count 统计
  for (const k of ['claude', 'gemini']) {
    const p = k === 'claude' ? a : b;
    console.log(`${seed} ${k}: shots=${st[k].shots} avgD=${(st[k].dsum / (st[k].shots || 1)).toFixed(0)} kills=${p.player.kills} deaths=${p.player.deaths} su=${p.player.suicides}`);
  }
  console.log(`  winner=${eng.roundWinner} dur=${(60 - eng.timeLeft).toFixed(0)}s`);
}
