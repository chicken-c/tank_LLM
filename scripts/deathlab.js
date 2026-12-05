#!/usr/bin/env node
// 死亡诊断：用同一套引擎跑对局，逐次记录死亡瞬间的几何与操作细节。
import fs from 'node:fs';
import path from 'node:path';
import { BULLET, DT, PHASE, TANK } from '../src/game/constants.js';
import { GameEngine } from '../src/game/engine.js';
import { lineBlocked } from '../src/game/map.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { seatOrder } from '../src/strategy/arena.js';
import {
  parseArgs,
  resolveFromRoot,
  loadStrategyEntries,
  toParticipant,
} from './cli-utils.js';

const args = parseArgs();
const names = (args.strategies || 'chatgpt,claude,deepseek,doubao,gemini,glm')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const focus = args.focus || 'chatgpt';
const games = Math.max(1, Math.floor(Number(args.games) || 20));
const baseSeed = String(args.seed || '20260101');
const roundSeconds = Math.max(5, Number(args['round-seconds']) || 60);
const mapStyle = args.map || 'maze';
const trace = Boolean(args.trace);
const traceRows = [];

const participants = [];
for (const name of names) {
  const file = name.includes('.js') ? name : `strategies/${name}.js`;
  const [loaded] = loadStrategyEntries([resolveFromRoot(file)]);
  if (!loaded.ok) {
    console.error(`✗ 加载失败 ${file}: ${loaded.error}`);
    process.exit(1);
  }
  participants.push(toParticipant(loaded));
}
if (participants.length < 2) {
  console.error('至少需要 2 个策略');
  process.exit(2);
}

const deg = (r) => (r * 180) / Math.PI;
const bearing = (x, y) => Math.atan2(y, x) * 180 / Math.PI;
const angDiff = (a, b) => Math.abs(((b - a + 540) % 360) - 180);
const r2 = (v) => Math.round(v * 100) / 100;

