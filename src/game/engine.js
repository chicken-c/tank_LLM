// 权威游戏引擎：60Hz 固定步长、回合状态机、子弹反弹、策略与内置机器人。
// 纯逻辑，不依赖网络 IO，可直接在测试中驱动。
import {
  ARENA,
  BULLET,
  COUNTDOWN_SECONDS,
  EVENT_HISTORY,
  HUMAN,
  PHASE,
  MAP_STYLE,
  ROUND_OVER_SECONDS,
  spawnsFor,
  seatColor,
  SPAWNS,
  STRATEGY,
  TANK,
  THROTTLES,
  TURNS,
  WALL_HALF,
} from './constants.js';
import {
  buildNavGrid,
  circleHitsWalls,
  findNavPath,
  generateMap,
  lineBlocked,
  pointSegmentDistance,
} from './map.js';
import {
  createBullet,
  createTank,
  resetTank,
  spawnExplosion,
  spawnMuzzleFlash,
  updateParticles,
} from './entities.js';

const TURN_RATE = (TANK.turnSpeed * Math.PI) / 180;
const RAD2DEG = 180 / Math.PI;
const BOT_STUCK_TICKS = 18; // 60Hz 下约 0.3s

function createRng(seedText) {
  let h = 2166136261;
  const text = String(seedText);
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeAngle(rad) {
  let a = (rad + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

export function normalizeDegrees(deg) {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function stopTank(tank) {
  tank.throttle = 'stop';
  tank.turn = 'none';
}

function emptyInput() {
  return { up: false, down: false, left: false, right: false, fire: false };
}

export class GameEngine {
  constructor(options = {}) {
    this.width = options.width ?? ARENA.width;
    this.height = options.height ?? ARENA.height;
    this.seed = options.seed ?? 'tank-trouble';
    this.maxPlayers = Math.max(2, Math.floor(options.maxPlayers ?? SPAWNS.length));
    this.mapStyle = options.mapStyle ?? MAP_STYLE;
    // maze 至少保留 3 个出生点，保证 ≤3 人的迷宫与旧版本完全一致；open 出生点集中在中心
    this.spawns = options.spawns ?? spawnsFor(this.mapStyle, this.maxPlayers);
    this.walls =
      options.walls ?? generateMap({ style: this.mapStyle, seed: this.seed, spawns: this.spawns });
    this.nav = options.nav ?? buildNavGrid(this.walls);
    this.rng = createRng(this.seed);
    this.scoreToWin = Math.max(1, options.scoreToWin ?? 5);
    this.roundSeconds = Math.max(0.1, options.roundSeconds ?? 60);
    this.autoStart = options.autoStart ?? true;
    this.onEvent = options.onEvent ?? null;

    this.slots = new Array(this.maxPlayers).fill(null);
    this.bullets = [];
    this.particles = [];
    this.events = [];
    this.phase = PHASE.WAITING;
    this.round = 0;
    this.countdown = 0;
    this.timeLeft = this.roundSeconds;
    this.roundTimer = 0;
    this.paused = false;
    this.roundWinner = null;
    this.matchWinner = null;
    this.nextPlayerId = 1;
    this.nextBulletId = 1;
    this.nextBotNumber = 1;
    this.simTime = 0;
    // 赛后小结用：本场比赛开始时刻（simTime），开局第一回合倒计时时写入
    this.matchStartedAt = 0;
  }

  // ---------- 玩家管理 ----------

  joinedPlayers() {
    return this.slots.filter(Boolean);
  }

  activePlayers() {
    return this.joinedPlayers();
  }

  activeCount() {
    return this.joinedPlayers().length;
  }

  playerById(id) {
    return this.joinedPlayers().find((p) => p.id === id) ?? null;
  }

  playerByName(name) {
    return this.joinedPlayers().find((p) => p.name === name) ?? null;
  }

  join({ name, color, bot = false, strategy = null, human = false } = {}) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > HUMAN.maxNameLength) {
      return { ok: false, error: `名称必须为 1-${HUMAN.maxNameLength} 个字符` };
    }
    if (color !== undefined && color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) {
      return { ok: false, error: '颜色格式应为 #rrggbb' };
    }
    if (this.playerByName(cleanName)) {
      return { ok: false, error: '名称已被占用' };
    }

    let seat = -1;
    for (let i = 0; i < this.maxPlayers; i++) {
      if (!this.slots[i]) {
        seat = i;
        break;
      }
    }
    if (seat < 0) return { ok: false, error: '席位已满' };

    const player = {
      id: this.nextPlayerId++,
      seat,
      name: cleanName,
      color: color || seatColor(seat),
      bot: Boolean(bot),
      // 人类席位：由浏览器按键驱动，不走策略 / Laika
      human: Boolean(human) && !strategy && !bot,
      input: emptyInput(),
      inputAt: 0,
      score: 0,
      lastAction: '',
      lastActionAt: 0,
      error: null,
      strategy: null,
      strategyHash: null,
      strategyName: null,
      strategyStats: { calls: 0, errors: 0, timeouts: 0, totalMs: 0, maxMs: 0 },
      strategyConsecutiveErrors: 0,
      strategyDisabled: false,
      kills: 0,
      deaths: 0,
      suicides: 0,
      tank: createTank(this.spawns[seat]),
      botStuck: 0,
      botLastX: this.spawns[seat].x,
      botLastY: this.spawns[seat].y,
      botTrack: null,
      botVelX: 0,
      botVelY: 0,
    };
    if (this.phase === PHASE.COUNTDOWN || this.phase === PHASE.PLAYING) {
      player.tank.alive = true;
    }

    this.slots[seat] = player;
    if (strategy) this.setStrategy(player, strategy);
    this.pushEvent('join', `${cleanName} 加入对战（席位 ${seat + 1}）`);
    this.maybeAutoStart();
    return { ok: true, player };
  }

  addBots(count) {
    const wanted = Math.max(0, Math.floor(Number(count) || 0));
    const added = [];
    for (let i = 0; i < wanted; i++) {
      let seat = -1;
      for (let s = 0; s < this.maxPlayers; s++) {
        if (!this.slots[s]) {
          seat = s;
          break;
        }
      }
      if (seat < 0) break;
      let name;
      do {
        name = `Laika-${this.nextBotNumber++}`;
      } while (this.playerByName(name));
      const result = this.join({ name, bot: true });
      if (!result.ok) break;
      added.push(result.player);
    }
    this.maybeAutoStart();
    return { ok: true, added: added.length, players: added.map((p) => p.name) };
  }

  /** 离开对战：释放席位；回合进行中离开后若只剩 1 人，下一 tick 由 checkRoundEnd 结束回合。 */
  leave(player) {
    if (!player || this.slots[player.seat] !== player) {
      return { ok: false, error: '该玩家不在场' };
    }
    stopTank(player.tank);
    this.slots[player.seat] = null;
    this.pushEvent('leave', `${player.name} 离开对战（席位 ${player.seat + 1}）`);
    return { ok: true };
  }

  // ---------- 人类输入 ----------

  /** 浏览器刷新按键状态；keys 中只接受布尔值。 */
  setInput(player, keys = {}, now = Date.now()) {
    if (!player || !player.human) return { ok: false, error: '不是人类席位' };
    const input = player.input;
    for (const key of Object.keys(input)) {
      input[key] = Boolean(keys[key]);
    }
    player.inputAt = now;
    return { ok: true, input: { ...input } };
  }

  releaseInput(player) {
    if (!player || !player.input) return;
    Object.assign(player.input, emptyInput());
    player.inputAt = 0;
  }

  maybeAutoStart() {
    if (this.phase !== PHASE.WAITING || !this.autoStart) return;
    if (this.activeCount() >= 2) this.beginCountdown();
  }

  // ---------- 策略 ----------

  setStrategy(player, controller) {
    if (!controller || typeof controller.decide !== 'function') {
      return { ok: false, error: '策略缺少 decide 函数' };
    }
    player.strategy = controller;
    player.strategyHash = controller.hash || null;
    player.strategyName = controller.name || player.name;
    player.strategyStats = { calls: 0, errors: 0, timeouts: 0, totalMs: 0, maxMs: 0 };
    player.strategyConsecutiveErrors = 0;
    player.strategyDisabled = false;
    player.error = null;
    player.bot = false;
    player.human = false;
    player.lastAction = `strategy: ${player.strategyName}`;
    player.lastActionAt = Date.now();
    if (this.phase === PHASE.COUNTDOWN || this.phase === PHASE.PLAYING) {
      this.startStrategyRound(player);
    }
    return { ok: true };
  }

  clearStrategy(player) {
    player.strategy = null;
    player.strategyHash = null;
    player.strategyName = null;
    player.strategyDisabled = false;
    player.strategyConsecutiveErrors = 0;
    player.error = null;
  }

  startStrategyRound(player) {
    if (!player.strategy) return;
    player.strategyDisabled = false;
    player.strategyConsecutiveErrors = 0;
    player.error = null;
    try {
      player.strategy.startRound?.(this, player);
    } catch (err) {
      player.strategyStats.errors += 1;
      player.error = `策略 init 异常：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  applyStrategy(player, pendingFire) {
    const controller = player.strategy;
    if (!controller || player.strategyDisabled) {
      stopTank(player.tank);
      return;
    }

    const started = performance.now();
    let output;
    try {
      output = controller.decide(this, player);
    } catch (err) {
      const elapsed = performance.now() - started;
      this.noteStrategyFailure(player, err, elapsed);
      stopTank(player.tank);
      player.lastAction = 'code: error';
      player.lastActionAt = Date.now();
      return;
    }
    const elapsed = performance.now() - started;

    const stats = player.strategyStats;
    stats.calls += 1;
    stats.totalMs += elapsed;
    if (elapsed > stats.maxMs) stats.maxMs = elapsed;
    player.strategyConsecutiveErrors = 0;
    player.error = null;

    const up = Boolean(output && output.up);
    const down = Boolean(output && output.down);
    const left = Boolean(output && output.left);
    const right = Boolean(output && output.right);
    const fire = Boolean(output && output.fire);

    const throttle = up && !down ? 'forward' : down && !up ? 'backward' : 'stop';
    const turn = left && !right ? 'left' : right && !left ? 'right' : 'none';
    player.tank.throttle = throttle;
    player.tank.turn = turn;
    if (fire) pendingFire.push(player);
    player.lastAction = `code: ${throttle}${turn !== 'none' ? ` + ${turn}` : ''}${fire ? ' + fire' : ''}`;
    player.lastActionAt = Date.now();
  }

  /** 人类席位：按键映射与策略一致；输入超过 inputStaleMs 未刷新则视为失联停车。 */
  applyHumanInput(player, pendingFire, now = Date.now()) {
    if (!player.input || now - player.inputAt > HUMAN.inputStaleMs) {
      stopTank(player.tank);
      player.lastAction = 'human: 无输入';
      return;
    }
    const { up, down, left, right, fire } = player.input;
    const throttle = up && !down ? 'forward' : down && !up ? 'backward' : 'stop';
    const turn = left && !right ? 'left' : right && !left ? 'right' : 'none';
    player.tank.throttle = throttle;
    player.tank.turn = turn;
    if (fire) pendingFire.push(player);
    player.lastAction = `human: ${throttle}${turn !== 'none' ? ` + ${turn}` : ''}${fire ? ' + fire' : ''}`;
    player.lastActionAt = now;
  }

  noteStrategyFailure(player, err, elapsedMs = 0) {
    const stats = player.strategyStats;
    stats.calls += 1;
    stats.totalMs += elapsedMs;
    if (elapsedMs > stats.maxMs) stats.maxMs = elapsedMs;
    const timeout = err && err.code === 'STRATEGY_TIMEOUT';
    if (timeout) stats.timeouts += 1;
    else stats.errors += 1;
    player.strategyConsecutiveErrors += 1;
    player.error = timeout
      ? `策略执行超时（>${STRATEGY.timeoutMs}ms）`
      : `策略异常：${err instanceof Error ? err.message : String(err)}`;
    if (player.strategyConsecutiveErrors >= STRATEGY.maxConsecutiveErrors) {
      player.strategyDisabled = true;
      this.pushEvent(
        'strategy_error',
        `${player.name} 的策略连续出错，本回合停用`,
      );
    }
  }

  // ---------- 控制指令 ----------

  setDrive(player, { throttle, turn } = {}) {
    if (throttle !== undefined && !THROTTLES.includes(throttle)) {
      return { ok: false, error: `throttle 必须是 ${THROTTLES.join('/')}` };
    }
    if (turn !== undefined && !TURNS.includes(turn)) {
      return { ok: false, error: `turn 必须是 ${TURNS.join('/')}` };
    }
    if (throttle !== undefined) player.tank.throttle = throttle;
    if (turn !== undefined) player.tank.turn = turn;
    return { ok: true, throttle: player.tank.throttle, turn: player.tank.turn };
  }

  fire(player) {
    if (this.phase !== PHASE.PLAYING) return { ok: false, reason: 'not_playing' };
    if (!player.tank.alive) return { ok: false, reason: 'dead' };
    if (player.tank.cooldown > 0) return { ok: false, reason: 'cooldown' };

    const bullet = createBullet(player, this.nextBulletId++);
    this.bullets.push(bullet);
    player.tank.cooldown = TANK.fireCooldown;
    spawnMuzzleFlash(this.particles, bullet.x, bullet.y, player.tank.angle);
    return { ok: true };
  }

  // ---------- 对局控制 ----------

  /** 新一场比赛开始：清零按场统计，并记录开始时刻（比分由 start/reset 负责）。 */
  beginMatch() {
    this.matchStartedAt = this.simTime;
    for (const player of this.joinedPlayers()) {
      player.kills = 0;
      player.deaths = 0;
      player.suicides = 0;
    }
  }

  beginCountdown() {
    if (this.activeCount() < 2) {
      this.toWaiting();
      return false;
    }
    // round 从 0 开始：这是新一场比赛的第一回合，战绩按场清零
    if (this.round === 0) this.beginMatch();
    this.round += 1;
    this.roundWinner = null;
    this.matchWinner = null;
    this.bullets = [];
    this.particles = [];
    this.phase = PHASE.COUNTDOWN;
    this.countdown = COUNTDOWN_SECONDS;
    this.timeLeft = this.roundSeconds;
    this.roundTimer = 0;
    this.paused = false;

    for (const player of this.joinedPlayers()) {
      resetTank(player.tank, this.spawns[player.seat], true);
      player.botStuck = 0;
      player.botLastX = this.spawns[player.seat].x;
      player.botLastY = this.spawns[player.seat].y;
      player.botTrack = null;
      player.botVelX = 0;
      player.botVelY = 0;
      this.releaseInput(player);
      if (player.strategy) this.startStrategyRound(player);
    }
    this.pushEvent('countdown', `第 ${this.round} 回合即将开始`);
    return true;
  }

  start() {
    if (this.phase === PHASE.PLAYING || this.phase === PHASE.COUNTDOWN) {
      return { ok: false, error: '对局正在进行中' };
    }
    if (this.activeCount() < 2) {
      return { ok: false, error: '至少需要 2 名参赛者（策略或 Laika）' };
    }
    if (this.matchWinner) {
      this.resetScores();
      this.round = 0;
    }
    this.beginCountdown();
    return { ok: true, phase: this.phase, round: this.round };
  }

  resetScores() {
    for (const player of this.joinedPlayers()) player.score = 0;
    this.matchWinner = null;
    this.roundWinner = null;
  }

  reset() {
    this.phase = PHASE.WAITING;
    this.round = 0;
    this.countdown = 0;
    this.timeLeft = this.roundSeconds;
    this.roundTimer = 0;
    this.paused = false;
    this.roundWinner = null;
    this.matchWinner = null;
    this.bullets = [];
    this.particles = [];
    this.events = [];
    for (const player of this.joinedPlayers()) {
      player.score = 0;
      player.kills = 0;
      player.deaths = 0;
      player.suicides = 0;
      player.lastAction = '';
      player.lastActionAt = 0;
      player.error = null;
      player.strategyStats = { calls: 0, errors: 0, timeouts: 0, totalMs: 0, maxMs: 0 };
      player.strategyConsecutiveErrors = 0;
      player.strategyDisabled = false;
      player.botStuck = 0;
      player.botLastX = this.spawns[player.seat].x;
      player.botLastY = this.spawns[player.seat].y;
      player.botTrack = null;
      player.botVelX = 0;
      player.botVelY = 0;
      this.releaseInput(player);
      resetTank(player.tank, this.spawns[player.seat], false);
    }
    this.pushEvent('system', '对局已重置');
    return { ok: true, phase: this.phase };
  }

  pause(paused) {
    this.paused = paused === undefined ? !this.paused : Boolean(paused);
    this.pushEvent('system', this.paused ? '对局已暂停' : '对局已继续');
    return this.paused;
  }

  toWaiting() {
    this.phase = PHASE.WAITING;
    this.countdown = 0;
    this.timeLeft = this.roundSeconds;
    this.roundTimer = 0;
    this.roundWinner = null;
    this.bullets = [];
    this.particles = [];
    for (const player of this.joinedPlayers()) {
      player.tank.alive = false;
      stopTank(player.tank);
    }
  }

  // ---------- 主循环 ----------

  tick(dt = 1 / 60, now = Date.now()) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(dt, 0.25);
    if (this.paused) return;

    this.simTime += dt;

    switch (this.phase) {
      case PHASE.WAITING: {
        updateParticles(this.particles, dt);
        this.maybeAutoStart();
        break;
      }
      case PHASE.COUNTDOWN: {
        updateParticles(this.particles, dt);
        this.countdown = Math.max(0, this.countdown - dt);
        if (this.countdown <= 0) {
          this.phase = PHASE.PLAYING;
          this.timeLeft = this.roundSeconds;
          this.pushEvent('round_start', `第 ${this.round} 回合开始`);
        }
        break;
      }
      case PHASE.PLAYING: {
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        this.runOneTick(dt, now);
        break;
      }
      case PHASE.ROUND_OVER: {
        this.roundTimer = Math.max(0, this.roundTimer - dt);
        updateParticles(this.particles, dt);
        if (this.roundTimer <= 0) {
          if (this.matchWinner) {
            this.phase = PHASE.MATCH_OVER;
          } else if (this.activeCount() >= 2) {
            this.beginCountdown();
          } else {
            this.toWaiting();
          }
        }
        break;
      }
      default:
        break;
    }
  }

  runOneTick(dt, now = Date.now()) {
    const pendingFire = [];
    for (const player of this.activePlayers()) {
      if (!player.tank.alive) continue;
      if (player.strategy) {
        this.applyStrategy(player, pendingFire);
      } else if (player.bot) {
        this.botThink(player, pendingFire);
      } else if (player.human) {
        this.applyHumanInput(player, pendingFire, now);
      }
      this.updateTank(player.tank, dt);
    }
    this.separateTanks();
    // 开火放在转向、移动、坦克分离之后：子弹使用本 tick 的最终位姿。
    for (const player of pendingFire) this.fire(player);
    this.stepBullets(dt);
    updateParticles(this.particles, dt);
    this.checkRoundEnd();
  }

  checkRoundEnd() {
    if (this.phase !== PHASE.PLAYING) return;
    const alive = this.activePlayers().filter((p) => p.tank.alive);
    if (alive.length <= 1) {
      this.endRound(alive[0] ?? null);
    } else if (this.timeLeft <= 0) {
      this.endRound(null, true);
    }
  }

  endRound(winner, timeout = false) {
    if (this.phase !== PHASE.PLAYING) return;
    this.phase = PHASE.ROUND_OVER;
    this.roundTimer = ROUND_OVER_SECONDS;
    this.bullets = [];
    this.roundWinner = winner ? winner.name : null;
    for (const player of this.joinedPlayers()) stopTank(player.tank);

    if (winner) {
      winner.score += 1;
      this.pushEvent('round_end', `${winner.name} 赢得第 ${this.round} 回合（${winner.score} 分）`);
      if (winner.score >= this.scoreToWin) {
        this.matchWinner = winner.name;
        this.pushEvent('match_end', `${winner.name} 以 ${winner.score} 分赢得整场比赛`);
      }
    } else {
      this.pushEvent(
        'round_end',
        timeout ? `第 ${this.round} 回合超时，平局` : `第 ${this.round} 回合同归于尽，平局`,
      );
    }
  }

  // ---------- 物理 ----------

  tankCollides(x, y, radius = TANK.radius) {
    return Boolean(circleHitsWalls(x, y, radius, this.walls));
  }

  updateTank(tank, dt) {
    const turnDir = tank.turn === 'left' ? -1 : tank.turn === 'right' ? 1 : 0;
    if (turnDir !== 0) {
      tank.angle = normalizeAngle(tank.angle + turnDir * TURN_RATE * dt);
    }

    const speed =
      tank.throttle === 'forward'
        ? TANK.speed
        : tank.throttle === 'backward'
          ? -TANK.speed
          : 0;
    if (speed !== 0) {
      const total = speed * dt;
      const steps = Math.max(1, Math.ceil(Math.abs(total) / 4));
      const stepDist = total / steps;
      const ux = Math.cos(tank.angle);
      const uy = Math.sin(tank.angle);

      for (let i = 0; i < steps; i++) {
        const nx = tank.x + ux * stepDist;
        if (!this.tankCollides(nx, tank.y)) tank.x = nx;
        const ny = tank.y + uy * stepDist;
        if (!this.tankCollides(tank.x, ny)) tank.y = ny;
      }
    }

    tank.cooldown = Math.max(0, tank.cooldown - dt);
  }

  separateTanks() {
    const list = this.activePlayers().filter((p) => p.tank.alive);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i].tank;
        const b = list[j].tank;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        const minDist = TANK.radius * 2;
        if (dist >= minDist) continue;
        if (dist === 0) {
          dx = 1;
          dy = 0;
          dist = 0.0001;
        }
        const overlap = minDist - dist;
        const nx = dx / dist;
        const ny = dy / dist;
        const push = overlap / 2;

        const ax = a.x - nx * push;
        const ay = a.y - ny * push;
        if (!this.tankCollides(ax, ay)) {
          a.x = ax;
          a.y = ay;
        }
        const bx = b.x + nx * push;
        const by = b.y + ny * push;
        if (!this.tankCollides(bx, by)) {
          b.x = bx;
          b.y = by;
        }
      }
    }
  }

  stepBullets(dt) {
    if (this.bullets.length === 0) return;
    const maxTravel = BULLET.speed * dt;

    for (const bullet of this.bullets) {
      let remaining = maxTravel;
      let guard = 0;
      while (remaining > 1e-6 && guard++ < 200) {
        if (bullet.removed) break;
        const len = Math.hypot(bullet.vx, bullet.vy) || 1;
        const step = Math.min(3, remaining);
        const ux = bullet.vx / len;
        const uy = bullet.vy / len;
        const nx = bullet.x + ux * step;
        const ny = bullet.y + uy * step;

        let flipX = false;
        let flipY = false;
        let hitWall = false;
        for (const wall of this.walls) {
          const dist = pointSegmentDistance(nx, ny, wall[0], wall[1], wall[2], wall[3]);
          if (dist < BULLET.radius + WALL_HALF) {
            hitWall = true;
            if (wall[0] === wall[2]) flipX = true;
            else flipY = true;
            if (flipX && flipY) break;
          }
        }

        if (hitWall) {
          bullet.bounces += 1;
          if (bullet.bounces > BULLET.maxBounces) {
            bullet.removed = true;
            break;
          }
          if (flipX) bullet.vx = -bullet.vx;
          if (flipY) bullet.vy = -bullet.vy;
          remaining -= step;
          continue;
        }

        bullet.x = nx;
        bullet.y = ny;
        remaining -= step;

        const victim = this.findBulletVictim(bullet);
        if (victim) {
          this.killTank(victim, bullet);
          bullet.removed = true;
          break;
        }
      }
    }

    if (this.bullets.some((b) => b.removed)) {
      this.bullets = this.bullets.filter((b) => !b.removed);
    }
  }

  findBulletVictim(bullet) {
    for (const player of this.activePlayers()) {
      const tank = player.tank;
      if (!tank.alive) continue;
      if (player.id === bullet.ownerId && bullet.bounces === 0) continue;
      if (Math.hypot(bullet.x - tank.x, bullet.y - tank.y) < TANK.radius + BULLET.radius) {
        return player;
      }
    }
    return null;
  }

  killTank(victim, bullet) {
    victim.tank.alive = false;
    stopTank(victim.tank);
    victim.deaths += 1;
    const shooter = this.playerById(bullet.ownerId);
    let text;
    if (shooter && shooter.id === victim.id) {
      victim.suicides += 1;
      text = `${victim.name} 被自己的弹片击中`;
    } else if (shooter) {
      shooter.kills += 1;
      text = `${shooter.name} 击毁 ${victim.name}`;
    } else {
      text = `${victim.name} 阵亡`;
    }
    this.pushEvent('kill', text);
    spawnExplosion(this.particles, victim.tank.x, victim.tank.y, victim.color);
  }

  // ---------- 内置机器人 Laika ----------

  botThink(player, pendingFire = []) {
    const tank = player.tank;
    const enemies = this.activePlayers().filter(
      (p) => p.id !== player.id && p.tank.alive,
    );
    if (enemies.length === 0) {
      stopTank(tank);
      player.lastAction = 'laika: stop';
      player.lastActionAt = Date.now();
      return;
    }

    let target = enemies[0];
    let bestDist = Infinity;
    for (const enemy of enemies) {
      const d = Math.hypot(enemy.tank.x - tank.x, enemy.tank.y - tank.y);
      if (d < bestDist) {
        bestDist = d;
        target = enemy;
      }
    }

    // 估计目标速度（指数平滑），用于射击提前量
    const now = this.simTime;
    const track = player.botTrack;
    if (track && track.id === target.id) {
      const dtTrack = now - track.t;
      if (dtTrack > 0.001 && dtTrack <= 0.4) {
        const instX = (target.tank.x - track.x) / dtTrack;
        const instY = (target.tank.y - track.y) / dtTrack;
        player.botVelX = player.botVelX * 0.6 + instX * 0.4;
        player.botVelY = player.botVelY * 0.6 + instY * 0.4;
      }
    } else {
      player.botVelX = 0;
      player.botVelY = 0;
    }
    player.botTrack = {
      id: target.id,
      x: target.tank.x,
      y: target.tank.y,
      t: now,
    };

    const flight = bestDist / BULLET.speed;
    const leadX = Math.max(
      20,
      Math.min(this.width - 20, target.tank.x + player.botVelX * flight),
    );
    const leadY = Math.max(
      20,
      Math.min(this.height - 20, target.tank.y + player.botVelY * flight),
    );

    const bulletLOS = !lineBlocked(
      tank.x,
      tank.y,
      target.tank.x,
      target.tank.y,
      this.walls,
      4,
    );
    const leadLOS = !lineBlocked(tank.x, tank.y, leadX, leadY, this.walls, 4);
    const tankLOS = !lineBlocked(
      tank.x,
      tank.y,
      target.tank.x,
      target.tank.y,
      this.walls,
      TANK.radius + 3,
    );
    const leadBearingDeg =
      normalizeAngle(Math.atan2(leadY - tank.y, leadX - tank.x) - tank.angle) *
      RAD2DEG;

    let aimAngle = Math.atan2(leadY - tank.y, leadX - tank.x);
    let followingPath = false;
    if (!tankLOS && bestDist > 60) {
      const path = findNavPath(this.nav, tank.x, tank.y, target.tank.x, target.tank.y);
      if (path && path.length > 1) {
        let index = Math.min(3, path.length - 1);
        let waypoint = path[index];
        if (
          Math.hypot(waypoint.x - tank.x, waypoint.y - tank.y) < 16 &&
          index < path.length - 1
        ) {
          waypoint = path[index + 1];
        }
        aimAngle = Math.atan2(waypoint.y - tank.y, waypoint.x - tank.x);
        followingPath = true;
      }
    }

    const aimDiffDeg = normalizeAngle(aimAngle - tank.angle) * RAD2DEG;
    let turn = aimDiffDeg > 5 ? 'right' : aimDiffDeg < -5 ? 'left' : 'none';
    let throttle = 'forward';

    if (followingPath) {
      throttle = 'forward';
    } else if (bestDist < 100) {
      throttle = 'backward';
    } else if (bestDist <= 155) {
      throttle = 'stop';
    }

    // 直行时探测前方近距离墙体，必要时倒车并朝开阔侧转向
    if (!followingPath) {
      const probe = 42;
      const margin = TANK.radius + 2;
      const probeX = tank.x + Math.cos(tank.angle) * probe;
      const probeY = tank.y + Math.sin(tank.angle) * probe;
      if (circleHitsWalls(probeX, probeY, margin, this.walls)) {
        throttle = 'backward';
        const leftOpen = !circleHitsWalls(
          tank.x + Math.cos(tank.angle - 0.6) * probe,
          tank.y + Math.sin(tank.angle - 0.6) * probe,
          margin,
          this.walls,
        );
        const rightOpen = !circleHitsWalls(
          tank.x + Math.cos(tank.angle + 0.6) * probe,
          tank.y + Math.sin(tank.angle + 0.6) * probe,
          margin,
          this.walls,
        );
        if (leftOpen && !rightOpen) turn = 'left';
        else if (rightOpen && !leftOpen) turn = 'right';
        else turn = this.rng() < 0.5 ? 'left' : 'right';
      }
    }

    // 卡住检测：连续多拍几乎没有位移时倒车换向
    const moved = Math.hypot(tank.x - player.botLastX, tank.y - player.botLastY);
    if (throttle === 'stop') player.botStuck = 0;
    else player.botStuck = moved < 1 ? player.botStuck + 1 : 0;
    if (player.botStuck > BOT_STUCK_TICKS) {
      throttle = 'backward';
      turn = this.rng() < 0.5 ? 'left' : 'right';
      player.botStuck = 0;
    }
    player.botLastX = tank.x;
    player.botLastY = tank.y;

    tank.throttle = throttle;
    tank.turn = turn;
    player.lastAction = `laika: ${throttle}${turn !== 'none' ? ` + ${turn}` : ''}`;
    player.lastActionAt = Date.now();

    // 距离越近容错越大；远距离只打精确对准的目标
    const toleranceDeg = Math.min(
      9,
      Math.max(
        2.5,
        Math.atan2(TANK.radius + BULLET.radius, Math.max(bestDist, 1)) * RAD2DEG,
      ),
    );
    if (
      bestDist < 380 &&
      Math.abs(leadBearingDeg) < toleranceDeg &&
      bulletLOS &&
      leadLOS
    ) {
      pendingFire.push(player);
      player.lastAction += ' + fire';
    }
  }

  // ---------- 事件 ----------

  pushEvent(type, text) {
    const event = { t: Date.now(), type, text };
    this.events.push(event);
    if (this.events.length > EVENT_HISTORY) this.events.shift();
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch {
        // 日志回调失败不应影响游戏
      }
    }
    return event;
  }
}
