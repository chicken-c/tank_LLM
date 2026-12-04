// 临时性能剖析：脱离 vm 运行我们的策略，逐 tick 计时并打印最慢的 tick 特征。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { buildStrategyView } from '../src/views.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { loadStrategyFile } from '../src/strategy/loader.js';
import { circleHitsWalls as chwImpl, findNavPath, lineBlocked as lbImpl, pointSegmentDistance } from '../src/game/map.js';

const ourFile = 'strategies/deepseek-v4.1-flash.js';
const baseFile = 'strategies/gpt-6.2-astra.js';
const ourSrc = fs.readFileSync(ourFile, 'utf8');
const baseLoaded = loadStrategyFile({ file: baseFile, seed: 'profile#base' });
if (!baseLoaded.ok) throw new Error(baseLoaded.error);

const factory = new Function(
  'circleHitsWalls', 'lineBlocked', 'nextWaypoint', 'log',
  ourSrc + '\nreturn { decide: decide };',
);

let curWalls = [];
let engineRef = null;
let playerRef = null;
function circleHitsWalls(x, y, r, walls) {
  return !!chwImpl(x, y, r, walls || curWalls);
}
function lineBlocked(x1, y1, x2, y2, margin, walls) {
  const list = walls || curWalls;
  const gap = margin === undefined ? 6 : margin;
  const d = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(d / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (chwImpl(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, gap, list)) return true;
  }
  return false;
}
function nextWaypoint(x, y, lookahead = 3) {
  if (!engineRef || !playerRef) return null;
  const tank = playerRef.tank;
  const path = findNavPath(engineRef.nav, tank.x, tank.y, x, y);
  if (!path || path.length < 2) return null;
  const index = Math.min(Math.max(1, Math.floor(lookahead) || 1), path.length - 1);
  let point = path[index];
  if (Math.hypot(point.x - tank.x, point.y - tank.y) < 16 && index < path.length - 1) {
    point = path[index + 1];
  }
  return [point.x, point.y];
}
const strat = factory(circleHitsWalls, lineBlocked, nextWaypoint, () => {});

const seed = process.argv[2] || '20260101-g1';
const engine = new GameEngine({
  seed,
  mapStyle: 'open',
  maxPlayers: 2,
  autoStart: false,
  scoreToWin: 1,
  roundSeconds: 60,
});
const a = engine.join({ name: 'ours' }).player;
const b = engine.join({ name: 'base' }).player;
engine.setStrategy(b, baseLoaded.controller);
const state = {};
let slow = [];
const records = [];
engine.setStrategy(a, {
  name: 'ours',
  hash: null,
  startRound(eng, p) {
    engineRef = eng;
    playerRef = p;
    for (const k of Object.keys(state)) delete state[k];
    curWalls = eng.walls;
  },
  decide(eng, p) {
    engineRef = eng;
    playerRef = p;
    const view = buildStrategyView(eng, p);
    curWalls = view.walls;
    const raw = JSON.stringify(view);
    const t0 = performance.now();
    const out = strat.decide(JSON.parse(raw), state);
    const dt = performance.now() - t0;
    const bullets = view.bullets.length;
    const e = view.tanks.find((t) => !t.me && t.alive);
    records.push({ t: view.time, ms: dt, d: e ? e.distance : -1, bullets, phase: state.phaseTag || '' });
    if (dt > 0.8) {
      slow.push({
        t: view.time,
        ms: +dt.toFixed(3),
        d: e ? +e.distance.toFixed(1) : -1,
        bullets,
        me: [+view.tanks[0].x.toFixed(0), +view.tanks[0].y.toFixed(0)],
      });
    }
    return out;
  },
});
const started = engine.start();
if (!started.ok) throw new Error(started.error);

const DT = 1 / 60;
let now = 1_700_000_000_000;
let ticks = 0;
const t0 = performance.now();
while (ticks < 5000) {
  engine.tick(DT, now);
  now += DT * 1000;
  ticks += 1;
  if (engine.phase === 'round_over' || engine.phase === 'match_over') break;
}
const total = performance.now() - t0;
console.log(`seed=${seed} ticks=${ticks} wall=${(total / 1000).toFixed(1)}s winner=${engine.roundWinner || 'draw'}`);
slow.sort((x, y) => y.ms - x.ms);
console.log('slow ticks >0.8ms:', slow.length);
for (const s of slow.slice(0, 15)) console.log(JSON.stringify(s));
const avg = slow.reduce((s, x) => s + x.ms, 0) / Math.max(1, slow.length);
console.log('slow avg', avg.toFixed(2));
records.sort((x, y) => y.ms - x.ms);
console.log('top ticks:');
for (const r of records.slice(0, 12)) {
  console.log(`  ${r.ms.toFixed(3)}ms t=${r.t} d=${r.d.toFixed(0)} bullets=${r.bullets}`);
}
const totalMs = records.reduce((s, x) => s + x.ms, 0);
console.log(
  `ticks=${records.length} mean=${(totalMs / records.length).toFixed(3)} p99=${records[Math.floor(records.length * 0.01)]?.ms.toFixed(3)} max=${records[0]?.ms.toFixed(3)}`,
);
