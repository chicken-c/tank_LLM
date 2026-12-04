// 用官方 runGame 跑，逐局记录我方是否阵亡、开火次数、死亡前 1s 的开火/瞄准状态
import { runGame } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/arena.js';
import { loadStrategyEntries, toParticipant } from '/Users/lkm/Documents/Claude/tank_LLM/scripts/cli-utils.js';
const ME = 'claude-opus-5.5';
const [a] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js']);
const [b] = loadStrategyEntries(['/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js']);
const seeds = process.argv.slice(2);
for (const base of seeds) {
  for (let i = 0; i < 10; i++) {
    const order = i % 2 === 0 ? [toParticipant(a), toParticipant(b)] : [toParticipant(b), toParticipant(a)];
    const g = runGame({ participants: order, seed: `${base}-g${i + 1}`, roundSeconds: 60, mapStyle: 'maze' });
    const mine = g.players.find((p) => p.name === ME);
    const foe = g.players.find((p) => p.name !== ME);
    console.log(`${base}-g${i + 1}\tseat=${mine.seat}\t${g.winner || 'DRAW:' + g.drawReason}\t${g.duration.toFixed(1)}s\tkills=${mine.kills} deaths=${mine.deaths} su=${mine.suicides}\tfoeK=${foe.kills} foeD=${foe.deaths}\tavg=${mine.avgMs.toFixed(2)} max=${mine.maxMs.toFixed(1)} to=${mine.timeouts} er=${mine.errors}`);
  }
}
