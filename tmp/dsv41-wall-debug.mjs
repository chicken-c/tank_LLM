// 复现局面 5：贴墙反弹自伤，打印策略内部日志。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { borderWalls } from '../src/game/map.js';
import { PHASE } from '../src/game/constants.js';

let src = fs.readFileSync('strategies/deepseek-v4.1-flash.js', 'utf8');
src = src.replace(
  'var s = {\n    r:', 'var s = {\n    r:')
src = src.replace(
  '  state.s = s;\n  state.setup = true;', '  log("SETUP", "walls", (obs.walls||[]).length, "boxes", s.boxes.length);\n  state.s = s;\n  state.setup = true;')
src = src.replace(
  '  var len = Math.min(hit[0], s.bs * 2.6);\n  var dt = len / s.bs;', '  var len = Math.min(hit[0], s.bs * 2.6);\n  log("DIRECT", "ang", Math.round(ang), "wallD", hit[0].toFixed(1), "axis", hit[1]);\n  var dt = len / s.bs;')
src = src.replace(
  'if (selfT < info.firstT - 0.01) return { ok: false };',
  'log("SELF-CHECK", "poseAngle", Math.round(pose.angle), "enemyHitT", info.firstT.toFixed(2), "selfT", selfT.toFixed(2)); if (selfT < info.firstT - 0.01) return { ok: false };',
);
src = src.replace(
  'if (!ok) return { ok: false };\n  if (full) {',
  'if (!ok) return { ok: false };\n  if (full) {\n    log("FULL-EVAL", "angle", Math.round(pose.angle), "hits", info.hits, "currentT", info.currentT.toFixed(2), "firstT", info.firstT.toFixed(2));',
);
src = src.replace(
  '  if (fire) {\n    state.firedTick = state.tick;',
  '  if (fire) {\n    log("DECIDE-FIRE", "angle", Math.round(finalPose.angle), "aim", Math.round(aim), "bank", aimIsBank ? 1 : 0);\n    state.firedTick = state.tick;',
);

const engine = new GameEngine({
  seed: 'scenario',
  walls: [...borderWalls(), [460, 320, 460, 480]],
  maxPlayers: 2,
  autoStart: false,
  scoreToWin: 1,
  roundSeconds: 60,
});
const a = engine.join({ name: 'ours' }).player;
const b = engine.join({ name: 'enemy' }).player;
const loaded = createStrategy({ source: src, filename: 'ours-debug.js', seed: 'scenario' });
console.log('load', loaded.ok, loaded.error || '');
engine.setStrategy(a, loaded.controller);
engine.phase = PHASE.PLAYING;
engine.timeLeft = 60;
Object.assign(a.tank, { x: 400, y: 400, angle: 0, cooldown: 0, throttle: 'stop', turn: 'none', alive: true });
Object.assign(b.tank, { x: 540, y: 400, angle: Math.PI, cooldown: 0, throttle: 'stop', turn: 'none', alive: true });
engine.tick(1 / 60, 1_700_000_000_000);
console.log('lastAction', a.lastAction, 'bullets', engine.bullets.length, 'alive', a.tank.alive, 'angle', (a.tank.angle * 180 / Math.PI).toFixed(1));
console.log('logs:');
for (const l of a.strategy.getLogs()) console.log(' ', l);
if (engine.bullets.length) console.log('bullet', engine.bullets[0]);
for (let i = 0; i < 120; i++) {
  engine.tick(1 / 60, 1_700_000_000_000 + (i + 1) * 1000 / 60);
  if (!a.tank.alive) {
    console.log('自伤于 tick', i + 1, '事件', engine.events.at(-1)?.text);
    break;
  }
  if (engine.phase !== PHASE.PLAYING) break;
}
console.log('final alive', a.tank.alive, 'pos', a.tank.x.toFixed(0), a.tank.y.toFixed(0));
