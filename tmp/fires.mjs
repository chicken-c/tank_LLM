// 统计每局我方开了多少枪、命中率、以及"有视线却不开火"的帧数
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
const base = process.argv[2];
for (let gi = 0; gi < 10; gi++) {
  const seed = `${base}-g${gi + 1}`;
  const seat = gi % 2;
  const fileA = '/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js';
  const fileB = '/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js';
  const mine = load(seat === 0 ? fileA : fileB, `${seed}#${ME}`);
  const foeC = load(seat === 0 ? fileB : fileA, `${seed}#gemini-4-hydrogen`);
  const engine = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const first = engine.join({ name: seat === 0 ? ME : 'gemini-4-hydrogen' });
  const second = engine.join({ name: seat === 0 ? 'gemini-4-hydrogen' : ME });
  const myP = seat === 0 ? first : second;
  engine.setStrategy(first.player, seat === 0 ? mine.controller : foeC.controller);
  engine.setStrategy(second.player, seat === 0 ? foeC.controller : mine.controller);
  engine.start();
  let now = 1_700_000_000_000;
  let fires = 0, losFrames = 0, noFireLos = 0, aimedNoFire = 0, ticks = 0;
  let prevCd = 0;
  // 追子弹：fire 后记录新子弹 id
  let seen = new Set();
  let myShots = 0;
  for (let t = 0; t < 5000; t++) {
    engine.tick(DT, now); now += DT * 1000;
    if (engine.phase === PHASE.COUNTDOWN) continue;
    if (engine.phase !== PHASE.PLAYING) break;
    ticks++;
    const me = myP.player.tank;
    const foe = (seat === 0 ? second : first).player.tank;
    const cdUp = me.cooldown > prevCd;
    if (cdUp) fires++;
    prevCd = me.cooldown;
    const los = !lineBlocked(me.x, me.y, foe.x, foe.y, engine.walls, BULLET.radius);
    if (los) losFrames++;
    if (los && me.canFire && !cdUp) {
      noFireLos++;
      const bear = Math.atan2(foe.y - me.y, foe.x - me.x);
      let err = Math.abs(bear - me.angle) % (Math.PI * 2); if (err > Math.PI) err = Math.PI * 2 - err;
      const d = Math.hypot(foe.x - me.x, foe.y - me.y);
      if (d <= 200 && err * 180 / Math.PI < 4) aimedNoFire++;
    }
    for (const bl of engine.bullets) {
      if (!seen.has(bl) && bl.ownerId === myP.player.id) { seen.add(bl); myShots++; }
    }
  }
  console.log(`${seed}\tseat=${seat}\t${engine.roundWinner || 'DRAW'}\t${(60 - engine.timeLeft).toFixed(0)}s\tfires=${fires} shots=${myShots}\tlosFrames=${losFrames} losNoFire=${noFireLos} aimedNoFire=${aimedNoFire}\tkills=${myP.player.kills} deaths=${myP.player.deaths}`);
}
