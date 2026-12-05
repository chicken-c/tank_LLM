// 游戏服务器：加载策略、跑权威模拟、通过 SSE 推送观战快照。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { DT, MAP_LABELS, TICK_HZ } from './game/constants.js';
import { GameEngine } from './game/engine.js';
import { createHumanSeats } from './human-seats.js';
import { listStrategyFiles, loadStrategyFile } from './strategy/loader.js';
import { buildSpectatorSnapshot } from './views.js';

// ---------- 对局日志 ----------

let logStream = null;
try {
  fs.mkdirSync(config.logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logFile = path.join(config.logDir, `match-${stamp}.jsonl`);
  logStream = fs.createWriteStream(logFile, { flags: 'a' });
  console.log(`[log] 对局事件写入 ${logFile}`);
} catch (err) {
  console.warn('[log] 无法创建日志文件：', err.message);
}

// ---------- 引擎 ----------

// 席位默认不限制：策略文件全部入场，LAIKA_SEATS 计入容量，并为浏览器玩家预留 HUMAN_SEATS。
const files = listStrategyFiles(config.strategyRoster, config.root);
const capacity =
  config.maxPlayers > 0
    ? Math.max(2, config.maxPlayers)
    : Math.max(2, files.length + config.laikaSeats + config.humanSeats);

const engine = new GameEngine({
  seed: config.mapSeed,
  mapStyle: config.mapStyle,
  maxPlayers: capacity,
  scoreToWin: config.scoreToWin,
  roundSeconds: config.roundSeconds,
  autoStart: config.autoStart,
  onEvent(event) {
    if (!logStream) return;
    const line = JSON.stringify({
      ...event,
      round: engine.round,
      phase: engine.phase,
    });
    logStream.write(`${line}\n`);
  },
});
console.log(
  `[strategy] 席位上限 ${capacity}${config.maxPlayers > 0 ? '（MAX_PLAYERS）' : '（自动）'}，其中人类席位 ${config.humanSeats}`,
);

// ---------- 人类席位 ----------

const humans = createHumanSeats(engine);

// ---------- 加载策略名单 ----------

const roster = [];
for (const file of files) {
  if (engine.activeCount() >= capacity) {
    console.warn(`[strategy] 席位已满（${capacity}），跳过 ${path.basename(file)}`);
    continue;
  }
  const result = loadStrategyFile({
    file,
    seed: `${config.mapSeed}#${path.basename(file)}`,
  });
  if (!result.ok) {
    console.warn(`[strategy] ${path.basename(file)}：${result.error}`);
    engine.pushEvent(
      'system',
      `策略加载失败：${path.basename(file)}：${result.error}`,
    );
    continue;
  }
  const joined = engine.join({
    name: result.name,
    strategy: result.controller,
  });
  if (!joined.ok) {
    console.warn(`[strategy] ${result.name}：${joined.error}`);
    engine.pushEvent('system', `策略加入失败：${result.name}：${joined.error}`);
    continue;
  }
  roster.push({ name: result.name, hash: result.hash, file });
  console.log(
    `[strategy] ${result.name.padEnd(12)} ${result.hash.slice(0, 8)}  ${path.basename(file)}`,
  );
}

if (config.laikaSeats > 0) {
  const added = engine.addBots(config.laikaSeats);
  console.log(`[laika] 加入 ${added.added} 个内置机器人`);
}
if (engine.activeCount() < 2) {
  console.warn(
    '[strategy] 参赛者不足 2 个：在 strategies/ 放两个策略，或使用 LAIKA_SEATS=1 npm start',
  );
}

// ---------- SSE ----------

const sseClients = new Set();

function snapshot(options) {
  return { ...buildSpectatorSnapshot(engine, options), humanSeats: config.humanSeats };
}

function broadcast() {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function handleEvents(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1000\n\n');
  res.write(
    `data: ${JSON.stringify(snapshot({ includeMap: true }))}\n\n`,
  );

  sseClients.add(res);
  const pingTimer = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      // 连接已断开，close 事件会清理
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(pingTimer);
    sseClients.delete(res);
  });
}

