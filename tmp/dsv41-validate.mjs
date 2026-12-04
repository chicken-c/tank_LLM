// 临时验证脚本：deepseek-v4.1-flash vs gpt-6.2-astra（不修改任何正式文件）
import fs from 'node:fs';
import { loadStrategyFile } from '../src/strategy/loader.js';
import { runSeries } from '../src/strategy/arena.js';

function load(file, name) {
  const r = loadStrategyFile({ file, seed: `tmp#${name}` });
  if (!r.ok) throw new Error(`${file}: ${r.error}`);
  return {
    kind: 'strategy',
    name: r.name,
    file,
    source: r.controller.source,
    hash: r.hash,
  };
}

const ours = load('strategies/deepseek-v4.1-flash.js', 'ours');
const baseFile = process.argv[5] || 'strategies/gpt-6.2-astra.js';
const base = load(baseFile, 'base');
console.log('ours  ', ours.name, ours.hash);
console.log('base  ', base.name, base.hash);

const games = Math.max(1, Math.floor(Number(process.argv[2]) || 10));
const seed = process.argv[3] || '20260101';
const result = runSeries({
  participants: [ours, base],
  games,
  baseSeed: seed,
  fixedMap: false,
  roundSeconds: 60,
  mapStyle: 'open',
});
if (!result.ok) {
  console.error(result.error);
  process.exit(1);
}

for (const g of result.games) {
  const seats = g.players
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((p) => `${p.name}@${p.seat}`)
    .join(', ');
  const winner = g.winner || `平局(${g.drawReason})`;
  console.log(
    `#${String(g.index).padStart(2)} seed=${g.seed.padEnd(18)} ${winner.padEnd(18)} ${g.duration.toFixed(1)}s  ${seats}`,
  );
}

console.log('\n汇总');
for (const s of result.summary) {
  console.log(
    `${s.name.padEnd(22)} W${s.wins} L${s.losses} D${s.draws}  击杀${s.kills} 死亡${s.deaths} 自杀${s.suicides} 错误${s.errors} 超时${s.timeouts} 平均${s.avgMs.toFixed(3)}ms 最大${s.maxMs.toFixed(3)}ms`,
  );
  console.log(`  对峙 ${JSON.stringify(s.standoff)}`);
}
const timeouts = result.games.filter((g) => !g.winner && g.drawReason === 'timeout').length;
console.log(`超时平局 ${timeouts} 局`);

if (process.argv[4]) {
  fs.writeFileSync(process.argv[4], JSON.stringify(result, null, 2) + '\n');
  console.log('写入', process.argv[4]);
}
