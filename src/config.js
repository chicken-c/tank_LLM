// 配置加载：优先读取环境变量，其次读取项目根目录的 .env（不覆盖已有环境变量）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAP_STYLE } from './game/constants.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(path.join(root, '.env'));

function loadDotEnv(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function num(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(value.toLowerCase());
}

export const config = {
  root,
  port: num('PORT', 3000),
  host: process.env.HOST || '127.0.0.1',
  maxPlayers: Math.max(0, Math.floor(num('MAX_PLAYERS', 0))), // 0 = 自动（不限制）
  scoreToWin: Math.max(1, Math.floor(num('SCORE_TO_WIN', 5))),
  roundSeconds: Math.max(5, num('ROUND_SECONDS', 60)),
  autoStart: bool('AUTO_START', true),
  laikaSeats: Math.max(0, Math.floor(num('LAIKA_SEATS', 0))),
  // 为浏览器玩家预留的席位；0 = 纯观战（与 v1 一致）
  humanSeats: Math.max(0, Math.floor(num('HUMAN_SEATS', 1))),
  strategyRoster: (process.env.STRATEGY_ROSTER || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean),
  mapSeed: process.env.MAP_SEED || 'tank-trouble',
  // open | maze；未设置用默认风格，非法值回退默认
  mapStyle: ['open', 'maze'].includes(process.env.MAP_STYLE)
    ? process.env.MAP_STYLE
    : MAP_STYLE,
  logDir: process.env.LOG_DIR
    ? path.resolve(root, process.env.LOG_DIR)
    : path.join(root, 'logs'),
};

export default config;
