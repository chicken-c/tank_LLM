// 策略沙箱：在 node:vm 中加载一个策略文件，每 tick 用 JSON 快照调用 decide。
// 注意：vm 不是安全边界，只应运行可信策略文件。
import crypto from 'node:crypto';
import vm from 'node:vm';
import {
  ARENA,
  BULLET,
  STRATEGY,
  TANK,
  WALL_THICKNESS,
} from '../game/constants.js';
import { findNavPath } from '../game/map.js';
import { buildStrategyView } from '../views.js';

function hashSeed(text) {
  let h = 2166136261;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function stripExports(source) {
  return source
    .replace(/^\s*export\s+default\s+/gm, '')
    .replace(/^\s*export\s+/gm, '');
}

function strategyName(filename) {
  const base = String(filename || 'strategy').split(/[\\/]/).pop() || 'strategy';
  return base.replace(/\.js$/i, '');
}

function taggedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseResult(raw) {
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw taggedError('策略返回值无法解析', 'STRATEGY_ERROR');
  }
  if (!result || result.ok !== true) {
    throw taggedError(
      (result && result.error) || '策略执行失败',
      'STRATEGY_ERROR',
    );
  }
  return result.value;
}

/**
 * 创建策略控制器。
 * @param {{source: string, filename?: string, seed?: string}} options
 */
