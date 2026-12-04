// 复盘：对每枪，比较「不提前量」与「0.3s 平均速度提前量」谁更接近真实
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
const foes = [];
const out = [];
for (let t = 0; t < 5000; t++) {
  engine.tick(DT, now); now += DT * 1000;
  if (engine.phase === PHASE.COUNTDOWN) continue;
  if (engine.phase !== PHASE.PLAYING) break;
  const me = a.player.tank, ft = b.player.tank;
  foes.push({ t, x: ft.x, y: ft.y, thr: ft.throttle });
  for (const bl of engine.bullets) {
    if (bl.ownerId === a.player.id && !prev.has(bl.id)) {
      // 估计 0.3s 平均速度
      const i0 = Math.max(0, foes.length - 19);
      const dts = foes[foes.length - 1].t - foes[i0].t;
      const vx = dts > 0 ? (ft.x - foes[i0].x) / (dts * DT) : 0;
      const vy = dts > 0 ? (ft.y - foes[i0].y) / (dts * DT) : 0;
      const d0 = Math.hypot(ft.x - me.x, ft.y - me.y);
      const tf = d0 / 320;
      const aimNow = Math.atan2(ft.y - me.y, ft.x - me.x);
      const aimAdv = Math.atan2(ft.y + vy * tf - me.y, ft.x + vx * tf - me.x);
      out.push({ id: bl.id, t, mx: me.x, my: me.y, fx: ft.x, fy: ft.y, vx, vy, tf, aimNow, aimAdv, ang: Math.atan2(bl.vy, bl.vx), minD2: Infinity });
    }
  }
  prev = new Set(engine.bullets.map((x) => x.id));
  for (const bl of engine.bullets) {
    const rec = out.find((o) => o.id === bl.id);
    if (!rec) continue;
    const d2 = (bl.x - ft.x) ** 2 + (bl.y - ft.y) ** 2;
    if (d2 < rec.minD2) rec.minD2 = d2;
  }
}
function pred(dist, ang) { // 沿 ang 射线最近到敌车的距离（无墙）
  return dist;
}
let nNow = 0, nAdv = 0;
for (const o of out) {
  // 到「当前敌位」和「提前量敌位」的横向偏差（垂直距离）
  const dn = Math.abs(Math.sin(o.aimNow - o.ang)) * Math.hypot(o.fx - o.mx, o.fy - o.my);
  const dadv = Math.abs(Math.sin(o.aimAdv - o.ang)) * Math.hypot(o.fx - o.mx, o.fy - o.my);
  if (dn < 18) nNow++;
  if (dadv < 18) nAdv++;
  console.log(`id=${o.id} 实际最近=${Math.sqrt(o.minD2).toFixed(0)} 无提前量偏差=${dn.toFixed(0)} 有提前量偏差=${dadv.toFixed(0)} |v|=${Math.hypot(o.vx,o.vy).toFixed(0)} 飞行=${(o.tf).toFixed(2)}s 敌油门=${foes.find(f=>f.t===o.t)?.thr}`);
}
console.log(`\n28px 内: 不提前量 ${nNow}/${out.length}, 提前量 ${nAdv}/${out.length}`);