// ---------- 固定步长循环 ----------

let lastTime = Date.now();
let accumulator = 0;
const MAX_STEPS = 8;
const BROADCAST_EVERY_TICKS = 2; // 60Hz 模拟，30Hz 快照
let ticks = 0;

setInterval(() => {
  const now = Date.now();
  let delta = (now - lastTime) / 1000;
  lastTime = now;
  if (!Number.isFinite(delta) || delta < 0) delta = 0;
  delta = Math.min(delta, 1);
  accumulator += delta;

  let steps = 0;
  while (accumulator >= DT && steps < MAX_STEPS) {
    engine.tick(DT, now);
    accumulator -= DT;
    steps += 1;
  }
  if (steps === MAX_STEPS) accumulator = Math.min(accumulator, DT);

  ticks += 1;
  if (ticks % BROADCAST_EVERY_TICKS === 0) broadcast();
}, 1000 / TICK_HZ);

// ---------- HTTP 工具 ----------

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

// ---------- 静态文件 ----------

const PUBLIC_DIR = path.join(config.root, 'public');
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/render.js', ['render.js', 'text/javascript; charset=utf-8']],
  ['/sound.js', ['sound.js', 'text/javascript; charset=utf-8']],
]);

function serveStatic(res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return false;
  const [file, type] = entry;
  fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
  return true;
}

// ---------- 路由 ----------

async function handleApi(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/start') {
    const result = engine.start();
    return sendJson(res, result.ok ? 200 : 409, result);
  }

  if (req.method === 'POST' && pathname === '/api/pause') {
    const body = await readJson(req);
    const paused = engine.pause(body.paused);
    return sendJson(res, 200, { ok: true, paused });
  }

  if (req.method === 'POST' && pathname === '/api/reset') {
    return sendJson(res, 200, engine.reset());
  }

  // 人类席位：加入时重置对局，新坦克从下一回合开始参战
  if (req.method === 'POST' && pathname === '/api/join') {
    const body = await readJson(req);
    const result = humans.join(body.name, { reset: true });
    return sendJson(res, result.ok ? 200 : result.status ?? 400, result);
  }

  if (req.method === 'POST' && pathname === '/api/attach') {
    const body = await readJson(req);
    const result = humans.attach(body.token);
    return sendJson(res, result.ok ? 200 : result.status ?? 400, result);
  }

  if (req.method === 'POST' && pathname === '/api/input') {
    const body = await readJson(req);
    const result = humans.input(body.token, body.keys);
    return sendJson(res, result.ok ? 200 : result.status ?? 400, result);
  }

  if (req.method === 'POST' && pathname === '/api/leave') {
    const body = await readJson(req);
    const result = humans.leave(body.token);
    return sendJson(res, result.ok ? 200 : result.status ?? 400, result);
  }

  return sendJson(res, 404, { ok: false, error: '未知接口' });
}

const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && pathname === '/events') {
      return handleEvents(req, res);
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname);
    }

    if (req.method === 'GET' && serveStatic(res, pathname)) {
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    const status = /JSON|请求体/.test(err.message) ? 400 : 500;
    if (!res.headersSent) sendJson(res, status, { ok: false, error: err.message });
    else res.end();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${config.port} 已被占用，请设置 PORT 换一个端口。`);
  } else {
    console.error('服务器启动失败：', err);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log('');
  console.log('  大模型坦克大战 · 策略竞技场');
  console.log(`  观战页面  http://${shown}:${config.port}`);
  console.log(`  参赛者    ${engine.activeCount()} 人（${TICK_HZ}Hz 决策）`);
  if (config.humanSeats > 0) console.log('  人类席位  点击页面「加入战斗」用键盘操控坦克');
  console.log(`  规则      先到 ${config.scoreToWin} 分获胜，单回合 ${config.roundSeconds}s`);
  console.log(`  地图      ${MAP_LABELS[config.mapStyle] ?? config.mapStyle}`);
  console.log('');
});

function shutdown() {
  console.log('\n正在关闭服务器…');
  for (const res of sseClients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  sseClients.clear();
  if (logStream) logStream.end();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
