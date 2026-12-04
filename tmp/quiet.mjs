// 逐局列出「自动结束」和无人击杀的局，看是不是超时平局
import { runSeries } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/arena.js';
import { loadStrategyEntries, toParticipant } from '/Users/lkm/Documents/Claude/tank_LLM/scripts/cli-utils.js';
const [a] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js']);
const [b] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js']);
const r = runSeries({ participants: [toParticipant(a), toParticipant(b)], games: 10, baseSeed: process.argv[2] || '20260101', roundSeconds: 60, mapStyle: 'maze' });
for (const g of r.games) {
  const k = Object.fromEntries(g.kills || []);
  console.log(g.index, g.seed, g.winner || 'DRAW:' + g.drawReason, g.duration.toFixed(1) + 's', JSON.stringify(g.kills));
}
console.log(JSON.stringify(r.summary.map(s => ({ n: s.name, w: s.wins, l: s.losses, d: s.draws, su: s.suicides, to: s.timeouts, er: s.errors, kills: s.kills }))));
