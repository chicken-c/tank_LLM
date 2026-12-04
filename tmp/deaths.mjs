// 统计死因：击杀者、子弹反弹次数、死亡时刻双方距离与 LOS
import { GameEngine } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/engine.js';
import { PHASE, DT, BULLET } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
import { lineBlocked } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/map.js';
import { createStrategy } from '/Users/lkm/Documents/Claude/tank_LLM/src/strategy/sandbox.js';
import fs from 'node:fs';

const ME = 'claude-opus-5.5';
const FOE = 'gemini-4-hydrogen';

function load(file, seed) {
  const src = fs.readFileSync(file, 'utf8');
  const r = createStrategy({ source: src, filename: file, seed });
  if (!r.ok) throw new Error(r.error);
  return r;
}

function play(seed) {
  const mine = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/claude-opus-5.5.js', `${seed}#${ME}`);
  const base = load('/Users/lkm/Documents/Claude/tank_LLM/strategies/gemini-4-hydrogen.js', `${seed}#${FOE}`);
  const engine = new GameEngine({ seed, maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const a = engine.join({ name: ME });
  engine.setStrategy(a.player, mine.controller);
  const b = engine.join({ name: FOE });
  engine.setStrategy(b.player, base.controller);
  engine.start();
  let now = 1_700_000_000_000;
  let info = null;
  const rec = [];
  let lastBullets = new Map();
  for (let t = 0; t < 5000; t++) {
    const before = new Map();
    for (const bl of engine.bullets) before.set(bl, { x: bl.x, y: bl.y, b: bl.bounces, o: bl.ownerId });
    engine.tick(DT, now);
    now += DT * 1000;
    if (engine.phase === PHASE.PLAYING) {
      // 记录每颗子弹的生命：谁打的、几次反弹
      for (const [bl, s] of before) if (!engine.bullets.includes(bl)) { /* gone */ }
    }
    if (!info && engine.phase === PHASE.ROUND_OVER) {
      const me = a.player.tank;
      const foe = b.player.tank;
      info = {
        seed, winner: engine.roundWinner, dur: +(60 - engine.timeLeft).toFixed(1),
        mineDead: !me.alive, foeDead: !foe.alive,
        d: +Math.hypot(foe.x - me.x, foe.y - me.y).toFixed(0),
        los: !lineBlocked(me.x, me.y, foe.x, foe.y, engine.walls, BULLET.radius),
        me: [+me.x.toFixed(0), +me.y.toFixed(0)],
        foe: [+foe.x.toFixed(0), +foe.y.toFixed(0)],
        mineKills: a.player.kills, mineDeaths: a.player.deaths, mineSu: a.player.suicides,
      };
      break;
    }
  }
  return info;
}

const seeds = process.argv.slice(2);
const out = [];
for (const s of seeds) for (let g = 1; g <= 10; g++) {
  const r = play(`${s}-g${g}`);
  if (r) out.push(r);
}
for (const r of out) {
  console.log(`${r.seed}\t${r.winner || 'DRAW'}\t${r.dur}s\tmeDead=${r.mineDead?1:0} foeDead=${r.foeDead?1:0}\td=${r.d} los=${r.los?1:0}\tme=${r.me} foe=${r.foe}`);
}
const wins = out.filter(r => r.winner === ME).length;
const draws = out.filter(r => !r.winner).length;
console.log(`\n${ME} ${wins}W-${out.length-wins-draws}L-${draws}D  suicide=${out.reduce((n,r)=>n+r.mineSu,0)}`);
