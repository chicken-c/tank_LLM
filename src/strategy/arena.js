// 无头评测：把策略/Laika 放进同一套引擎，按固定种子和轮换座位跑回合。
import { DT, MAP_STYLE, PHASE } from '../game/constants.js';
import { GameEngine } from '../game/engine.js';
import { createStrategy } from './sandbox.js';

const FAKE_NOW = 1_700_000_000_000;

/** 第 gameIndex 局的座位顺序：参与者整体轮换。 */
export function seatOrder(participants, gameIndex) {
  const list = Array.isArray(participants) ? participants : [];
  const n = list.length;
  if (n === 0) return [];
  const offset = ((gameIndex % n) + n) % n;
  return list.map((_, i) => list[(i + offset) % n]);
}

/** 固定种子序列；--fixed-map 时所有局共用同一张图。 */
export function gameSeed(baseSeed, gameIndex, fixedMap = false) {
  return fixedMap ? String(baseSeed) : `${baseSeed}-g${gameIndex + 1}`;
}

function playerStats(player) {
  const stats = player.strategyStats;
  return {
    name: player.name,
    seat: player.seat,
    bot: player.bot,
    score: player.score,
    kills: player.kills,
    deaths: player.deaths,
    suicides: player.suicides,
    calls: stats.calls,
    errors: stats.errors,
    timeouts: stats.timeouts,
    totalMs: stats.totalMs,
    avgMs: stats.calls ? stats.totalMs / stats.calls : 0,
    maxMs: stats.maxMs,
    hash: player.strategyHash,
    logs: player.strategy?.getLogs ? player.strategy.getLogs() : [],
    error: player.error,
  };
}

function addStrategyPlayer(engine, participant, seed) {
  const loaded = createStrategy({
    source: participant.source,
    filename: participant.file || `${participant.name}.js`,
    seed: `${seed}#${participant.name}`,
  });
  if (!loaded.ok) {
    return { ok: false, error: `${participant.name}: ${loaded.error}` };
  }
  const joined = engine.join({ name: participant.name });
  if (!joined.ok) return { ok: false, error: `${participant.name}: ${joined.error}` };
  engine.setStrategy(joined.player, loaded.controller);
  return { ok: true, player: joined.player, hash: loaded.hash };
}

function addLaikaPlayer(engine, participant) {
  const joined = engine.join({
    name: participant.name || 'Laika',
    bot: true,
  });
  if (!joined.ok) return { ok: false, error: `Laika: ${joined.error}` };
  return { ok: true, player: joined.player, hash: null };
}

/**
 * 跑一局（一个回合）。
 * @param {{participants: object[], seed: string, roundSeconds?: number, mapStyle?: string}} options
 */
export function runGame({ participants, seed, roundSeconds = 60, mapStyle } = {}) {
  const list = Array.isArray(participants) ? participants : [];
  if (list.length < 2) return { ok: false, error: '至少需要 2 个参与者' };

  const engine = new GameEngine({
    seed,
    mapStyle,
    maxPlayers: list.length,
    autoStart: false,
    scoreToWin: 1,
    roundSeconds,
  });

  const hashes = {};
  for (const participant of list) {
    if (participant.kind === 'laika') {
      const added = addLaikaPlayer(engine, participant);
      if (!added.ok) return { ok: false, error: added.error };
    } else {
      const added = addStrategyPlayer(engine, participant, seed);
      if (!added.ok) return { ok: false, error: added.error };
      hashes[participant.name] = added.hash;
    }
  }

  const started = engine.start();
  if (!started.ok) return { ok: false, error: started.error };

  const maxTicks = Math.ceil((3 + roundSeconds + 2) / DT) + 10;
  let ticks = 0;
  let now = FAKE_NOW;
  while (ticks < maxTicks) {
    engine.tick(DT, now);
    now += DT * 1000;
    ticks += 1;
    if (engine.phase === PHASE.ROUND_OVER || engine.phase === PHASE.MATCH_OVER) break;
  }

  const finished = engine.phase === PHASE.ROUND_OVER || engine.phase === PHASE.MATCH_OVER;
  const winner = engine.roundWinner;
  let drawReason = null;
  if (finished && !winner) {
    drawReason = engine.timeLeft <= 0 ? 'timeout' : 'mutual';
  }
  if (!finished) drawReason = 'timeout';

  return {
    ok: true,
    seed,
    winner,
    drawReason,
    finished,
    duration: roundSeconds - engine.timeLeft,
    ticks,
    players: engine.joinedPlayers().map(playerStats),
    hashes,
  };
}

/**
 * 跑 N 局，轮换座位，汇总每个参与者的胜负和性能。
 * @param {{participants: object[], games?: number, baseSeed?: string, fixedMap?: boolean, roundSeconds?: number, mapStyle?: string}} options
 */
export function runSeries({
  participants,
  games = 10,
  baseSeed = 'tank-trouble',
  fixedMap = false,
  roundSeconds = 60,
  mapStyle = MAP_STYLE,
} = {}) {
  const list = Array.isArray(participants) ? participants : [];
  if (list.length < 2) return { ok: false, error: '至少需要 2 个参与者' };

  const totalGames = Math.max(1, Math.floor(Number(games) || 10));
  const results = [];
  const summary = new Map();
  for (const participant of list) {
    summary.set(participant.name, {
      name: participant.name,
      kind: participant.kind,
      hash: participant.hash || null,
      wins: 0,
      draws: 0,
      losses: 0,
      seats: [],
      calls: 0,
      errors: 0,
      timeouts: 0,
      totalMs: 0,
      maxMs: 0,
      kills: 0,
      deaths: 0,
      suicides: 0,
    });
  }

  for (let i = 0; i < totalGames; i++) {
    const order = seatOrder(list, i);
    const seed = gameSeed(baseSeed, i, fixedMap);
    const game = runGame({ participants: order, seed, roundSeconds, mapStyle });
    if (!game.ok) return { ok: false, error: `第 ${i + 1} 局：${game.error}` };
    results.push({
      index: i + 1,
      seed,
      winner: game.winner,
      drawReason: game.drawReason,
      duration: game.duration,
      players: game.players,
    });

    for (const player of game.players) {
      const item = summary.get(player.name);
      if (!item) continue;
      item.seats.push(player.seat);
      item.calls += player.calls;
      item.errors += player.errors;
      item.timeouts += player.timeouts;
      item.totalMs += player.totalMs;
      item.maxMs = Math.max(item.maxMs, player.maxMs);
      item.kills += player.kills;
      item.deaths += player.deaths;
      item.suicides += player.suicides;
      if (!game.winner) item.draws += 1;
      else if (game.winner === player.name) item.wins += 1;
      else item.losses += 1;
    }
  }

  const summaries = [...summary.values()].map((item) => ({
    ...item,
    seatCounts: item.seats.reduce((acc, seat) => {
      acc[seat] = (acc[seat] || 0) + 1;
      return acc;
    }, {}),
    avgMs: item.calls ? item.totalMs / item.calls : 0,
    winRate: item.wins / totalGames,
    suicideRate: item.deaths ? item.suicides / item.deaths : 0,
  }));

  return {
    ok: true,
    config: { games: totalGames, baseSeed, fixedMap, roundSeconds, mapStyle },
    games: results,
    summary: summaries,
  };
}
