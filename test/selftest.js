// 无浏览器、无网络的引擎与策略自测。运行：npm run selftest
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  BULLET,
  DT,
  MAP_STYLE,
  OPEN_MAP,
  PHASE,
  SPAWNS,
  STRATEGY,
  TANK,
  WALL_HALF,
  buildOpenSpawns,
  buildSpawns,
  seatColor,
  spawnsFor,
} from '../src/game/constants.js';
import {
  borderWalls,
  buildNavGrid,
  findNavPath,
  generateOpenWalls,
  generateWalls,
  pointSegmentDistance,
  segmentDistance,
} from '../src/game/map.js';
import { GameEngine, normalizeDegrees } from '../src/game/engine.js';
import { createHumanSeats } from '../src/human-seats.js';
import { buildSpectatorSnapshot, buildStrategyView } from '../src/views.js';
import { createStrategy } from '../src/strategy/sandbox.js';
import { listStrategyFiles, loadStrategyFile } from '../src/strategy/loader.js';
import {
  createStandoffTracker,
  gameSeed,
  runGame,
  runSeries,
  seatOrder,
} from '../src/strategy/arena.js';
import { buildManifest, verifyManifest } from '../src/strategy/manifest.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function makeEngine(options = {}) {
  return new GameEngine({
    walls: borderWalls(),
    autoStart: true,
    scoreToWin: 5,
    roundSeconds: 60,
    ...options,
  });
}

function advance(engine, seconds, now = Date.now()) {
  const ticks = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < ticks; i++) engine.tick(DT, now);
}

function joinAll(engine, names) {
  return names.map((name) => {
    const result = engine.join({ name });
    assert.equal(result.ok, true, `join ${name} should succeed`);
    return result.player;
  });
}

function assertTanksClearOfWalls(engine, tolerance = 0.6) {
  for (const player of engine.joinedPlayers()) {
    const t = player.tank;
    assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y), 'tank position is finite');
    for (const wall of engine.walls) {
      const dist = pointSegmentDistance(t.x, t.y, wall[0], wall[1], wall[2], wall[3]);
      assert.ok(
        dist >= TANK.radius + WALL_HALF - tolerance,
        `tank ${player.name} penetrated wall: dist=${dist.toFixed(3)}`,
      );
    }
  }
}

function controllerFor(source, seed = 'selftest') {
  const created = createStrategy({ source, filename: 'test.js', seed });
  assert.equal(created.ok, true, created.error);
  return created.controller;
}

// ---------------------------------------------------------------- 地图

console.log('\n地图生成');

test('递归分割生成墙体且可复现', () => {
  const a = generateWalls({ seed: 'selftest' });
  const b = generateWalls({ seed: 'selftest' });
  assert.ok(a.length >= 10, `expected at least 10 walls, got ${a.length}`);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, generateWalls({ seed: 'another-seed' }));
});

test('包含四面边界墙且全部轴对齐', () => {
  const walls = generateWalls({ seed: 'selftest' });
  const key = (w) => w.join(',');
  const set = new Set(walls.map(key));
  for (const border of borderWalls()) assert.ok(set.has(key(border)), 'border wall present');
  for (const [x1, y1, x2, y2] of walls) {
    assert.ok(x1 === x2 || y1 === y2, 'wall must be axis aligned');
    assert.ok(x1 >= 0 && x2 <= 1280 && y1 >= 0 && y2 <= 800, 'wall inside arena');
  }
});

test('出生点周围 100px 无内部墙体', () => {
  const borderSet = new Set(borderWalls().map((w) => w.join(',')));
  for (const seed of ['selftest', 'tank-trouble', 'abc', '123', 'zzz']) {
    const walls = generateWalls({ seed });
    for (const wall of walls) {
      if (borderSet.has(wall.join(','))) continue;
      for (const spawn of SPAWNS) {
        const dist = pointSegmentDistance(spawn.x, spawn.y, wall[0], wall[1], wall[2], wall[3]);
        assert.ok(dist >= 99.5, `seed ${seed}: wall too close to spawn (${dist})`);
      }
    }
  }
});

test('前 3 席出生点保持不变，更多席位自动扩展', () => {
  assert.deepEqual(buildSpawns(3), SPAWNS);
  assert.deepEqual(buildSpawns(4), [
    ...SPAWNS,
    { x: 1190, y: 710, angleDeg: 225 },
  ]);

  const borderSet = new Set(borderWalls().map((w) => w.join(',')));
  const spawns = buildSpawns(5);
  assert.equal(spawns.length, 5);
  assert.equal(new Set(spawns.map((s) => `${s.x},${s.y}`)).size, 5, 'spawns must be distinct');
  const walls = generateWalls({ seed: 'selftest', spawns });
  for (const wall of walls) {
    if (borderSet.has(wall.join(','))) continue;
    for (const spawn of spawns) {
      const dist = pointSegmentDistance(spawn.x, spawn.y, wall[0], wall[1], wall[2], wall[3]);
      assert.ok(dist >= 99.5, `5 人地图墙体离出生点太近：${dist}`);
    }
  }
});

test('开阔地图可复现、四向镜像、掩体互不相连', () => {
  const a = generateOpenWalls({ seed: 'selftest' });
  assert.deepEqual(a, generateOpenWalls({ seed: 'selftest' }));
  assert.notDeepEqual(a, generateOpenWalls({ seed: 'another-seed' }));
  const borderSet = new Set(borderWalls().map((w) => w.join(',')));
  for (const border of borderWalls()) assert.ok(a.some((w) => w.join(',') === border.join(',')));
  const cover = a.filter((w) => !borderSet.has(w.join(',')));
  // 默认出生点下应放满上限组数；整图重试保证这点
  assert.equal(cover.length, OPEN_MAP.coverGroups * 4);
  const keys = new Set(cover.map((w) => w.join(',')));
  for (const [x1, y1, x2, y2] of cover) {
    assert.ok(x1 === x2 || y1 === y2, '掩体必须轴对齐');
    assert.ok(Math.min(x1, y1) >= OPEN_MAP.borderLane, '掩体离边界太近');
    assert.ok(x2 <= 1280 - OPEN_MAP.borderLane && y2 <= 800 - OPEN_MAP.borderLane, '掩体离边界太近');
    // 左右镜像存在
    const mx = [1280 - x2, y1, 1280 - x1, y2].join(',');
    assert.ok(keys.has(mx), `缺少镜像掩体 ${mx}`);
    // 上下镜像存在
    const my = [x1, 800 - y2, x2, 800 - y1].join(',');
    assert.ok(keys.has(my), `缺少上下镜像掩体 ${my}`);
  }
  for (let i = 0; i < cover.length; i++) {
    for (let j = i + 1; j < cover.length; j++) {
      const d = segmentDistance(cover[i], cover[j]);
      assert.ok(d >= OPEN_MAP.minSpacing, `掩体间距 ${d} 过小`);
    }
  }
});

