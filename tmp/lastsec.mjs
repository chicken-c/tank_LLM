// 死前最后 90 tick 的逐帧状态：是否开火、瞄准误差、LOS、动作
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT, BULLET } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { lineBlocked } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/map.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';
const ME = 'claude-opus-5.5';
function load(file, seed) {
  const r = createStrategy({ source: fs.readFileSync(file, 'utf8'), filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}
const seeds = process.argv.slice(2);
for (const seed of seeds) {
  const mine = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', `${seed}#${ME}`);
  const base = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', `${seed}#gemini`);
  const engine = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const a = engine.join({ name: ME }); engine.setStrategy(a.player, mine.controller);
  const b = engine.join({ name: 'gemini-4-hydrogen' }); engine.setStrategy(b.player, base.controller);
  engine.start();
  let now = 1_700_000_000_000;
  const rows = [];
  let prevCd = 0;
  let deathTick = -1;
  for (let t = 0; t < 5000; t++) {
    engine.tick(DT, now);
    now += DT * 1000;
    const me = a.player.tank, foe = b.player.tank;
    if (engine.phase !== PHASE.PLAYING) { if (engine.phase === PHASE.COUNTDOWN) continue; break; }
    const fired = me.cooldown > prevCd; prevCd = me.cooldown;
    const d = Math.hypot(foe.x - me.x, foe.y - me.y);
    const bear = Math.atan2(foe.y - me.y, foe.x - me.x);
    let err = Math.abs(bear - me.angle) % (Math.PI * 2); if (err > Math.PI) err = Math.PI * 2 - err;
    rows.push({ t, d, err: err * 180 / Math.PI, los: !lineBlocked(me.x, me.y, foe.x, foe.y, engine.walls, BULLET.radius), fired, canFire: me.canFire, cd: me.cooldown, thr: me.throttle, turn: me.turn, alive: me.alive, nb: engine.bullets.length });
    if (!me.alive) { deathTick = t; break; }
  }
  console.log(`\n### ${seed} winner=${engine.roundWinner} deathTick=${deathTick} total=${rows.length}`);
  if (deathTick < 0) continue;
  const st = Math.max(0, deathTick - 90);
  let fires = 0;
  for (let i = st; i < rows.length; i++) fires += rows[i].fired ? 1 : 0;
  console.log(`last 90 ticks: fires=${fires}`);
  for (let i = st; i < rows.length; i += 5) {
    const r = rows[i];
    console.log(`${r.t}\td=${r.d.toFixed(0)}\terr=${r.err.toFixed(0)}\tlos=${r.los?1:0}\tfire=${r.fired?1:0}\tcd=${r.cd.toFixed(2)}\t${r.thr}/${r.turn}\tbullets=${r.nb}`);
  }
}
