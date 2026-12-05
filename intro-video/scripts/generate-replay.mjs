// 用项目真实的 GameEngine 与 strategies/*.js 录制对战回放（无头、不经过 HTTP）。
// 输出 src/data/open-replay.json 与 src/data/maze-replay.json，供 Remotion 场景逐帧播放。
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {GameEngine} from '../../src/game/engine.js';
import {DT, PHASE} from '../../src/game/constants.js';
import {createStrategy} from '../../src/strategy/sandbox.js';
import {buildSpectatorSnapshot} from '../../src/views.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outputDir = path.resolve(here, '../src/data');
const strategyDir = path.resolve(here, '../../strategies');

async function recordMatch({id, names, mapStyle, seed, maxSeconds}) {
  const events = [];
  let engine;
  engine = new GameEngine({
    seed,
    mapStyle,
    maxPlayers: names.length,
    autoStart: false,
    scoreToWin: 1,
    roundSeconds: 60,
    onEvent: (event) => events.push({...event, simTime: engine?.simTime ?? 0}),
  });

  for (const name of names) {
    const filename = path.join(strategyDir, `${name}.js`);
    const source = await readFile(filename, 'utf8');
    const loaded = createStrategy({source, filename, seed: `${seed}#${name}`});
    if (!loaded.ok) throw new Error(`${name}: ${loaded.error}`);
    const joined = engine.join({name});
    if (!joined.ok) throw new Error(joined.error);
    engine.setStrategy(joined.player, loaded.controller);
  }

  const started = engine.start();
  if (!started.ok) throw new Error(started.error);
  let guard = 0;
  while (engine.phase !== PHASE.PLAYING && guard++ < 240) engine.tick(DT);
  if (engine.phase !== PHASE.PLAYING) throw new Error(`${id}: 对局未开始`);

  const playStartedAt = engine.simTime;
  const frames = [];
  const shots = [];
  const previousCooldowns = new Map();
  const maxTicks = Math.round(maxSeconds * 60);
  let tick = 0;

  while (tick < maxTicks) {
    engine.tick(DT);
    tick += 1;

    for (const player of engine.joinedPlayers()) {
      const previous = previousCooldowns.get(player.id) ?? 0;
      if (player.tank.cooldown > previous + 0.1) {
        shots.push({time: tick / 60, name: player.name, x: player.tank.x, y: player.tank.y});
      }
      previousCooldowns.set(player.id, player.tank.cooldown);
    }

    if (tick % 2 === 0 || engine.phase !== PHASE.PLAYING) {
      frames.push({time: tick / 60, ...buildSpectatorSnapshot(engine)});
    }
    if (engine.phase !== PHASE.PLAYING) break;
  }

  const normalizedEvents = events
    .map((event) => ({type: event.type, text: event.text, time: Math.max(0, event.simTime - playStartedAt)}))
    .filter((event) => event.time <= maxSeconds + 0.1);

  return {
    id,
    seed,
    mapStyle,
    names,
    walls: engine.walls,
    duration: tick / 60,
    winner: engine.roundWinner,
    frames,
    shots,
    events: normalizedEvents.filter((event) => ['kill', 'round_end'].includes(event.type)),
  };
}

// 多个种子全部试跑，按「有击毁、时长接近目标、击毁分散在整个片段、尽早交火」综合打分选一局。
function scoreReplay(replay, target) {
  const kills = replay.events.filter((event) => event.type === 'kill');
  const lastKill = kills.length ? kills[kills.length - 1].time : 0;
  const firstShot = replay.shots[0]?.time ?? replay.duration;
  const length = Math.min(replay.duration, target) / target;
  const spread = kills.length ? Math.min(1, lastKill / (0.5 * replay.duration)) : 0;
  const engagement = 1 - Math.min(1, firstShot / (0.5 * replay.duration));
  return (kills.length ? 2 : 0) + Math.min(kills.length, 2) * 0.5 + length + 0.8 * spread + 0.6 * engagement + Math.min(replay.shots.length, 12) / 20;
}

export async function selectMatch(options, seeds, target) {
  const candidates = [];
  for (const seed of seeds) {
    const replay = await recordMatch({...options, seed});
    const kills = replay.events.filter((event) => event.type === 'kill').length;
    const score = scoreReplay(replay, target);
    candidates.push({replay, score});
    console.log(`${options.id} ${seed}: ${replay.duration.toFixed(2)}s, ${replay.shots.length} shots, ${kills} kills${kills ? ` (last ${replay.events.filter((event) => event.type === 'kill').at(-1).time.toFixed(1)}s)` : ''}, score ${score.toFixed(2)}`);
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].replay;
}

export const SEEDS = {
  open: Array.from({length: 10}, (_, i) => `vo-open-${String(i + 1).padStart(2, '0')}`),
  maze: Array.from({length: 10}, (_, i) => `vo-maze-${String(i + 1).padStart(2, '0')}`),
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const open = await selectMatch(
    {id: 'open', names: ['gemini', 'deepseek', 'doubao', 'glm'], mapStyle: 'open', maxSeconds: 20},
    SEEDS.open,
    17,
  );
  const maze = await selectMatch(
    {id: 'maze', names: ['gemini', 'doubao'], mapStyle: 'maze', maxSeconds: 18},
    SEEDS.maze,
    13,
  );

  await Promise.all([
    writeFile(path.join(outputDir, 'open-replay.json'), JSON.stringify(open)),
    writeFile(path.join(outputDir, 'maze-replay.json'), JSON.stringify(maze)),
  ]);
  console.log(`已生成真实引擎回放：open=${open.duration.toFixed(1)}s/${open.frames.length} 帧（seed ${open.seed}），maze=${maze.duration.toFixed(1)}s/${maze.frames.length} 帧（seed ${maze.seed}）`);
}
