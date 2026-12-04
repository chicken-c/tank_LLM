// 沙箱内 decide 微基准：同一静止局面反复调用，比较 ours 与基准的 vm 开销。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { PHASE } from '../src/game/constants.js';

function load(file) {
  const src = fs.readFileSync(file, 'utf8');
  const r = createStrategy({ source: src, filename: file, seed: 'bench' });
  if (!r.ok) throw new Error(r.error);
  return r;
}

function run(label, file) {
  const engine = new GameEngine({ seed: 'bench-map', autoStart: false, maxPlayers: 2, scoreToWin: 1 });
  const a = engine.join({ name: 'ours' }).player;
  const b = engine.join({ name: 'base' }).player;
  Object.assign(a.tank, { x: 400, y: 400, angle: 0, alive: true, cooldown: 0 });
  Object.assign(b.tank, { x: 520, y: 330, angle: 180, alive: true, cooldown: 0 });
  engine.phase = PHASE.PLAYING;
  engine.timeLeft = 60;
  engine.bullets = [
    { id: 1, x: 700, y: 400, vx: -320, vy: 0, ownerId: b.id, bounces: 0, removed: false },
    { id: 2, x: 200, y: 200, vx: 320, vy: 40, ownerId: a.id, bounces: 1, removed: false },
  ];
  const loaded = load(file);
  engine.setStrategy(a, loaded.controller);
  // 预热
  for (let i = 0; i < 30; i++) loaded.controller.decide(engine, a);
  const times = [];
  for (let i = 0; i < 500; i++) {
    const t0 = performance.now();
    loaded.controller.decide(engine, a);
    times.push(performance.now() - t0);
  }
  times.sort((x, y) => x - y);
  const sum = times.reduce((s, x) => s + x, 0);
  console.log(
    `${label.padEnd(22)} mean=${(sum / times.length).toFixed(3)}ms p50=${times[250].toFixed(3)} p99=${times[495].toFixed(3)} max=${times[499].toFixed(3)}`,
  );
}

run('ours', 'strategies/deepseek-v4.1-flash.js');
run('astra', 'strategies/gpt-6.2-astra.js');