export function createStrategy(options = {}) {
  const source = typeof options.source === 'string' ? options.source : '';
  const filename = options.filename || 'strategy.js';
  const name = strategyName(filename);
  const bytes = Buffer.byteLength(source, 'utf8');

  if (!source.trim()) {
    return { ok: false, error: '策略文件为空' };
  }
  if (bytes > STRATEGY.maxBytes) {
    return {
      ok: false,
      error: `策略文件过大（${bytes} > ${STRATEGY.maxBytes} 字节）`,
    };
  }

  const hash = crypto.createHash('sha256').update(source, 'utf8').digest('hex');
  const seedNum = hashSeed(options.seed ?? filename);
  const callState = { engine: null, player: null };

  const bootstrap = `
(function () {
  "use strict";
  const __parse = JSON.parse;
  const __stringify = JSON.stringify;
  let __seed = ${seedNum} >>> 0;
  Math.random = function () {
    __seed |= 0;
    __seed = (__seed + 0x6D2B79F5) | 0;
    let t = Math.imul(__seed ^ (__seed >>> 15), 1 | __seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  globalThis.Date = undefined;
  globalThis.console = undefined;
  globalThis.require = undefined;
  globalThis.process = undefined;
  globalThis.fetch = undefined;
  globalThis.setTimeout = undefined;

  const __logs = [];
  let __state = {};
  let __obsWalls = [];

  function log(...args) {
    __logs.push(args.map(function (x) { return String(x); }).join(' '));
    if (__logs.length > ${STRATEGY.logEntries}) __logs.shift();
  }
  function normDeg(a) {
    const d = a % 360;
    return d < 0 ? d + 360 : d;
  }
  function angleDiff(from, to) {
    return ((to - from + 540) % 360) - 180;
  }
  function deg(rad) { return rad * 180 / Math.PI; }
  function rad(d) { return d * Math.PI / 180; }
  function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }
  function pointSegDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
  function circleHitsWalls(x, y, r, walls) {
    const list = walls || __obsWalls;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (pointSegDist(x, y, w[0], w[1], w[2], w[3]) < r + ${WALL_THICKNESS / 2}) {
        return true;
      }
    }
    return false;
  }
  function lineBlocked(x1, y1, x2, y2, margin, walls) {
    const gap = margin === undefined ? 6 : margin;
    const list = walls || __obsWalls;
    const d = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(d / 12));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (circleHitsWalls(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, gap, list)) {
        return true;
      }
    }
    return false;
  }

  ${stripExports(source)}

  const __decide = typeof decide === 'function' ? decide : null;
  const __init = typeof init === 'function' ? init : null;
  const __api = {
    hasDecide: __decide !== null,
    call: function (json) {
      if (!__decide) return __stringify({ ok: false, error: '未定义 decide(obs, state) 函数' });
      try {
        const obs = __parse(json);
        __obsWalls = obs && obs.walls ? obs.walls : [];
        const out = __decide(obs, __state);
        if (out && typeof out.then === 'function') {
          return __stringify({ ok: false, error: 'decide 必须是同步函数' });
        }
        return __stringify({ ok: true, value: out === undefined ? null : out });
      } catch (err) {
        return __stringify({ ok: false, error: String((err && err.message) || err) });
      }
    },
    start: function (json) {
      __state = {};
      __obsWalls = [];
      __logs.length = 0;
      if (__init) {
        try {
          __init(Object.assign(__parse(json), { state: __state }));
        } catch (err) {
          return __stringify({ ok: false, error: String((err && err.message) || err) });
        }
      }
      return __stringify({ ok: true });
    },
    logs: function () {
      return __stringify(__logs);
    },
    clearLogs: function () {
      __logs.length = 0;
    },
  };
  return __api;
})()
`;

  const context = vm.createContext(
    {},
    { name: `strategy:${name}` },
  );

  // 只注入一个宿主函数：路径助手。其余 helper 都在沙箱内实现。
  context.nextWaypoint = (x, y, lookahead = 3) => {
    const engine = callState.engine;
    const player = callState.player;
    if (!engine || !player) return null;
    const tank = player.tank;
    const path = findNavPath(engine.nav, tank.x, tank.y, x, y);
    if (!path || path.length < 2) return null;
    const index = Math.min(
      Math.max(1, Math.floor(lookahead) || 1),
      path.length - 1,
    );
    let point = path[index];
    if (
      Math.hypot(point.x - tank.x, point.y - tank.y) < 16 &&
      index < path.length - 1
    ) {
      point = path[index + 1];
    }
    return [point.x, point.y];
  };

  let api;
  try {
    const bootstrapScript = new vm.Script(bootstrap, { filename });
    api = bootstrapScript.runInContext(context, {
      timeout: Math.max(200, STRATEGY.initTimeoutMs * 4),
    });
  } catch (err) {
    return {
      ok: false,
      error: `策略编译失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!api || typeof api.call !== 'function') {
    return { ok: false, error: '策略加载失败（未返回沙箱 API）' };
  }
  if (!api.hasDecide) {
    return { ok: false, error: '策略必须定义 function decide(obs, state)' };
  }

  context.__tankApi = api;
  const callScript = new vm.Script('__tankApi.call(__ctxJson)', {
    filename: `${filename}:decide`,
  });
  const startScript = new vm.Script('__tankApi.start(__infoJson)', {
    filename: `${filename}:init`,
  });
  const logsScript = new vm.Script('__tankApi.logs()', {
    filename: `${filename}:logs`,
  });

  // 预热：用一份空局面触发 JIT，减少第一个真实 tick 的尖峰。
  // 策略应当能处理空数组；预热失败不阻断加载。
  const warmupObs = {
    me: 0,
    time: 0,
    round: 0,
    phase: 'playing',
    arena: { width: ARENA.width, height: ARENA.height },
    constants: { ARENA, TANK, BULLET, WALL_THICKNESS },
    walls: [],
    tanks: [
      {
        id: 0,
        name: 'warmup',
        me: true,
        alive: true,
        x: ARENA.width / 2,
        y: ARENA.height / 2,
        angle: 0,
        speed: 0,
        throttle: 'stop',
        turn: 'none',
        canFire: false,
        distance: 0,
        bearing_deg: 0,
      },
    ],
    bullets: [],
    scores: [],
    events: [],
  };
  try {
    context.__ctxJson = JSON.stringify(warmupObs);
    callScript.runInContext(context, { timeout: STRATEGY.initTimeoutMs });
  } catch {
    // 预热只是性能优化，失败交给真实 tick 的错误统计
  }

  const controller = {
    name,
    hash,
    bytes,
    source,
    startRound(engine, player) {
      callState.engine = engine;
      callState.player = player;
      const info = {
        id: player.id,
        name: player.name,
        seat: player.seat,
        round: engine.round,
        mode: engine.activeCount(),
        arena: { width: engine.width, height: engine.height },
        constants: { ARENA, TANK, BULLET, WALL_THICKNESS },
      };
      context.__infoJson = JSON.stringify(info);
      try {
        const raw = startScript.runInContext(context, {
          timeout: STRATEGY.initTimeoutMs,
        });
        parseResult(raw);
      } catch (err) {
        if (err && err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
          throw taggedError(
            `策略 init 超时（>${STRATEGY.initTimeoutMs}ms）`,
            'STRATEGY_TIMEOUT',
          );
        }
        throw err;
      }
    },
    decide(engine, player) {
      callState.engine = engine;
      callState.player = player;
      context.__ctxJson = JSON.stringify(buildStrategyView(engine, player));
      let raw;
      try {
        raw = callScript.runInContext(context, {
          timeout: STRATEGY.timeoutMs,
        });
      } catch (err) {
        if (err && err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
          throw taggedError(
            `策略执行超时（>${STRATEGY.timeoutMs}ms）`,
            'STRATEGY_TIMEOUT',
          );
        }
        throw err;
      }
      return parseResult(raw);
    },
    getLogs() {
      try {
        return JSON.parse(logsScript.runInContext(context, { timeout: 20 }));
      } catch {
        return [];
      }
    },
  };

  return { ok: true, hash, bytes, name, controller };
}
