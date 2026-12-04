// 找出超时/自杀的具体局与耗时
import { runGame } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/arena.js';
import { loadStrategyEntries, toParticipant } from '/Users/lkm/Documents/Claude/tank_LLM/scripts/cli-utils.js';
import path from 'node:path';

const file = path.resolve(process.argv[2]);
const seeds = (process.argv[3] || '20260101,424242,31337,777777').split(',');
const [mine] = loadStrategyEntries([file]);
const [base] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js']);

for (const seed of seeds) {
  for (let i = 0; i < 10; i++) {
    const order = i % 2 === 0 ? [toParticipant(mine), toParticipant(base)] : [toParticipant(base), toParticipant(mine)];
    const g = runGame({ participants: order, seed: `${seed}-g${i + 1}`, roundSeconds: 60, mapStyle: 'maze' });
    if (!g.ok) { console.log('FAIL', g.error); continue; }
    const m = g.players.find((p) => p.name === mine.name);
    const bad = [];
    if (m.timeouts) bad.push(`超时${m.timeouts}(max ${m.maxMs.toFixed(1)}ms)`);
    if (m.suicides) bad.push(`自杀${m.suicides}`);
    if (m.errors) bad.push(`错误${m.errors}`);
    if (bad.length) console.log(`${seed}-g${i + 1}  ${g.winner || 'DRAW'}  ${bad.join(' ')}  avg=${m.avgMs.toFixed(2)}`);
  }
}