test('开阔地图密度：各席位组合都明显多于此前的 3 组，且不超过上限', () => {
  for (const n of [2, 3, 4, 5, 8]) {
    for (const seed of ['selftest', 'tank-trouble', 'abc', 'x', 'y', 'z']) {
      const walls = generateOpenWalls({ seed, spawns: buildOpenSpawns(n) });
      const groups = (walls.length - 4) / 4;
      assert.ok(Number.isInteger(groups), '掩体段数必须是 4 的倍数（镜像成组）');
      assert.ok(groups <= OPEN_MAP.coverGroups, `${n} 人 ${seed}：${groups} 组超过上限`);
      assert.ok(groups >= 6, `${n} 人 ${seed}：只有 ${groups} 组，地图仍然太空`);
    }
  }
});

test('开阔地图：出生点无掩体且所有玩家互相可达', () => {
  for (const n of [2, 3, 4, 5, 8]) {
    const spawns = buildOpenSpawns(n);
    for (const seed of ['selftest', 'tank-trouble', 'abc']) {
      const walls = generateOpenWalls({ seed, spawns });
      const nav = buildNavGrid(walls);
      for (const sp of spawns) {
        for (const wall of walls.slice(4)) {
          assert.ok(pointSegmentDistance(sp.x, sp.y, ...wall) >= 99.5, '掩体离出生点太近');
        }
        for (const other of spawns) {
          if (other === sp) continue;
          assert.ok(findNavPath(nav, sp.x, sp.y, other.x, other.y), `${n} 人 ${seed}：出生点不可达`);
        }
      }
    }
  }
});

test('开阔地图出生点集中在中心椭圆上并朝向中心', () => {
  for (const n of [2, 3, 5, 8]) {
    const spawns = buildOpenSpawns(n);
    assert.equal(spawns.length, n);
    assert.equal(new Set(spawns.map((s) => `${s.x},${s.y}`)).size, n, '出生点必须互不相同');
    for (const s of spawns) {
      // 离中心不超过 400px，比旧版角落出生（约 630px）集中
      assert.ok(Math.hypot(s.x - 640, s.y - 400) <= 400, `出生点离中心太远：${s.x},${s.y}`);
      const facing = Math.atan2(400 - s.y, 640 - s.x) * (180 / Math.PI);
      assert.ok(Math.abs(normalizeDegrees(s.angleDeg - facing)) < 0.1, '出生朝向必须指向中心');
    }
    for (const a of spawns) {
      for (const b of spawns) {
        if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 150, '出生点过近');
      }
    }
  }
});

test('引擎默认迷宫（角落出生）；open 风格保持开阔图', () => {
  assert.equal(MAP_STYLE, 'maze');
  const def = new GameEngine({ seed: 'selftest', autoStart: false });
  assert.equal(def.mapStyle, 'maze');
  assert.deepEqual(def.spawns, SPAWNS, '默认出生点必须是角落 P0/P1/P2');
  assert.deepEqual(def.walls, generateWalls({ seed: 'selftest', spawns: SPAWNS }));

  const open = new GameEngine({ seed: 'selftest', autoStart: false, mapStyle: 'open' });
  assert.equal(open.mapStyle, 'open');
  assert.deepEqual(open.spawns, buildOpenSpawns(open.maxPlayers));
  assert.deepEqual(open.walls, generateOpenWalls({ seed: 'selftest', spawns: open.spawns }));
});

test('迷宫地图：各席位角落出生点无墙且互相可达（2–8 席）', () => {
  for (const n of [2, 3, 4, 5, 6, 8]) {
    const spawns = spawnsFor('maze', n);
    for (const seed of ['selftest', 'tank-trouble', 'abc']) {
      const walls = generateWalls({ seed, spawns });
      const nav = buildNavGrid(walls);
      for (const sp of spawns) {
        for (const wall of walls.slice(4)) {
          assert.ok(
            pointSegmentDistance(sp.x, sp.y, ...wall) >= 99.5,
            `${n} 人 ${seed}：出生点被墙压到`,
          );
        }
        for (const other of spawns) {
          if (other === sp) continue;
          assert.ok(
            findNavPath(nav, sp.x, sp.y, other.x, other.y),
            `${n} 人 ${seed}：出生点之间不可达`,
          );
        }
      }
    }
  }
});

test('席位配色在 8 席内互不重复', () => {
  const colors = new Set(Array.from({ length: 8 }, (_, seat) => seatColor(seat)));
  assert.equal(colors.size, 8);
  assert.equal(seatColor(0), '#e63946');
  assert.match(seatColor(12), /^#[0-9a-f]{6}$/);
});

// ---------------------------------------------------------------- 加入与回合

console.log('\n加入与回合状态机');

test('两名玩家加入后自动进入倒计时', () => {
  const engine = makeEngine();
  const [a, b] = joinAll(engine, ['alpha', 'beta']);
  assert.equal(a.seat, 0);
  assert.equal(b.seat, 1);
  assert.equal(engine.phase, PHASE.COUNTDOWN);
  assert.equal(engine.round, 1);
  assert.equal(engine.countdown, 3);
  assert.ok(a.tank.alive && b.tank.alive, 'tanks revived for the round');

  advance(engine, 3.05);
  assert.equal(engine.phase, PHASE.PLAYING);
  assert.ok(engine.timeLeft > 59 && engine.timeLeft <= 60);
});

test('重名与非法名称被拒绝', () => {
  const engine = makeEngine({ autoStart: false });
  joinAll(engine, ['a', 'b']);

  const dup = engine.join({ name: 'a' });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /名称已被占用/);

  assert.equal(engine.join({ name: '' }).ok, false);
  assert.equal(engine.join({ name: 'x'.repeat(21) }).ok, false);
  assert.equal(engine.join({ name: 'ok', color: 'red' }).ok, false);
});

