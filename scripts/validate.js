#!/usr/bin/env node
// 正式验证固定使用同一版基准；重新冻结参赛名单不应改变基准。
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { MAP_LABELS } from '../src/game/constants.js';
import { runSeries } from '../src/strategy/arena.js';
import {
  parseArgs,
  resolveFromRoot,
  loadStrategyEntries,
  toParticipant,
  pct,
  pad,
  lpad,
  ms,
} from './cli-utils.js';

const args = parseArgs();
if (!args.strategy || typeof args.strategy !== 'string') {
  console.error('用法：npm run validate -- --strategy strategies/example.js [--games 10] [--seed 20260101] [--round-seconds 60] [--fixed-map] [--out validation/example.json] [--expect-hash <sha256>]');
  process.exit(2);
}

const file = resolveFromRoot(args.strategy);
const games = Math.max(1, Math.floor(Number(args.games) || 10));
const seed = String(args.seed || '20260101');
const roundSeconds = Math.max(5, Number(args['round-seconds']) || 60);
const fixedMap = Boolean(args['fixed-map']);
const expectHash = typeof args['expect-hash'] === 'string' ? args['expect-hash'] : null;

const loaded = loadStrategyEntries([file])[0];
if (!loaded.ok) {
  console.error(`✗ 策略加载失败：${loaded.error}`);
  process.exit(1);
}
if (expectHash && loaded.hash !== expectHash) {
  console.error(`✗ 策略哈希不匹配：期望 ${expectHash}，实际 ${loaded.hash}`);
  process.exit(1);
}

const strategy = toParticipant(loaded);
const baselineFile = 'strategies/gemini-4-hydrogen.js';
const baselineHash = 'cd13defacea83531aaf9ec2d14ab66abd204123a071cae5a6cf68467523f9d15';
const [baseline] = loadStrategyEntries([resolveFromRoot(baselineFile)]);
if (!baseline.ok || baseline.hash !== baselineHash) {
  console.error(`✗ 正式基准不可用：${baselineFile}：${baseline.error || `哈希不匹配（实际 ${baseline.hash}，期望 ${baselineHash}）`}`);
  process.exit(1);
}
if (strategy.name === baseline.name || strategy.hash === baseline.hash) {
  console.error('✗ 不能提交与正式基准同名或源码相同的策略进行自对战验证');
  process.exit(1);
}
const participants = [strategy, toParticipant(baseline)];

console.log(`验证赛  ${strategy.name} vs ${baseline.name}`);
console.log(`基准    ${baselineFile}  ${baseline.hash}`);
console.log(`文件    ${file}`);
console.log(`哈希    ${strategy.hash}`);
console.log(`局数    ${games}（1 局 = 1 回合，每局交换出生位）`);
console.log(`种子    ${seed}${fixedMap ? '（所有局使用同一张图）' : '（每局换图）'}`);
console.log(`地图    ${MAP_LABELS[config.mapStyle] ?? config.mapStyle}`);
console.log('');

const result = runSeries({
  participants,
  games,
  baseSeed: seed,
  fixedMap,
  roundSeconds,
  mapStyle: config.mapStyle,
});
if (!result.ok) {
  console.error(`✗ 评测失败：${result.error}`);
  process.exit(1);
}

for (const game of result.games) {
  const seats = game.players
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((p) => `${p.name}@${p.seat}`)
    .join(', ');
  const winner = game.winner || `平局${game.drawReason ? `(${game.drawReason})` : ''}`;
  console.log(
    `#${lpad(game.index, 2)}  seed=${pad(game.seed, 22)}  ${pad(winner, 16)}  ${pad(`${game.duration.toFixed(1)}s`, 7)}  ${seats}`,
  );
}

console.log('\n汇总');
const header = ['策略', 'W-L-D', '胜率', '击杀', '死亡', '自杀', '错误', '超时', '平均ms', '最大ms', '哈希'];
const widths = [12, 9, 8, 6, 6, 6, 6, 6, 9, 9, 12];
console.log(header.map((h, i) => (i === 0 ? pad(h, widths[i]) : lpad(h, widths[i]))).join(' '));
for (const item of result.summary) {
  const row = [
    item.name,
    `${item.wins}-${item.losses}-${item.draws}`,
    pct(item.wins, games),
    item.kills,
    item.deaths,
    item.suicides,
    item.errors,
    item.timeouts,
    ms(item.avgMs),
    ms(item.maxMs),
    (item.hash || '—').slice(0, 10),
  ];
  console.log(
    row.map((v, i) => (i === 0 ? pad(v, widths[i]) : lpad(v, widths[i]))).join(' '),
  );
}

const failed = result.summary.some((item) => item.errors > 0 || item.timeouts > 0);

console.log('\n近距离对峙（射线通且 ≤200px；10 局合计，最长段取最大）');
for (const item of result.summary) {
  const so = item.standoff;
  if (!so) continue;
  console.log(
    `${pad(item.name, 18)} 近距有射线 ${lpad(so.closeSec.toFixed(1), 6)}s ｜ 对准就绪 ${lpad(so.aimedSec.toFixed(1), 6)}s ｜ 其中未开火 ${lpad(so.heldSec.toFixed(1), 6)}s ｜ 最长连续不开火 ${lpad(so.longestQuietSec.toFixed(1), 5)}s`,
  );
}

if (args.out && typeof args.out === 'string') {
  const outFile = resolveFromRoot(args.out);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    strategy: {
      name: strategy.name,
      file,
      hash: strategy.hash,
      bytes: loaded.bytes,
    },
    opponent: baseline.name,
    opponentFile: baselineFile,
    opponentHash: baseline.hash,
    config: result.config,
    games: result.games,
    summary: result.summary,
  };
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n报告写入 ${outFile}`);
}

if (failed) {
  console.error('\n✗ 验证未通过：策略存在运行错误或超时');
  process.exit(1);
}
console.log('\n✓ 验证通过');
