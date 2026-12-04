#!/usr/bin/env node
// 锦标赛：全部策略的 1v1 循环赛 + 全员混战，固定种子、轮换座位。
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { listStrategyFiles } from '../src/strategy/loader.js';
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
const games = Math.max(1, Math.floor(Number(args.games) || 10));
const seed = String(args.seed || '20260101');
const roundSeconds = Math.max(5, Number(args['round-seconds']) || 60);
const fixedMap = Boolean(args['fixed-map']);
const only =
  typeof args.only === 'string'
    ? args.only.split(',').map((name) => name.trim()).filter(Boolean)
    : null;

let files = listStrategyFiles(config.strategyRoster, config.root);
if (only) {
  files = files.filter((file) => only.includes(path.basename(file, '.js')));
}
if (files.length < 2) {
  console.error(
    `需要至少 2 个策略文件；当前 ${files.length} 个。把模型产出的 strategy.js 放进 strategies/。`,
  );
  process.exit(1);
}

const loaded = loadStrategyEntries(files);
let loadFailed = false;
for (const entry of loaded) {
  if (!entry.ok) {
    console.error(`✗ ${path.basename(entry.file)}：${entry.error}`);
    loadFailed = true;
  }
}
const valid = loaded.filter((entry) => entry.ok);
if (valid.length < 2) {
  console.error('✗ 可用策略不足 2 个');
  process.exit(1);
}

console.log('策略锦标赛');
console.log(`策略  ${valid.map((entry) => `${entry.name}(${entry.hash.slice(0, 8)})`).join(', ')}`);
console.log(`1v1   ${games} 局/对，交换出生位`);
console.log(`混战  ${games} 局，轮换出生位，${valid.length} 人同场`);
console.log(`种子  ${seed}${fixedMap ? '（所有局同一张图）' : ''}\n`);

const totalStats = new Map(
  valid.map((entry) => [
    entry.name,
    {
      name: entry.name,
      hash: entry.hash,
      wins: 0,
      losses: 0,
      draws: 0,
      calls: 0,
      errors: 0,
      timeouts: 0,
      totalMs: 0,
      maxMs: 0,
      kills: 0,
      deaths: 0,
      suicides: 0,
      ffaWins: 0,
      ffaRounds: 0,
    },
  ]),
);

function mergeStats(target, summary) {
  target.calls += summary.calls;
  target.errors += summary.errors;
  target.timeouts += summary.timeouts;
  target.totalMs += summary.totalMs;
  target.maxMs = Math.max(target.maxMs, summary.maxMs);
  target.kills += summary.kills;
  target.deaths += summary.deaths;
  target.suicides += summary.suicides;
}

const h2h = {};
const pairs = [];
let failed = loadFailed;

console.log('1v1 循环赛');
for (let i = 0; i < valid.length; i++) {
  for (let j = i + 1; j < valid.length; j++) {
    const a = toParticipant(valid[i]);
    const b = toParticipant(valid[j]);
    const result = runSeries({
      participants: [a, b],
      games,
      baseSeed: `${seed}-${a.name}-vs-${b.name}`,
      fixedMap,
      roundSeconds,
      mapStyle: config.mapStyle,
    });
    if (!result.ok) {
      console.error(`✗ ${a.name} vs ${b.name}：${result.error}`);
      failed = true;
      continue;
    }
    const sa = result.summary.find((item) => item.name === a.name);
    const sb = result.summary.find((item) => item.name === b.name);
    const ta = totalStats.get(a.name);
    const tb = totalStats.get(b.name);
    ta.wins += sa.wins;
    ta.losses += sa.losses;
    ta.draws += sa.draws;
    tb.wins += sb.wins;
    tb.losses += sb.losses;
    tb.draws += sb.draws;
    mergeStats(ta, sa);
    mergeStats(tb, sb);

    h2h[a.name] = h2h[a.name] || {};
    h2h[b.name] = h2h[b.name] || {};
    h2h[a.name][b.name] = { w: sa.wins, l: sa.losses, d: sa.draws };
    h2h[b.name][a.name] = { w: sb.wins, l: sb.losses, d: sb.draws };
    pairs.push({
      a: a.name,
      b: b.name,
      aWins: sa.wins,
      bWins: sb.wins,
      draws: sa.draws,
      result,
    });
    console.log(
      `${pad(a.name, 12)} ${lpad(sa.wins, 3)} : ${lpad(sb.wins, 3)} ${pad(b.name, 12)}  平 ${sa.draws}`,
    );
  }
}