test('席位容量可扩展，超过容量才拒绝', () => {
  const engine = makeEngine({ autoStart: false, maxPlayers: 5 });
  const players = joinAll(engine, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(players.map((p) => p.seat), [0, 1, 2, 3, 4]);
  assert.equal(new Set(players.map((p) => p.color)).size, 5);
  for (const player of players) {
    const spawn = engine.spawns[player.seat];
    assert.equal(player.tank.x, spawn.x);
    assert.equal(player.tank.y, spawn.y);
  }

  const full = engine.join({ name: 'f' });
  assert.equal(full.ok, false);
  assert.match(full.error, /席位已满/);
});

test('对局中途加入的玩家立即在出生点参战', () => {
  const engine = makeEngine();
  joinAll(engine, ['a', 'b']);
  advance(engine, 3.05);
  assert.equal(engine.phase, PHASE.PLAYING);

  const late = engine.join({ name: 'late' });
  assert.equal(late.ok, true);
  assert.equal(late.player.tank.alive, true);
  assert.equal(late.player.tank.x, engine.spawns[late.player.seat].x);
  assert.equal(engine.phase, PHASE.PLAYING);
  assert.equal(engine.activeCount(), 3);
});

test('手动 start / reset / pause 行为', () => {
  const engine = makeEngine({ autoStart: false });
  const [a] = joinAll(engine, ['solo']);
  assert.equal(engine.start().ok, false, '单人不能开始');

  joinAll(engine, ['rival']);
  assert.equal(engine.start().ok, true);
  assert.equal(engine.phase, PHASE.COUNTDOWN);
  advance(engine, 3.05);
  assert.equal(engine.phase, PHASE.PLAYING);

  const x = a.tank.x;
  const timeLeft = engine.timeLeft;
  assert.equal(engine.pause(true), true);
  advance(engine, 1);
  assert.equal(a.tank.x, x, 'paused tanks do not move');
  assert.equal(engine.timeLeft, timeLeft, 'paused timer frozen');
  assert.equal(engine.pause(false), false);
  advance(engine, 1);
  assert.ok(engine.timeLeft < timeLeft, 'timer resumes');

  engine.reset();
  assert.equal(engine.phase, PHASE.WAITING);
  assert.equal(engine.round, 0);
  assert.equal(a.score, 0);
  assert.equal(a.tank.alive, false);
});

// ---------------------------------------------------------------- 物理

console.log('\n坦克与子弹物理');

test('坦克前进/旋转，撞墙不穿透', () => {
  const engine = makeEngine();
  const [a] = joinAll(engine, ['driver', 'dummy']);
  advance(engine, 3.05);

  a.tank.angle = 0;
  engine.setDrive(a, { throttle: 'forward', turn: 'none' });
  advance(engine, 1);
  assert.ok(a.tank.x > engine.spawns[0].x + 80, 'tank moved forward');

  const angleBefore = a.tank.angle;
  engine.setDrive(a, { throttle: 'stop', turn: 'left' });
  advance(engine, 0.5);
  assert.ok(a.tank.angle < angleBefore, 'left turn decreases angle');

  a.tank.x = 200;
  a.tank.y = 200;
  a.tank.angle = -Math.PI / 2;
  engine.setDrive(a, { throttle: 'forward', turn: 'none' });
  for (let i = 0; i < 400; i++) {
    engine.tick(DT, Date.now());
    assertTanksClearOfWalls(engine);
  }
  assert.ok(a.tank.y >= TANK.radius + WALL_HALF - 0.6, 'tank stopped by top wall');
});

test('子弹按墙面轴向反射并消耗反弹次数', () => {
  const engine = makeEngine();
  engine.bullets = [
    { id: 1, x: 1270, y: 400, vx: 320, vy: 0, ownerId: 999, bounces: 0, removed: false },
  ];
  engine.stepBullets(0.1);
  const bullet = engine.bullets[0];
  assert.ok(bullet, 'bullet still alive');
  assert.equal(bullet.bounces, 1);
  assert.ok(bullet.vx < 0, 'vx flipped by vertical wall');
  assert.equal(bullet.vy, 0, 'vy unchanged by vertical wall');
  assert.ok(bullet.x <= 1272.1);

  engine.bullets = [
    { id: 2, x: 400, y: 10, vx: 0, vy: -320, ownerId: 999, bounces: 0, removed: false },
  ];
  engine.stepBullets(0.1);
  const b2 = engine.bullets[0];
  assert.equal(b2.bounces, 1);
  assert.ok(b2.vy > 0, 'vy flipped by horizontal wall');
  assert.equal(b2.vx, 0);
});

test('子弹最多反弹 5 次后消失', () => {
  const engine = makeEngine();
  const bullet = {
    id: 3,
    x: 640,
    y: 400,
    vx: 320,
    vy: 0,
    ownerId: 999,
    bounces: 0,
    removed: false,
  };
  engine.bullets = [bullet];
  for (let i = 0; i < 2400 && engine.bullets.length > 0; i++) {
    engine.stepBullets(DT);
  }
  assert.equal(engine.bullets.length, 0, 'bullet expired after max bounces');
  assert.equal(bullet.bounces, BULLET.maxBounces + 1);
});

test('发射者直线免疫自己的子弹，反弹后可自伤', () => {
  const engine = makeEngine();
  const player = engine.join({ name: 'self' }).player;
  player.tank.x = 200;
  player.tank.y = 300;
  player.tank.alive = true;

  engine.bullets = [
    { id: 10, x: 160, y: 300, vx: 320, vy: 0, ownerId: player.id, bounces: 0, removed: false },
  ];
  engine.stepBullets(0.3);
  assert.equal(player.tank.alive, true, 'own bullet at 0 bounces is harmless');

  engine.bullets = [
    { id: 11, x: 160, y: 300, vx: 320, vy: 0, ownerId: player.id, bounces: 1, removed: false },
  ];
  engine.stepBullets(0.2);
  assert.equal(player.tank.alive, false, 'bounced bullet can hit owner');
  assert.match(engine.events.at(-1).text, /自己的弹片/);
});

test('开火使用转向、移动后的位姿', () => {
  const engine = makeEngine({ autoStart: false });
  const [a, b] = joinAll(engine, ['shooter', 'target']);
  a.tank.x = 300;
  a.tank.y = 400;
  a.tank.angle = 0;
  a.tank.alive = true;
  b.tank.alive = true;
  engine.phase = PHASE.PLAYING;
  engine.setStrategy(a, {
    name: 'turn-fire',
    hash: null,
    decide: () => ({ right: true, fire: true }),
    startRound: () => {},
  });

  engine.tick(DT, Date.now());
  assert.equal(engine.bullets.length, 1, 'bullet spawned');
  const bullet = engine.bullets[0];
  const expected = (TANK.turnSpeed * Math.PI) / 180 * DT;
  const actual = Math.atan2(bullet.vy, bullet.vx);
  assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `bullet angle ${actual} should equal post-turn ${expected}`,
  );
});