function runOne(seed, order) {
  const engine = new GameEngine({
    seed,
    mapStyle,
    maxPlayers: order.length,
    autoStart: false,
    scoreToWin: 1,
    roundSeconds,
  });
  const byName = new Map();
  for (const p of order) {
    const loaded = createStrategy({
      source: p.source,
      filename: p.file || `${p.name}.js`,
      seed: `${seed}#${p.name}`,
    });
    if (!loaded.ok) return { ok: false, error: `${p.name}: ${loaded.error}` };
    const joined = engine.join({ name: p.name });
    if (!joined.ok) return { ok: false, error: joined.error };
    // 记录每 tick 的策略输出与开火历史
    const rec = { id: joined.player.id, name: p.name, ring: [], fires: [], hist: [], lastTick: -1 };
    rec.shots = 0;
    rec.blind = 0;
    rec.wild = 0;
    rec.coolFires = 0;
    const orig = loaded.controller.decide.bind(loaded.controller);
    loaded.controller.decide = (eng, player) => {
      const me = player.tank;
      const wasReady = me.cooldown <= 0;
      if (trace && p.name === focus && me.alive) {
        let chance = 0;
        let near = 1e9;
        let enemy = null;
        for (const q of engine.joinedPlayers()) {
          if (q.id === player.id || !q.tank.alive) continue;
          const d = Math.hypot(q.tank.x - me.x, q.tank.y - me.y);
          if (d < (enemy ? enemy.d : 1e9)) enemy = { d, q };
          if (lineBlocked(me.x, me.y, q.tank.x, q.tank.y, engine.walls, BULLET.radius)) continue;
          const err = Math.abs(((Math.atan2(q.tank.y - me.y, q.tank.x - me.x) - me.angle) * 180 / Math.PI + 540) % 360 - 180);
          const tol = Math.asin(Math.min(1, (TANK.radius + BULLET.radius) / Math.max(d, 1e-6))) * 180 / Math.PI;
          if (err <= tol * 1.2 && me.cooldown <= 0) chance = 1;
        }
        // 是否有直线来弹会在 0.5s 内打中我
        for (const b of engine.bullets) {
          if (b.ownerId === player.id && b.bounces === 0) continue;
          const rx = me.x - b.x, ry = me.y - b.y;
          const vx = b.vx, vy = b.vy;
          const vv = vx * vx + vy * vy;
          const tClose = -(rx * vx + ry * vy) / Math.max(vv, 1e-6);
          if (tClose < 0 || tClose > 0.5) continue;
          const px = rx + vx * tClose, py = ry + vy * tClose;
          if (px * px + py * py < (TANK.radius + BULLET.radius) ** 2) near = Math.min(near, tClose);
        }
        const last = traceRows[traceRows.length - 1];
        traceRows.push({
          d: last ? r2(Math.hypot(me.x - last.x, me.y - last.y)) : 0,
          t: r2(engine.simTime),
          x: Math.round(me.x), y: Math.round(me.y),
          a: Math.round(deg(me.angle)),
          cd: r2(me.cooldown),
          chance,
          near: near > 1e8 ? null : r2(near),
          ed: enemy ? r2(enemy.d) : null,
          ecd: enemy ? r2(enemy.q.tank.cooldown) : null,
        });
        if (traceRows.length > 120) traceRows.shift();
      }
      const out = orig(eng, player);
      let burstSeen = null;
      let burstAimed = null;
      {
        const h = rec.hist;
        const last = h[h.length - 1];
        h.push({ t: r2(engine.simTime), x: Math.round(me.x), y: Math.round(me.y), a: Math.round(deg(me.angle)), cd: r2(me.cooldown), act: out ? `${out.up ? '+' : out.down ? '-' : '0'}${out.left ? '<' : out.right ? '>' : '='}${out.fire ? 'F' : ''}` : '?' });
        if (h.length > 90) h.shift();
      }
      if (trace && p.name === focus && traceRows.length) {
        const row = traceRows[traceRows.length - 1];
        row.act = out ? `${out.up ? '+' : out.down ? '-' : '0'}${out.left ? '<' : out.right ? '>' : '='}${out.fire ? 'F' : ''}` : '?';
        if (out && out.fire) {
          let seen2 = 0, aimed2 = 0;
          for (const q of engine.joinedPlayers()) {
            if (q.id === player.id || !q.tank.alive) continue;
            const d2 = Math.hypot(q.tank.x - me.x, q.tank.y - me.y);
            if (lineBlocked(me.x, me.y, q.tank.x, q.tank.y, engine.walls, BULLET.radius)) continue;
            seen2 = 1;
            const err2 = Math.abs(((Math.atan2(q.tank.y - me.y, q.tank.x - me.x) - me.angle) * 180 / Math.PI + 540) % 360 - 180);
            const tol2 = Math.asin(Math.min(1, (TANK.radius + BULLET.radius) / Math.max(d2, 1e-6))) * 180 / Math.PI;
            if (err2 <= tol2 * 1.6) aimed2 = 1;
          }
          row.fireKind = !seen2 ? 'blind' : (aimed2 ? 'aimed' : 'misaim');
        }
      }
      if (out && out.fire) {
        rec.shots += 1;
        if (!wasReady) rec.coolFires += 1;
        // 开火时是否看得见任何敌车、炮口是否在对准容差内
        let seen = false;
        let aimed = false;
        for (const q of engine.joinedPlayers()) {
          if (q.id === player.id || !q.tank.alive) continue;
          const d = Math.hypot(q.tank.x - me.x, q.tank.y - me.y);
          if (lineBlocked(me.x, me.y, q.tank.x, q.tank.y, engine.walls, BULLET.radius)) continue;
          seen = true;
          const err = Math.abs(((Math.atan2(q.tank.y - me.y, q.tank.x - me.x) - me.angle) * 180 / Math.PI + 540) % 360 - 180);
          const tol = Math.asin(Math.min(1, (TANK.radius + BULLET.radius) / Math.max(d, 1e-6))) * 180 / Math.PI;
          if (err <= tol * 1.6) aimed = true;
        }
        if (!seen) rec.blind += 1;
        else if (!aimed) rec.wild += 1;
      }
      if (rec.ring[rec.ring.length - 1]?.tick === engine.simTime) {
        rec.ring[rec.ring.length - 1] = { tick: engine.simTime, out };
      } else {
        rec.ring.push({ tick: engine.simTime, out });
        if (rec.ring.length > 90) rec.ring.shift();
      }
      if (out && out.fire) rec.fires.push(engine.simTime);
      return out;
    };
    engine.setStrategy(joined.player, loaded.controller);
    byName.set(p.name, { rec, player: joined.player });
  }

  // 记录每颗子弹的发射时刻与炮口，用于判定「谁先开火」。
  const shots = [];
  const origFire = engine.fire.bind(engine);
  engine.fire = (player) => {
    const before = engine.bullets.length;
    const res = origFire(player);
    if (res.ok && engine.bullets.length > before) {
      const b = engine.bullets[engine.bullets.length - 1];
      shots.push({ id: b.id, owner: player.name, t: engine.simTime, x: b.x, y: b.y, angle: player.tank.angle });
      b.__shot = shots[shots.length - 1];
    }
    return res;
  };
  const deaths = [];
  const originalKill = engine.killTank.bind(engine);
  engine.killTank = (victim, bullet) => {
    const shooter = engine.playerById(bullet.ownerId);
    const vt = victim.tank;
    const recEntry = byName.get(victim.name);
    const lastOut = recEntry ? lastOutput(recEntry.rec, engine.simTime) : null;
    const prev = prevPoses.get(victim.id) || null;
    const dx = shooter ? shooter.tank.x - vt.x : 0;
    const dy = shooter ? shooter.tank.y - vt.y : 0;
    const d = shooter ? Math.hypot(dx, dy) : 0;
    const facing = angDiff(deg(vt.angle), bearing(dx, dy));
    const los = shooter
      ? !lineBlocked(vt.x, vt.y, shooter.tank.x, shooter.tank.y, engine.walls, BULLET.radius)
      : false;
    const tol = shooter ? deg(Math.asin(Math.min(1, (TANK.radius + BULLET.radius) / Math.max(d, 1e-6)))) : 0;
    const aimErr = shooter ? angDiff(deg(vt.angle), bearing(dx, dy)) : 0;
    const myBullets = engine.bullets.filter((b) => b.ownerId === victim.id).length;
    const deadly = engine.bullets.filter(
      (b) => b.ownerId === victim.id && b.bounces > 0,
    ).length;
    const meta = bullet.__shot || null;
    deaths.push({
      t: r2(engine.simTime),
      fireT: meta ? r2(meta.t) : null,
      killerTrace: shooter && byName.get(shooter.name) ? byName.get(shooter.name).rec.hist.slice(-40) : null,
      flightT: meta ? r2(engine.simTime - meta.t) : null,
      timeLeft: r2(engine.timeLeft),
      victim: victim.name,
      killer: shooter ? shooter.name : null,
      suicide: shooter ? shooter.id === victim.id : false,
      bounces: bullet.bounces,
      dist: r2(d),
      facing: Math.round(facing),
      bearing: Math.round(bearing(dx, dy)),
      angle: Math.round(deg(vt.angle)) % 360,
      los,
      tolDeg: r2(tol),
      aimErrDeg: Math.round(aimErr),
      couldShoot: los && victim.tank.cooldown <= 0 && aimErr <= Math.max(tol, 3),
      cooldown: r2(vt.cooldown),
      action: lastOut
        ? `d${lastOut.down ? '-' : lastOut.up ? '+' : '0'}${lastOut.left ? '<' : lastOut.right ? '>' : '='}${lastOut.fire ? 'F' : ''}`
        : null,
      moved: prev ? r2(Math.hypot(vt.x - prev.x, vt.y - prev.y)) : null,
      pinned: prev ? prev.throttle !== 'stop' && Math.hypot(vt.x - prev.x, vt.y - prev.y) < 0.4 : null,
      x: Math.round(vt.x),
      y: Math.round(vt.y),
      myBullets,
      ownRicochet: deadly > 0,
      trace: trace ? traceRows.slice(-90) : null,
      last1s: summarizeLastSecond(traceRows.slice(-61)),
      lastFireAgo: recEntry && recEntry.rec.fires.length
        ? r2(engine.simTime - recEntry.rec.fires[recEntry.rec.fires.length - 1])
        : null,
    });
    originalKill(victim, bullet);
  };

  // 每个 tick 前记录位置/油门，用于判断是否被顶住
  const prevPoses = new Map();

  const started = engine.start();
  if (!started.ok) return { ok: false, error: started.error };
  const maxTicks = Math.ceil((3 + roundSeconds + 2) / DT) + 10;
  let ticks = 0;
  while (ticks < maxTicks) {
    prevPoses.clear();
    for (const p of engine.joinedPlayers()) {
      if (!p.tank.alive) continue;
      prevPoses.set(p.id, { x: p.tank.x, y: p.tank.y, throttle: p.tank.throttle, cooldown: p.tank.cooldown });
    }
    engine.tick(DT, 1000 + ticks * 10);
    ticks += 1;
    if (engine.phase === PHASE.ROUND_OVER || engine.phase === PHASE.MATCH_OVER) break;
  }
  const players = engine.joinedPlayers().map((p) => ({
    name: p.name,
    seat: p.seat,
    kills: p.kills,
    deaths: p.deaths,
    suicides: p.suicides,
    errors: p.strategyStats.errors,
    timeouts: p.strategyStats.timeouts,
    avgMs: r2(p.strategyStats.calls ? p.strategyStats.totalMs / p.strategyStats.calls : 0),
    logs: p.strategy?.getLogs ? p.strategy.getLogs().slice(-6) : [],
    shots: byName.get(p.name)?.rec.shots ?? 0,
    blind: byName.get(p.name)?.rec.blind ?? 0,
    wild: byName.get(p.name)?.rec.wild ?? 0,
    coolFires: byName.get(p.name)?.rec.coolFires ?? 0,
  }));
  return {
    ok: true,
    seed,
    winner: engine.roundWinner,
    duration: r2(roundSeconds - engine.timeLeft),
    drawReason: engine.roundWinner ? null : engine.timeLeft <= 0 ? 'timeout' : 'mutual',
    players,
    deaths,
  };
}

