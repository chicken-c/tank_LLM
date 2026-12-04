// 快速基准：对指定策略文件跑 4 个种子 × 10 局，输出 W-L-D / 自杀 / 超时
import { runSeries } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/arena.js';
import { loadStrategyEntries, toParticipant } from '/Users/lkm/Documents/Claude/tank_LLM/scripts/cli-utils.js';
import path from 'node:path';

const file = path.resolve(process.argv[2]);
const seeds = (process.argv[3] || '20260101,424242,31337,777777').split(',');
const [mine] = loadStrategyEntries([file]);
const [base] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js']);
if (!mine.ok) { console.error('load fail', mine.error); process.exit(1); }

let W = 0, L = 0, D = 0, su = 0, to = 0, er = 0, kills = 0, deaths = 0;
const perSeed = [];
for (const seed of seeds) {
  const r = runSeries({
    participants: [toParticipant(mine), toParticipant(base)],
    games: 10, baseSeed: seed, roundSeconds: 60, mapStyle: 'maze',
  });
  if (!r.ok) { console.error('run fail', r.error); process.exit(1); }
  const s = r.summary.find((x) => x.name === mine.name);
  W += s.wins; L += s.losses; D += s.draws;
  su += s.suicides; to += s.timeouts; er += s.errors;
  kills += s.kills; deaths += s.deaths;
  perSeed.push(`${seed.slice(-6)}:${s.wins}-${s.losses}-${s.draws}${s.suicides ? `(su${s.suicides})` : ''}${s.timeouts ? `(to${s.timeouts})` : ''}`);
}
console.log(`${mine.name} ${mine.hash.slice(0, 8)}  ${W}W-${L}L-${D}D  kills=${kills} deaths=${deaths} su=${su} to=${to} er=${er}`);
console.log('  ' + perSeed.join('  '));