// ---------------------------------------------------------------- 策略映射

console.log('\n策略与虚拟按键');

test('虚拟按键映射：上下抵消、左右抵消', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'keys' }).player;
  player.tank.alive = true;
  engine.phase = PHASE.PLAYING;
  engine.setStrategy(player, {
    name: 'keys',
    hash: null,
    startRound: () => {},
    decide: () => ({ up: true, down: true, left: true, right: true, fire: false }),
  });
  const pending = [];
  engine.applyStrategy(player, pending);
  assert.equal(player.tank.throttle, 'stop');
  assert.equal(player.tank.turn, 'none');
  assert.equal(pending.length, 0);

  engine.setStrategy(player, {
    name: 'keys2',
    hash: null,
    startRound: () => {},
    decide: () => ({ up: true, left: true, fire: true }),
  });
  engine.applyStrategy(player, pending);
  assert.equal(player.tank.throttle, 'forward');
  assert.equal(player.tank.turn, 'left');
  assert.equal(pending.length, 1);
  assert.match(player.lastAction, /code: forward \+ left \+ fire/);
});

test('策略只能拿到 JSON 副本，不能改引擎', () => {
  const engine = makeEngine({ autoStart: false });
  const a = engine.join({ name: 'mutator' }).player;
  const b = engine.join({ name: 'other' }).player;
  a.tank.x = 300;
  a.tank.y = 400;
  a.tank.alive = true;
  b.tank.alive = true;
  const controller = controllerFor(`
    function decide(obs) {
      const me = obs.tanks.find((t) => t.me);
      me.x = -999;
      obs.walls.length = 0;
      return { fire: false };
    }
  `);
  controller.startRound(engine, a);
  controller.decide(engine, a);
  assert.equal(a.tank.x, 300);
  assert.equal(engine.walls.length, 4);
});

test('沙箱内没有 Date / require / process / fetch', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'sandbox' }).player;
  const controller = controllerFor(`
    function decide() {
      return {
        up: typeof Date === 'undefined' &&
            typeof require === 'undefined' &&
            typeof process === 'undefined' &&
            typeof fetch === 'undefined'
      };
    }
  `);
  const out = controller.decide(engine, player);
  assert.equal(out.up, true);
});

test('相同 seed 的策略随机序列可复现', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'random' }).player;
  const source = `
    function decide() {
      return { up: Math.random() < 0.5, left: Math.random() < 0.5 };
    }
  `;
  const a = createStrategy({ source, filename: 'a.js', seed: 'same-seed' });
  const b = createStrategy({ source, filename: 'b.js', seed: 'same-seed' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(a.controller.decide(engine, player), b.controller.decide(engine, player));
  }
});

// ---------------------------------------------------------------- 沙箱错误处理

console.log('\n沙箱错误处理');

test('缺少 decide、语法错误、超大源码被拒绝', () => {
  assert.match(createStrategy({ source: 'function init() {}' }).error, /decide/);
  assert.match(createStrategy({ source: 'function decide(' }).error, /编译失败/);
  const huge = 'function decide() {}\n' + 'x'.repeat(STRATEGY.maxBytes + 1);
  assert.match(createStrategy({ source: huge }).error, /过大/);
});

test('行首 export 前缀可被容忍', () => {
  const created = createStrategy({
    source: 'export function decide() { return { up: true }; }',
    filename: 'export.js',
  });
  assert.equal(created.ok, true, created.error);
});

test('死循环触发 5ms 超时，连续错误后本回合停用', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'looper' }).player;
  player.tank.alive = true;
  const controller = controllerFor('function decide() { while (true) {} }');
  engine.setStrategy(player, controller);
  engine.phase = PHASE.PLAYING;

  for (let i = 0; i < STRATEGY.maxConsecutiveErrors + 1; i++) {
    engine.applyStrategy(player, []);
  }
  assert.ok(player.strategyStats.timeouts >= 1, 'timeout counted');
  assert.equal(player.strategyDisabled, true, 'disabled after threshold');
  assert.match(player.error, /超时/);

  engine.startStrategyRound(player);
  assert.equal(player.strategyDisabled, false, 'reset for next round');
});

test('每回合 state 重置，init 被调用', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'stateful' }).player;
  const controller = controllerFor(`
    function init(info) { info.state.calls = 0; }
    function decide(obs, state) {
      state.calls += 1;
      return { up: state.calls === 1 };
    }
  `);
  controller.startRound(engine, player);
  assert.equal(controller.decide(engine, player).up, true);
  assert.equal(controller.decide(engine, player).up, false);
  controller.startRound(engine, player);
  assert.equal(controller.decide(engine, player).up, true);
});

test('log 被保留并可读取', () => {
  const engine = makeEngine({ autoStart: false });
  const player = engine.join({ name: 'logger' }).player;
  const controller = controllerFor(`
    function decide() {
      log('hello', 42);
      return { fire: false };
    }
  `);
  controller.startRound(engine, player);
  controller.decide(engine, player);
  assert.deepEqual(controller.getLogs(), ['hello 42']);
});

// ---------------------------------------------------------------- 策略视图

console.log('\n策略与观战视图');

test('策略视图包含完整地图、方位和常量', () => {
  const engine = makeEngine({ autoStart: false });
  const [a, b] = joinAll(engine, ['me', 'enemy']);
  a.tank.x = 300;
  a.tank.y = 400;
  a.tank.angle = 0;
  b.tank.x = 300;
  b.tank.y = 500;

  const view = buildStrategyView(engine, a);
  assert.equal(view.me, a.id);
  assert.equal(view.walls.length, 4);
  assert.equal(view.tanks.length, 2);
  const enemy = view.tanks.find((tank) => !tank.me);
  assert.equal(enemy.distance, 100);
  assert.equal(enemy.bearing_deg, 90);
  assert.equal(view.constants.TANK.speed, TANK.speed);
  assert.equal('token' in view, false);

  view.tanks.find((tank) => tank.me).x = -1;
  assert.equal(a.tank.x, 300);
});