function summarizeLastSecond(rows) {
  let stuck = 0, idle = 0, wild = 0, thrash = 0, prev = null, blind = 0, misaim = 0;
  for (const r of rows) {
    const dir = r.act ? r.act[0] : '0';
    if (dir === '0') idle += 1;
    else if (r.d !== null && r.d < 0.3) stuck += 1;
    if (r.fireKind === 'blind') blind += 1;
    if (r.fireKind === 'misaim') misaim += 1;

    if ((dir === '+' || dir === '-') && (prev === '+' || prev === '-') && dir !== prev) thrash += 1;
    if (dir === '+' || dir === '-') prev = dir;
  }
  return { stuck, idle, wild, thrash, blind, misaim, shots: rows.filter((r) => r.act && r.act.endsWith('F')).length, n: rows.length };
}

function lastOutput(rec, now) {
  for (let i = rec.ring.length - 1; i >= 0; i--) {
    if (Math.abs(rec.ring[i].tick - now) < 0.05) return rec.ring[i].out;
  }
  return null;
}

const all = [];
for (let i = 0; i < games; i++) {
  const order = seatOrder(participants, i);
  const seed = `${baseSeed}-g${i + 1}`;
  const res = runOne(seed, order);
  if (!res.ok) {
    console.error(`✗ 第 ${i + 1} 局失败：${res.error}`);
    process.exit(1);
  }
  all.push({ ...res, index: i + 1 });
}

