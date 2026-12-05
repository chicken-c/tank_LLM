// 视图组装：给策略的完整观测，以及给浏览器的观战快照。
import {
  ARENA,
  BULLET,
  PHASE,
  STRATEGY,
  TANK,
  WALL_THICKNESS,
} from './game/constants.js';
import { normalizeDegrees } from './game/engine.js';

const RAD2DEG = 180 / Math.PI;

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toDeg360(rad) {
  const deg = rad * RAD2DEG;
  return ((deg % 360) + 360) % 360;
}

function bearingDeg(fromTank, toX, toY) {
  const targetDeg = Math.atan2(toY - fromTank.y, toX - fromTank.x) * RAD2DEG;
  return normalizeDegrees(targetDeg - fromTank.angle * RAD2DEG);
}

function speedOf(tank) {
  if (tank.throttle === 'forward') return TANK.speed;
  if (tank.throttle === 'backward') return -TANK.speed;
  return 0;
}

/**
 * 策略观测：完整地图、全部坦克与子弹。
 * 对象只含 JSON 数据，不含引擎引用；沙箱侧会再序列化一份。
 * @param {import('./game/engine.js').GameEngine} engine
 * @param {object} player
 */
export function buildStrategyView(engine, player) {
  const tank = player.tank;

  const tanks = engine.joinedPlayers().map((p) => {
    const t = p.tank;
    const isMe = p.id === player.id;
    return {
      id: p.id,
      name: p.name,
      me: isMe,
      alive: t.alive,
      x: round(t.x, 2),
      y: round(t.y, 2),
      angle: round(toDeg360(t.angle), 2),
      speed: round(speedOf(t), 1),
      throttle: t.throttle,
      turn: t.turn,
      canFire:
        engine.phase === PHASE.PLAYING && t.alive && t.cooldown <= 0,
      distance: isMe ? 0 : round(Math.hypot(t.x - tank.x, t.y - tank.y), 2),
      bearing_deg: isMe ? 0 : round(bearingDeg(tank, t.x, t.y), 2),
    };
  });

  const bullets = engine.bullets.map((b) => ({
    x: round(b.x, 2),
    y: round(b.y, 2),
    vx: round(b.vx, 2),
    vy: round(b.vy, 2),
    dir_deg: round(toDeg360(Math.atan2(b.vy, b.vx)), 2),
    owner: b.ownerId,
    bounces_left: Math.max(0, BULLET.maxBounces - b.bounces),
  }));

  const view = {
    me: player.id,
    time: round(engine.simTime, 2),
    round: engine.round,
    phase: engine.phase,
    arena: { width: engine.width, height: engine.height },
    constants: { ARENA, TANK, BULLET, WALL_THICKNESS },
    walls: engine.walls.map((wall) => wall.slice()),
    tanks,
    bullets,
    scores: engine.joinedPlayers().map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
    })),
    events: engine.events.slice(-STRATEGY.eventCount).map((e) => e.text),
  };

  if (engine.phase === PHASE.COUNTDOWN) {
    view.countdown = round(engine.countdown);
  }
  if (engine.phase === PHASE.PLAYING) {
    view.time_left = round(engine.timeLeft);
  }
  return view;
}

/**
 * 浏览器观战快照。
 * @param {import('./game/engine.js').GameEngine} engine
 * @param {{includeMap?: boolean}} [options]
 */
export function buildSpectatorSnapshot(engine, options = {}) {
  const snapshot = {
    phase: engine.phase,
    round: engine.round,
    maxPlayers: engine.maxPlayers,
    fireCooldown: TANK.fireCooldown,
    countdown:
      engine.phase === PHASE.COUNTDOWN ? round(engine.countdown) : null,
    timeLeft: engine.phase === PHASE.PLAYING ? round(engine.timeLeft) : null,
    paused: engine.paused,
    matchWinner: engine.matchWinner,
    roundWinner: engine.roundWinner,
    players: engine.joinedPlayers().map((p) => ({
      seat: p.seat,
      name: p.name,
      color: p.color,
      alive: p.tank.alive,
      x: round(p.tank.x),
      y: round(p.tank.y),
      angle: round(p.tank.angle, 3),
      cooldown: round(p.tank.cooldown, 2),
      // 键盘可视化用：当前油门与转向
      throttle: p.tank.throttle,
      turn: p.tank.turn,
      bot: p.bot,
      human: p.human,
      score: p.score,
      kills: p.kills,
      deaths: p.deaths,
      suicides: p.suicides,
      lastAction: p.lastAction,
      lastActionAt: p.lastActionAt,
      error: p.error,
      strategy: p.strategy
        ? {
            name: p.strategyName,
            hash: p.strategyHash,
            calls: p.strategyStats.calls,
            errors: p.strategyStats.errors,
            timeouts: p.strategyStats.timeouts,
            avgMs: p.strategyStats.calls
              ? round(p.strategyStats.totalMs / p.strategyStats.calls, 3)
              : 0,
            maxMs: round(p.strategyStats.maxMs, 3),
            disabled: p.strategyDisabled,
          }
        : null,
    })),
    bullets: engine.bullets.map((b) => ({
      x: round(b.x),
      y: round(b.y),
      angle: round(Math.atan2(b.vy, b.vx), 3),
      bouncesLeft: Math.max(0, BULLET.maxBounces - b.bounces),
    })),
    particles: engine.particles.map((p) => ({
      x: round(p.x),
      y: round(p.y),
      vx: round(p.vx, 2),
      vy: round(p.vy, 2),
      life: round(p.life, 2),
      maxLife: round(p.maxLife, 2),
      size: round(p.size),
      color: p.color,
    })),
    events: engine.events.slice(-12).map((e) => ({
      t: e.t,
      type: e.type,
      text: e.text,
    })),
  };

  if (options.includeMap) {
    snapshot.map = { walls: engine.walls };
  }
  // 整场结束才给赛后小结：按积分排名 + 按场统计
  if (engine.phase === PHASE.MATCH_OVER) {
    snapshot.summary = buildMatchSummary(engine);
  }
  return snapshot;
}

/**
 * 赛后小结：整场结束时按名次排列，统计口径是本场（beginMatch 起）。
 * 排序：积分 → 击杀 → 死亡少 → 席位，保证结果稳定可复现。
 * @param {import('./game/engine.js').GameEngine} engine
 */
export function buildMatchSummary(engine) {
  const players = engine
    .joinedPlayers()
    .map((p) => ({
      seat: p.seat,
      name: p.name,
      color: p.color,
      score: p.score,
      kills: p.kills,
      deaths: p.deaths,
      suicides: p.suicides,
      human: Boolean(p.human),
      bot: Boolean(p.bot),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.kills - a.kills ||
        a.deaths - b.deaths ||
        a.seat - b.seat,
    )
    .map((p, index) => ({ ...p, rank: index + 1 }));

  return {
    winner: engine.matchWinner,
    rounds: engine.round,
    durationSec: Math.max(0, Math.round(engine.simTime - engine.matchStartedAt)),
    players,
  };
}