test('观战快照包含策略元数据且首帧可带地图', () => {
  const engine = makeEngine({ autoStart: false });
  const [a] = joinAll(engine, ['secret-holder', 'other']);
  const controller = controllerFor('function decide() { return { fire: false }; }');
  engine.setStrategy(a, controller);

  const snap = buildSpectatorSnapshot(engine);
  assert.equal(snap.map, undefined);
  assert.equal(snap.players[0].strategy.hash, controller.hash);
  assert.equal(snap.players[0].strategy.name, 'test');
  assert.equal(snap.players[0].strategy.calls, 0);
  // 键盘可视化字段：油门与转向
  a.tank.throttle = 'forward';
  a.tank.turn = 'left';
  const driving = buildSpectatorSnapshot(engine);
  assert.equal(driving.players[0].throttle, 'forward');
  assert.equal(driving.players[0].turn, 'left');
  assert.equal(driving.players[1].throttle, 'stop');
  assert.equal(driving.players[1].turn, 'none');
  assert.equal(driving.fireCooldown, TANK.fireCooldown);

  const withMap = buildSpectatorSnapshot(engine, { includeMap: true });
  assert.equal(withMap.map.walls.length, 4);
  assert.equal(withMap.players.length, 2);
});

// ---------------------------------------------------------------- 计分与统计

console.log('\n击杀、计分与统计');

test('击杀得分、复活下一回合、先到分数结束比赛', () => {
  const engine = makeEngine({ scoreToWin: 2 });
  const [a, b] = joinAll(engine, ['shooter', 'target']);
  advance(engine, 3.05);
  assert.equal(engine.phase, PHASE.PLAYING);

  a.tank.x = 200;
  a.tank.y = 400;
  a.tank.angle = 0;
  b.tank.x = 500;
  b.tank.y = 400;
  b.tank.angle = Math.PI;

  assert.equal(engine.fire(a).ok, true);
  assert.equal(engine.fire(a).ok, false);
  assert.equal(engine.fire(a).reason, 'cooldown');

  advance(engine, 1);
  assert.equal(b.tank.alive, false, 'target killed');
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(a.score, 1);
  assert.equal(a.kills, 1);
  assert.equal(b.deaths, 1);
  assert.equal(engine.roundWinner, a.name);
  assert.ok(engine.events.some((e) => e.type === 'kill'));
  assert.ok(engine.events.some((e) => e.type === 'round_end'));
  assert.equal(engine.bullets.length, 0, 'bullets cleared between rounds');

  advance(engine, 2.1);
  assert.equal(engine.phase, PHASE.COUNTDOWN);
  assert.equal(engine.round, 2);
  assert.ok(a.tank.alive && b.tank.alive, 'tanks revived');

  advance(engine, 3.05);
  a.tank.x = 200;
  a.tank.y = 400;
  a.tank.angle = 0;
  b.tank.x = 300;
  b.tank.y = 400;
  b.tank.alive = true;
  a.tank.cooldown = 0;
  assert.equal(engine.fire(a).ok, true);
  advance(engine, 0.6);
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(a.score, 2);
  assert.equal(engine.matchWinner, a.name);

  advance(engine, 2.1);
  assert.equal(engine.phase, PHASE.MATCH_OVER);
});

test('自杀计数正确', () => {
  const engine = makeEngine();
  const [a, b] = joinAll(engine, ['self', 'other']);
  advance(engine, 3.05);
  engine.killTank(a, { ownerId: a.id });
  assert.equal(a.deaths, 1);
  assert.equal(a.suicides, 1);
  assert.equal(a.kills, 0);
  assert.equal(b.deaths, 0);
});

test('三人局：死一人继续，最后存活者得分', () => {
  const engine = makeEngine();
  const [a, b, c] = joinAll(engine, ['A', 'B', 'C']);
  advance(engine, 3.05);

  a.tank.x = 100;
  a.tank.y = 400;
  a.tank.angle = 0;
  c.tank.x = 300;
  c.tank.y = 400;
  b.tank.x = 900;
  b.tank.y = 400;

  assert.equal(engine.fire(a).ok, true);
  advance(engine, 1);
  assert.equal(c.tank.alive, false);
  assert.equal(engine.phase, PHASE.PLAYING, 'round continues with two alive');
  assert.equal(a.score, 0);

  engine.killTank(b, { ownerId: a.id });
  engine.checkRoundEnd();
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(a.score, 1);
  assert.equal(a.kills, 2);
});

test('超时且多人存活判平局，无人得分', () => {
  const engine = makeEngine({ roundSeconds: 0.2 });
  const [a, b] = joinAll(engine, ['x', 'y']);
  advance(engine, 3.05);
  advance(engine, 0.3);
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(a.score, 0);
  assert.equal(b.score, 0);
  assert.equal(engine.roundWinner, null);
  assert.ok(engine.events.some((e) => /超时/.test(e.text)));
});

test('同归于尽无人得分', () => {
  const engine = makeEngine();
  const [a, b] = joinAll(engine, ['x', 'y']);
  advance(engine, 3.05);
  engine.killTank(a, { ownerId: b.id });
  engine.killTank(b, { ownerId: a.id });
  engine.checkRoundEnd();
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(a.score, 0);
  assert.equal(b.score, 0);
  assert.equal(engine.roundWinner, null);
});

// ---------------------------------------------------------------- 评测模块

console.log('\n无头评测');

test('座位轮换与种子序列可复现', () => {
  const participants = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  assert.deepEqual(seatOrder(participants, 0).map((p) => p.name), ['a', 'b', 'c']);
  assert.deepEqual(seatOrder(participants, 1).map((p) => p.name), ['b', 'c', 'a']);
  assert.deepEqual(seatOrder(participants, 2).map((p) => p.name), ['c', 'a', 'b']);
  assert.equal(gameSeed('s', 0), 's-g1');
  assert.equal(gameSeed('s', 2), 's-g3');
  assert.equal(gameSeed('s', 2, true), 's');
});