// 汇总 focus 的败因
const focusDeaths = all.flatMap((g) => g.deaths.filter((d) => d.victim === focus).map((d) => ({ ...d, seed: g.seed })));
const focusGames = all.length;
const focusWins = all.filter((g) => g.winner === focus).length;
const focusSurvives = all.filter((g) => !g.deaths.some((d) => d.victim === focus)).length;

function tally(list, key) {
  const m = new Map();
  for (const d of list) {
    const k = typeof key === 'function' ? key(d) : d[key];
    m.set(k, (m.get(k) || 0) + 1);
  }
  return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
}

const summary = {
  config: { games, names, focus, seed: baseSeed, mapStyle, roundSeconds },
  focus: {
    wins: focusWins,
    winRate: r2(focusWins / focusGames),
    survivedRounds: focusSurvives,
    deaths: focusDeaths.length,
    deathsPerRound: r2(focusDeaths.length / focusGames),
    byKiller: tally(focusDeaths, 'killer'),
    byBounces: tally(focusDeaths, (d) => (d.suicide ? 'suicide' : d.bounces === 0 ? 'direct' : `bounce${d.bounces}`)),
    lastSec: {
      stuckAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.stuck || 0), 0) / Math.max(1, focusDeaths.length)),
      idleAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.idle || 0), 0) / Math.max(1, focusDeaths.length)),
      blindAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.blind || 0), 0) / Math.max(1, focusDeaths.length)),
      misaimAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.misaim || 0), 0) / Math.max(1, focusDeaths.length)),
      wildAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.wild || 0), 0) / Math.max(1, focusDeaths.length)),
      thrashAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.thrash || 0), 0) / Math.max(1, focusDeaths.length)),
      shotsAvg: r2(focusDeaths.reduce((s, d) => s + (d.last1s?.shots || 0), 0) / Math.max(1, focusDeaths.length)),
    },
    byFacing: tally(focusDeaths, (d) => (d.facing < 60 ? 'front' : d.facing < 120 ? 'side' : 'rear')),
    couldShoot: focusDeaths.filter((d) => d.couldShoot).length,
    cooldownAtDeath: focusDeaths.filter((d) => d.cooldown > 0.02).length,
    pinned: focusDeaths.filter((d) => d.pinned).length,
    stationary: focusDeaths.filter((d) => d.moved !== null && d.moved < 0.5).length,
    noFireYet: focusDeaths.filter((d) => d.lastFireAgo === null || d.lastFireAgo > 1.2).length,
    distBuckets: tally(focusDeaths, (d) => (d.dist < 70 ? '<70' : d.dist < 120 ? '70-120' : d.dist < 200 ? '120-200' : '>=200')),
    timeBuckets: tally(focusDeaths, (d) => (d.timeLeft > 45 ? '0-15s' : d.timeLeft > 30 ? '15-30s' : d.timeLeft > 15 ? '30-45s' : '45-60s')),
    avgDist: r2(focusDeaths.reduce((s, d) => s + d.dist, 0) / Math.max(1, focusDeaths.length)),
  },
  games: all.map((g) => ({
    index: g.index,
    seed: g.seed,
    winner: g.winner,
    duration: g.duration,
    drawReason: g.drawReason,
    players: g.players.map((p) => ({ name: p.name, kills: p.kills, deaths: p.deaths, suicides: p.suicides, errors: p.errors, timeouts: p.timeouts, avgMs: p.avgMs, shots: p.shots, blind: p.blind, wild: p.wild, coolFires: p.coolFires })),
    deaths: g.deaths,
  })),
};

