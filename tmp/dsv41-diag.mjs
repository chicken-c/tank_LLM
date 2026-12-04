// 诊断对局：统计双方开火、命中、死亡时刻与事件。
import fs from 'node:fs';
import { GameEngine } from '../src/game/engine.js';
import { createStrategy } from '../src/strategy/sandbox.js';

const ourSrc = fs.readFileSync('strategies/deepseek-v4.1-flash.js', 'utf8');
const baseFile = process.env.BASE_FILE || 'strategies/gpt-6.2-astra.js';
const baseSrc = fs.readFileSync(baseFile, 'utf8');
function load(name, src) {
  const r = createStrategy({ source: src, filename: name, seed: `diag#${name}` });
  if (!r.ok) throw new Error(r.error);
  return r.controller;
}

const seeds = process.argv.slice(2);
const list = seeds.length ? seeds : Array.from({ length: 10 }, (_, i) => `20260101-g${i + 1}`);

function play(seed) {
  const engine = new GameEngine({ seed, mapStyle: 'open', maxPlayers: 2, autoStart: false, scoreToWin: 1, roundSeconds: 60 });
  const a = engine.join({ name: 'ours' }).player;
  const b = engine.join({ name: 'base' }).player;
  engine.setStrategy(a, load('ours.js', ourSrc));
  engine.setStrategy(b, load('base.js', baseSrc));
  const fires = { ours: [], base: [] };
  const byId = new Map([[a.id, 'ours'], [b.id, 'base']]);
  const kills = [];
  const origFire = engine.fire.bind(engine);
  engine.fire = (player) => {
    const before = engine.bullets.length;
    const r = origFire(player);
    if (r.ok && engine.bullets.length > before) {
      const other = player.id === a.id ? b : a;
      fires[byId.get(player.id)].push({
        t: engine.simTime,
        d: +Math.hypot(other.tank.x - player.tank.x, other.tank.y - player.tank.y).toFixed(0),
        ang: +((player.tank.angle * 180) / Math.PI).toFixed(0),
        bear: +((Math.atan2(other.tank.y - player.tank.y, other.tank.x - player.tank.x) * 180) / Math.PI).toFixed(0),
      });
    }
    return r;
  };
  const origKill = engine.killTank.bind(engine);
  engine.killTank = (victim, bullet) => {
    const shooter = engine.playerById(bullet.ownerId);
    kills.push({
      t: +engine.simTime.toFixed(2),
      victim: byId.get(victim.id),
      shooter: shooter ? byId.get(shooter.id) : null,
      suicide: shooter && shooter.id === victim.id,
      d: shooter ? +Math.hypot(shooter.tank.x - victim.tank.x, shooter.tank.y - victim.tank.y).toFixed(0) : null,
      at: [+victim.tank.x.toFixed(0), +victim.tank.y.toFixed(0)],
    });
    return origKill(victim, bullet);
  };
  engine.start();
  let now = 1_700_000_000_000;
  let ticks = 0;
  while (ticks < 4000) {
    engine.tick(1 / 60, now);
    now += 1000 / 60;
    ticks += 1;
    if (engine.phase === 'round_over' || engine.phase === 'match_over') break;
  }
  const events = engine.events.filter((e) => e.type === 'kill' || e.type === 'round_end').map((e) => e.text);
  return {
    seed,
    winner: engine.roundWinner || 'draw',
    dur: +(60 - engine.timeLeft).toFixed(1),
    fires: { ours: fires.ours.length, base: fires.base.length },
    kills,
    events,
    fireDetail: fires,
  };
}

for (const seed of list) {
  const r = play(seed);
  console.log(`\n=== ${r.seed} winner=${r.winner} dur=${r.dur}s fires ours=${r.fires.ours} base=${r.fires.base}`);
  console.log('kills:', JSON.stringify(r.kills));
  console.log('events:', r.events.join(' | '));
  console.log('our shots:', r.fireDetail.ours.map((f) => `${f.t.toFixed(1)}s d${f.d} a${f.ang}/b${f.bear}`).join('  '));
  console.log('base shots:', r.fireDetail.base.map((f) => `${f.t.toFixed(1)}s d${f.d} a${f.ang}/b${f.bear}`).join('  '));
}