console.log('\n1v1 对战矩阵（行 vs 列：胜-负-平）');
const names = valid.map((entry) => entry.name);
const width = Math.max(10, ...names.map((name) => name.length)) + 2;
console.log(pad('', width) + names.map((name) => pad(name, width)).join(''));
for (const a of names) {
  const row = names
    .map((b) => {
      if (a === b) return pad('—', width);
      const cell = h2h[a]?.[b];
      return pad(cell ? `${cell.w}-${cell.l}-${cell.d}` : '—', width);
    })
    .join('');
  console.log(pad(a, width) + row);
}

let ffa = null;
if (valid.length >= 3) {
  console.log(`\n${valid.length} 人混战`);
  ffa = runSeries({
    participants: valid.map(toParticipant),
    games,
    baseSeed: `${seed}-ffa`,
    fixedMap,
    roundSeconds,
    mapStyle: config.mapStyle,
  });
  if (!ffa.ok) {
    console.error(`✗ 混战：${ffa.error}`);
    failed = true;
  } else {
    for (const item of ffa.summary) {
      const total = totalStats.get(item.name);
      total.ffaWins = item.wins;
      total.ffaRounds = games;
      mergeStats(total, item);
    }
    const ranked = [...ffa.summary].sort((a, b) => b.winRate - a.winRate);
    for (const item of ranked) {
      console.log(
        `${pad(item.name, 12)} ${lpad(item.wins, 3)}/${lpad(games, 3)}  ${lpad(pct(item.wins, games), 7)}  击杀 ${item.kills}  死亡 ${item.deaths}  自杀 ${item.suicides}`,
      );
    }
  }
}

console.log('\n汇总');
const header = [
  '策略',
  '1v1 W-L-D',
  '1v1 胜率',
  '混战胜',
  '击杀',
  '死亡',
  '自杀',
  '错误',
  '超时',
  '平均ms',
  '最大ms',
  '哈希',
];
const widths = [12, 10, 8, 7, 6, 6, 6, 6, 6, 9, 9, 12];
console.log(header.map((h, i) => (i === 0 ? pad(h, widths[i]) : lpad(h, widths[i]))).join(' '));
const summary = [...totalStats.values()].map((item) => ({
  ...item,
  avgMs: item.calls ? item.totalMs / item.calls : 0,
  oneVsOneRounds: item.wins + item.losses + item.draws,
}));
summary.sort((a, b) => b.wins - a.wins || b.ffaWins - a.ffaWins);
for (const item of summary) {
  const row = [
    item.name,
    `${item.wins}-${item.losses}-${item.draws}`,
    pct(item.wins, item.oneVsOneRounds),
    item.ffaRounds ? `${item.ffaWins}/${item.ffaRounds}` : '—',
    item.kills,
    item.deaths,
    item.suicides,
    item.errors,
    item.timeouts,
    ms(item.avgMs),
    ms(item.maxMs),
    item.hash.slice(0, 10),
  ];
  console.log(row.map((v, i) => (i === 0 ? pad(v, widths[i]) : lpad(v, widths[i]))).join(' '));
  if (item.errors > 0 || item.timeouts > 0) failed = true;
}

if (args.json && typeof args.json === 'string') {
  const outFile = resolveFromRoot(args.json);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    config: { games, seed, roundSeconds, fixedMap, only, mapStyle: config.mapStyle },
    strategies: valid.map((entry) => ({
      name: entry.name,
      file: entry.file,
      hash: entry.hash,
      bytes: entry.bytes,
    })),
    pairs,
    ffa,
    summary,
  };
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n报告写入 ${outFile}`);
}

if (failed) {
  console.error('\n✗ 存在加载失败、运行错误或超时');
  process.exit(1);
}
console.log('\n✓ 完成');