const outFile = args.out ? resolveFromRoot(args.out) : resolveFromRoot(`tmp/deathlab-${mapStyle}-${focus}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));

console.log(`局数 ${games}  地图 ${mapStyle}  焦点 ${focus}`);
console.log(`胜率 ${(summary.focus.winRate * 100).toFixed(0)}%  (${focusWins}/${focusGames})  存活回合 ${focusSurvives}  死亡 ${focusDeaths.length}`);
console.log('败因-杀手', summary.focus.byKiller);
console.log('败因-弹道', summary.focus.byBounces);
console.log('败因-朝向', summary.focus.byFacing);
console.log('败因-距离', summary.focus.distBuckets, ' 平均', summary.focus.avgDist);
console.log('败因-时间', summary.focus.timeBuckets);
console.log(`死时有射机 ${summary.focus.couldShoot}  死时在冷却 ${summary.focus.cooldownAtDeath}  被顶住 ${summary.focus.pinned}  静止 ${summary.focus.stationary}  近期未开火 ${summary.focus.noFireYet}`);
if (args['show-trace']) {
  for (const g of summary.games) {
    for (const d of g.deaths) {
      if (d.victim !== focus || !d.trace) continue;
      console.log(`--- 第${g.index}局 t=${d.t} 死于 ${d.killer} 距离${d.dist} 朝向${d.facing}° 弹跳${d.bounces} ---`);
      console.log('t	x	y	a	cd	chance	near	ed	ecd');
      for (const r of d.trace) console.log([r.t, r.x, r.y, r.a, r.cd, r.chance, r.near ?? '-', r.ed ?? '-', r.ecd ?? '-'].join('	'));
      break;
    }
  }
}
console.log(`报告 ${outFile}`);
