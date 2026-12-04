// 每枪：开火帧我方位姿/朝向、敌车当时位姿与速度，子弹真实轨迹里离敌车最近时的敌车位置
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';
const ME = 'claude-opus-5.5';
function load(file, seed) {
  const r = createStrategy({ source: fs.readFileSync(file, 'utf8'), filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}
const seed = process.argv[2] || '20260101-g3';
const mine = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', `${seed}#${ME}`);
const foe = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', `${seed}#gemini`);
const engine = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
const a = engine.join({ name: ME }); engine.setStrategy(a.player, mine.controller);
const b = engine.join({ name: 'gemini' }); engine.setStrategy(b.player, foe.controller);
engine.start();
let now = 1_700_000_000_000;
let prev = new Set();
const shots = new Map();
let last = null;
for (let t = 0; t < 5000; t++) {
  const preA = { x: a.player.tank.x, y: a.player.tank.y, ang: a.player.tank.angle, thr: a.player.tank.throttle, turn: a.player.tank.turn };
  engine.tick(DT, now); now += DT * 1000;
  if (engine.phase === PHASE.COUNTDOWN) continue;
  if (engine.phase !== PHASE.PLAYING) break;
  const me = a.player.tank, ft = b.player.tank;
  for (const bl of engine.bullets) {
    if (bl.ownerId === a.player.id && !prev.has(bl.id)) {
      shots.set(bl.id, { id: bl.id, x0: bl.x, y0: bl.y, ang: Math.atan2(bl.vy, bl.vx), t, preA,
        fx: ft.x, fy: ft.y, fthr: ft.throttle, minD2: Infinity, minT: 0, mt: -1, bq: [] });
    }
  }
  prev = new Set(engine.bullets.map((x) => x.id));
  for (const bl of engine.bullets) {
    const s = shots.get(bl.id); if (!s) continue;
    const d2 = (bl.x - ft.x) ** 2 + (bl.y - ft.y) ** 2;
    if (d2 < s.minD2) { s.minD2 = d2; s.mt = t - s.t; s.atBullet = [bl.x, bl.y]; s.atFoe = [ft.x, ft.y]; }
  }
  last = { me, ft };
}
const arr = [...shots.values()];
for (const s of arr.slice(0, 8)) {
  const err = (Math.abs(s.ang - s.preA.ang) * 180 / Math.PI) % 360;
  console.log(`id=${s.id} 出膛角=${(s.ang*180/Math.PI).toFixed(1)} 开出前角=${(s.preA.ang*180/Math.PI).toFixed(1)} 转向=${s.preA.turn} 油门=${s.preA.thr}`);
  console.log(`   开火时敌=(${s.fx.toFixed(0)},${s.fy.toFixed(0)}) 油门=${s.fthr} | 最近=${Math.sqrt(s.minD2).toFixed(1)} @${(s.mt*DT).toFixed(2)}s 子弹=(${s.atBullet.map(v=>v.toFixed(0))}) 敌当时=(${s.atFoe.map(v=>v.toFixed(0))})`);
}