test('runGame 可复现：同 seed 同结果', () => {
  const source = `
    function decide(obs) {
      const enemy = obs.tanks.find((t) => !t.me && t.alive);
      if (!enemy) return {};
      return {
        right: enemy.bearing_deg > 5,
        left: enemy.bearing_deg < -5,
        up: enemy.distance > 150,
        fire: Math.abs(enemy.bearing_deg) < 8 && enemy.distance < 400,
      };
    }
  `;
  const participants = [
    { kind: 'strategy', name: 'tester', file: 'tester.js', source },
    { kind: 'laika', name: 'Laika' },
  ];
  const a = runGame({ participants, seed: 'arena-det', roundSeconds: 8 });
  const b = runGame({ participants, seed: 'arena-det', roundSeconds: 8 });
  assert.equal(a.ok, true, a.error);
  assert.equal(b.ok, true, b.error);
  assert.equal(a.winner, b.winner);
  assert.equal(a.ticks, b.ticks);
  assert.equal(a.duration, b.duration);
  assert.deepEqual(
    a.players.map((p) => ({ name: p.name, kills: p.kills, deaths: p.deaths })),
    b.players.map((p) => ({ name: p.name, kills: p.kills, deaths: p.deaths })),
  );
  assert.ok(a.players.find((p) => p.name === 'tester').calls > 0);
});

test('runSeries 轮换座位并汇总胜负', () => {
  const source = 'function decide() { return {}; }';
  const participants = [
    { kind: 'strategy', name: 'tester', file: 'tester.js', source, hash: 'abc' },
    { kind: 'laika', name: 'Laika' },
  ];
  const result = runSeries({
    participants,
    games: 4,
    baseSeed: 'seat-test',
    roundSeconds: 5,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.games.length, 4);
  const tester = result.summary.find((item) => item.name === 'tester');
  assert.deepEqual(tester.seatCounts, { 0: 2, 1: 2 });
  assert.equal(tester.wins + tester.losses + tester.draws, 4);
  assert.ok(tester.standoff, 'summary carries standoff stats');
  for (const key of ['closeSec', 'aimedSec', 'heldSec', 'longestQuietSec']) {
    assert.equal(typeof tester.standoff[key], 'number', `standoff.${key}`);
  }
  assert.ok(result.games.every((g) => g.players.every((p) => p.standoff)), 'per-game standoff');
});

test('近距离对峙统计：对准不开火计入 held，开火则不计', () => {
  const setup = (decide) => {
    const engine = makeEngine({ autoStart: false });
    const [a, b] = joinAll(engine, ['shooter', 'target']);
    Object.assign(a.tank, { x: 400, y: 400, angle: 0, alive: true, cooldown: 0 });
    Object.assign(b.tank, { x: 500, y: 400, angle: Math.PI / 2, alive: true, cooldown: 0 });
    engine.phase = PHASE.PLAYING;
    engine.setStrategy(a, { name: 'a', hash: null, decide, startRound: () => {} });
    const tracker = createStandoffTracker(engine);
    for (let i = 0; i < 60; i++) {
      tracker.before();
      engine.tick(DT, Date.now());
      tracker.after();
    }
    return tracker.report(a.id);
  };

  const idle = setup(() => ({}));
  assert.ok(Math.abs(idle.closeSec - 1) < 0.05, `closeSec ${idle.closeSec}`);
  assert.ok(Math.abs(idle.heldSec - 1) < 0.05, `heldSec ${idle.heldSec}`);
  assert.ok(Math.abs(idle.longestQuietSec - 1) < 0.05, `quiet ${idle.longestQuietSec}`);

  const shooter = setup(() => ({ fire: true }));
  assert.ok(shooter.aimedSec > 0, 'aimed tick recorded');
  assert.equal(shooter.heldSec, 0, 'firing is not held');
});

// ---------------------------------------------------------------- 文件与冻结

console.log('\n策略文件与冻结');

test('加载策略文件、扫描目录、拒绝超大文件', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tank-loader-'));
  try {
    const dir = path.join(root, 'strategies');
    fs.mkdirSync(dir);
    const valid = path.join(dir, 'good.js');
    fs.writeFileSync(valid, 'function decide() { return { up: true }; }');
    const loaded = loadStrategyFile({ file: valid });
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.name, 'good');
    assert.match(loaded.hash, /^[0-9a-f]{64}$/);

    const files = listStrategyFiles([], root);
    assert.deepEqual(files, [valid]);

    const huge = path.join(dir, 'huge.js');
    fs.writeFileSync(huge, 'x'.repeat(STRATEGY.maxBytes + 1));
    const rejected = loadStrategyFile({ file: huge });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /过大/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('正式验证拒绝基准自对战', () => {
  const run = spawnSync(process.execPath, ['scripts/validate.js', '--strategy', 'strategies/gemini.js'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /自对战/);
});

test('冻结清单能发现修改与新增', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tank-manifest-'));
  try {
    const dir = path.join(root, 'strategies');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a.js'), 'function decide() { return {}; }');
    fs.writeFileSync(path.join(dir, 'b.js'), 'function decide() { return {}; }');
    const manifest = buildManifest(root);
    assert.deepEqual(Object.keys(manifest.strategies).sort(), ['a', 'b']);
    assert.equal(verifyManifest(root, manifest).length, 0);

    fs.writeFileSync(path.join(dir, 'a.js'), 'function decide() { return { up: true }; }');
    assert.ok(verifyManifest(root, manifest).some((p) => p.includes('a: 已修改')));

    fs.writeFileSync(path.join(dir, 'c.js'), 'function decide() { return {}; }');
    assert.ok(verifyManifest(root, manifest).some((p) => p.includes('c: 新增')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 压力/机器人

console.log('\n随机输入与机器人');

test('随机驾驶 6 秒无 NaN、不穿墙', () => {
  const engine = new GameEngine({
    seed: 'fuzz-map',
    autoStart: true,
    scoreToWin: 999,
    roundSeconds: 1000,
  });
  const players = joinAll(engine, ['f0', 'f1', 'f2']);
  advance(engine, 3.05);

  let s = 123456789;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const throttles = ['forward', 'backward', 'stop'];
  const turns = ['left', 'right', 'none'];

  for (let i = 0; i < 360; i++) {
    const player = players[i % players.length];
    engine.setDrive(player, {
      throttle: throttles[Math.floor(rand() * throttles.length)],
      turn: turns[Math.floor(rand() * turns.length)],
    });
    if (rand() < 0.08) engine.fire(player);
    engine.tick(DT, Date.now());
    assertTanksClearOfWalls(engine);
    for (const bullet of engine.bullets) {
      assert.ok(Number.isFinite(bullet.x) && Number.isFinite(bullet.y));
      assert.ok(
        bullet.x >= -2 && bullet.x <= 1282 && bullet.y >= -2 && bullet.y <= 802,
        'bullet stays inside arena',
      );
    }
  }
});

test('两名 Laika 自动对战，回合推进且状态合法', () => {
  const engine = new GameEngine({
    seed: 'bot-arena',
    mapStyle: 'maze',
    autoStart: true,
    scoreToWin: 2,
    roundSeconds: 20,
  });
  const result = engine.addBots(2);
  assert.equal(result.added, 2);
  assert.equal(engine.phase, PHASE.COUNTDOWN);

  for (let i = 0; i < 7200; i++) {
    engine.tick(DT, Date.now());
    assert.ok(
      Object.values(PHASE).includes(engine.phase),
      `invalid phase ${engine.phase}`,
    );
    assertTanksClearOfWalls(engine);
  }
  assert.ok(engine.round >= 2, `bots should progress rounds, round=${engine.round}`);
  assert.ok(
    engine.joinedPlayers().some((p) => p.score > 0),
    'bots should score at least one round',
  );
  assert.ok(
    Object.values(PHASE).includes(engine.phase),
    `invalid final phase ${engine.phase}`,
  );
});

test('开阔地图两名 Laika 开局即交火，回合推进且状态合法', () => {
  // 出生点集中后同款机器人常同归于尽（平局），这里只要求确实发生击杀
  const engine = new GameEngine({
    seed: 'bot-arena',
    autoStart: true,
    scoreToWin: 2,
    roundSeconds: 20,
  });
  engine.addBots(2);
  for (let i = 0; i < 3600; i++) {
    engine.tick(DT, Date.now());
    assert.ok(Object.values(PHASE).includes(engine.phase), `invalid phase ${engine.phase}`);
    assertTanksClearOfWalls(engine);
  }
  assert.ok(engine.round >= 2, `bots should progress rounds, round=${engine.round}`);
  assert.ok(engine.events.some((e) => e.type === 'kill'), 'bots should engage and kill');
});

test('normalizeDegrees 归一化', () => {
  assert.equal(normalizeDegrees(-180), 180);
  assert.equal(normalizeDegrees(540), 180);
  assert.equal(normalizeDegrees(0), 0);
});

// ---------------------------------------------------------------- 人类输入

// 带递增时钟的推进：人类输入的失联判断依赖 now
function advanceClock(engine, seconds, clock) {
  const ticks = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < ticks; i++) {
    clock.t += DT * 1000;
    engine.tick(DT, clock.t);
  }
}

function humanVersusBot() {
  const engine = makeEngine();
  engine.addBots(1);
  const joined = engine.join({ name: '指挥官', human: true });
  assert.equal(joined.ok, true);
  const clock = { t: 1_000_000 };
  advanceClock(engine, 3.2, clock);
  assert.equal(engine.phase, PHASE.PLAYING);
  return { engine, human: joined.player, clock };
}

test('人类按键映射：前进/转向、上下抵消、开火受冷却限制', () => {
  const { engine, human, clock } = humanVersusBot();
  assert.equal(human.human, true);
  assert.equal(human.bot, false);
  const x0 = human.tank.x;
  const y0 = human.tank.y;

  engine.setInput(human, { up: true, left: true, fire: true }, clock.t);
  engine.tick(DT, clock.t);
  assert.equal(human.tank.throttle, 'forward');
  assert.equal(human.tank.turn, 'left');
  assert.equal(engine.bullets.length, 1, 'fire 请求应产生子弹');
  assert.match(human.lastAction, /^human: forward \+ left \+ fire$/);
  engine.bullets = []; // 子弹反弹后可能打到自己，先清掉只测移动
  advanceClock(engine, 0.5, clock);
  const moved = Math.hypot(human.tank.x - x0, human.tank.y - y0);
  assert.ok(moved < 110 * 0.5 + 1);
  assert.ok(moved > 10, `坦克应在移动：moved=${moved.toFixed(2)}`);

  engine.setInput(human, { up: true, down: true }, clock.t);
  engine.tick(DT, clock.t);
  assert.equal(human.tank.throttle, 'stop');

  engine.setInput(human, { fire: true }, clock.t);
  engine.tick(DT, clock.t);
  assert.equal(engine.bullets.length, 1);
  engine.bullets = [];
  advanceClock(engine, 0.3, clock);
  assert.equal(engine.bullets.length, 0, '冷却期内按住开火不应再出子弹');
  advanceClock(engine, 0.3, clock);
  assert.equal(engine.bullets.length, 1, '冷却结束后按住开火应自动连发');
  engine.bullets = [];
  engine.setInput(human, {}, clock.t);
});

test('人类输入失联保护：超过 1s 未刷新即停车，刷新后恢复', () => {
  const { engine, human, clock } = humanVersusBot();
  engine.setInput(human, { up: true }, clock.t);
  engine.tick(DT, clock.t);
  assert.equal(human.tank.throttle, 'forward');

  advanceClock(engine, 1.1, clock);
  assert.equal(human.tank.throttle, 'stop');
  assert.equal(human.tank.turn, 'none');

  engine.setInput(human, { right: true }, clock.t);
  engine.tick(DT, clock.t);
  assert.equal(human.tank.turn, 'right');
  engine.setInput(human, {}, clock.t);
});

test('人类 + Laika 对局推进：阵亡计分、回合切换时清空输入', () => {
  const { engine, human, clock } = humanVersusBot();
  const bot = engine.joinedPlayers().find((p) => p.bot);
  engine.setInput(human, { up: true }, clock.t);
  advanceClock(engine, 1, clock);
  assertTanksClearOfWalls(engine);

  engine.killTank(human, { ownerId: bot.id });
  engine.checkRoundEnd();
  assert.equal(engine.phase, PHASE.ROUND_OVER);
  assert.equal(bot.score, 1);
  assert.equal(bot.kills, 1);

  advanceClock(engine, 2.1, clock);
  assert.equal(engine.phase, PHASE.COUNTDOWN);
  assert.equal(human.input.up, false, '新回合不应带入上一回合按住的键');
  assert.equal(human.tank.alive, true);
});

test('离开释放席位：同名可重新加入；中途离开只剩 1 人时回合结束', () => {
  const engine = makeEngine();
  engine.addBots(2);
  const joined = engine.join({ name: '指挥官', human: true });
  const clock = { t: 1_000_000 };
  advanceClock(engine, 3.2, clock);
  assert.equal(engine.phase, PHASE.PLAYING);

  assert.equal(engine.leave(joined.player).ok, true);
  assert.equal(engine.activeCount(), 2);
  engine.tick(DT, clock.t);
  assert.equal(engine.phase, PHASE.PLAYING, '还有两人，回合继续');

  const again = engine.join({ name: '指挥官', human: true });
  assert.equal(again.ok, true);
  advanceClock(engine, 0.1, clock);
  assert.equal(engine.activeCount(), 3);
  engine.leave(again.player);
  engine.leave(engine.joinedPlayers().find((p) => p.bot));
  engine.tick(DT, clock.t);
  assert.equal(engine.phase, PHASE.ROUND_OVER, '只剩 1 人时回合应结束');
  assert.equal(engine.leave(again.player).ok, false);
});

test('人类席位 token：join/attach/input/leave，错误 token 返回 401', () => {
  const engine = makeEngine();
  const humans = createHumanSeats(engine);

  const bad = humans.join('');
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 409);
  assert.equal(engine.activeCount(), 0, '加入失败不应改变对局');

  const joined = humans.join('指挥官', { reset: true });
  assert.equal(joined.ok, true);
  assert.equal(typeof joined.token, 'string');
  assert.ok(joined.token.length >= 32);
  const human = engine.playerById(engine.joinedPlayers()[0].id);
  assert.equal(human.human, true);

  assert.equal(humans.attach(joined.token).ok, true);
  assert.equal(humans.input(joined.token, { up: true }).ok, true);
  assert.equal(human.input.up, true);

  const denied = humans.input('not-a-token', { down: true });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
  assert.equal(human.input.down, false, '无效 token 不应改输入');

  assert.equal(humans.leave(joined.token).ok, true);
  assert.equal(engine.activeCount(), 0);
  assert.equal(humans.attach(joined.token).status, 401);
});

test('观战快照标记 human 席位', () => {
  const engine = makeEngine();
  engine.join({ name: 'ai' });
  engine.join({ name: '指挥官', human: true });
  const snapshot = buildSpectatorSnapshot(engine);
  const human = snapshot.players.find((p) => p.name === '指挥官');
  const ai = snapshot.players.find((p) => p.name === 'ai');
  assert.equal(human.human, true);
  assert.equal(ai.human, false);
  assert.equal(buildStrategyView(engine, engine.playerByName('ai')).tanks.length, 2, 'AI 观测里人类坦克与其他坦克一致');
});

// ---------------------------------------------------------------- 赛后小结

console.log('\n赛后小结');

test('整场结束生成小结：按积分排名，附本场统计与用时', () => {
  const engine = makeEngine({ scoreToWin: 1 });
  const [a, b] = joinAll(engine, ['ace', 'rookie']);
  advance(engine, 3.05);
  assert.equal(engine.phase, PHASE.PLAYING);

  a.tank.x = 200;
  a.tank.y = 400;
  a.tank.angle = 0;
  b.tank.x = 500;
  b.tank.y = 400;
  assert.equal(engine.fire(a).ok, true);
  advance(engine, 1);
  assert.equal(engine.matchWinner, 'ace');

  advance(engine, 2.1);
  assert.equal(engine.phase, PHASE.MATCH_OVER);

  const snap = buildSpectatorSnapshot(engine);
  const summary = snap.summary;
  assert.ok(summary, 'match_over 快照应带 summary');
  assert.equal(summary.winner, 'ace');
  assert.equal(summary.rounds, 1);
  assert.ok(summary.durationSec > 0, `durationSec ${summary.durationSec}`);
  assert.equal(summary.players[0].name, 'ace');
  assert.equal(summary.players[0].rank, 1);
  assert.equal(summary.players[0].score, 1);
  assert.equal(summary.players[0].kills, 1);
  assert.equal(summary.players[1].name, 'rookie');
  assert.equal(summary.players[1].rank, 2);
  assert.equal(summary.players[1].deaths, 1);
});

test('小结只在本场有效：重新开赛清零击杀、比赛进行中无 summary', () => {
  const engine = makeEngine({ scoreToWin: 1 });
  const [a, b] = joinAll(engine, ['ace', 'rookie']);
  advance(engine, 3.05);
  a.tank.x = 200;
  a.tank.y = 400;
  a.tank.angle = 0;
  b.tank.x = 500;
  b.tank.y = 400;
  engine.fire(a);
  advance(engine, 3.5);
  assert.equal(engine.phase, PHASE.MATCH_OVER);
  assert.equal(a.kills, 1);

  const started = engine.start();
  assert.equal(started.ok, true);
  assert.equal(engine.phase, PHASE.COUNTDOWN);
  assert.equal(engine.playerByName('ace').kills, 0, '新一场按场统计清零');
  assert.equal(engine.playerByName('ace').score, 0);
  assert.equal(buildSpectatorSnapshot(engine).summary, undefined);
});

test('人类席位在小结里带排名与 human 标记', () => {
  const engine = makeEngine({ autoStart: false });
  engine.join({ name: 'ai' });
  engine.join({ name: '指挥官', human: true });
  engine.phase = PHASE.MATCH_OVER;
  engine.matchWinner = 'ai';
  engine.round = 3;
  engine.matchStartedAt = engine.simTime - 90;

  const ai = engine.playerByName('ai');
  ai.score = 2;
  ai.kills = 3;
  ai.deaths = 1;
  const human = engine.playerByName('指挥官');
  human.score = 1;
  human.kills = 1;
  human.deaths = 2;

  const summary = buildSpectatorSnapshot(engine).summary;
  assert.equal(summary.durationSec, 90);
  assert.equal(summary.rounds, 3);
  const me = summary.players.find((p) => p.human);
  assert.ok(me, '小结合计包含 human 标记');
  assert.equal(me.rank, 2);
  assert.equal(summary.players[0].rank, 1);
  assert.equal(summary.players[0].name, 'ai');
});

// ---------------------------------------------------------------- 汇总

console.log(`\n${passed} 通过，${failed} 失败${failed ? '' : ' 🎉'}\n`);
if (failed > 0) process.exit(1);
