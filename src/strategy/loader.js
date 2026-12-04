// 策略文件加载：只做文件读取、大小校验，然后交给沙箱编译。
import fs from 'node:fs';
import path from 'node:path';
import { STRATEGY } from '../game/constants.js';
import { createStrategy } from './sandbox.js';

function resolveEntry(root, entry) {
  const text = String(entry).trim();
  if (!text) return null;
  if (path.isAbsolute(text)) return text;
  if (text.includes('/') || text.includes('\\') || /\.js$/i.test(text)) {
    return path.resolve(root, text);
  }
  return path.resolve(root, 'strategies', `${text}.js`);
}

/**
 * 解析 STRATEGY_ROSTER 或扫描 strategies/*.js。
 * @param {string[]} roster 逗号分隔后的条目；空数组表示扫描目录
 * @param {string} root 项目根目录
 */
export function listStrategyFiles(roster, root) {
  if (Array.isArray(roster) && roster.length > 0) {
    return roster.map((entry) => resolveEntry(root, entry)).filter(Boolean);
  }
  const dir = path.join(root, 'strategies');
  try {
    return fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.js'))
      .sort()
      .map((file) => path.join(dir, file));
  } catch {
    return [];
  }
}

/**
 * 读取并编译一个策略文件。
 * @param {{file: string, seed?: string, maxBytes?: number}} options
 */
export function loadStrategyFile({ file, seed, maxBytes = STRATEGY.maxBytes } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    return { ok: false, error: `读取失败：${err.message}`, file };
  }
  if (!stat.isFile()) return { ok: false, error: `不是文件：${file}`, file };
  if (stat.size > maxBytes) {
    return {
      ok: false,
      error: `策略文件过大（${stat.size} > ${maxBytes} 字节）：${file}`,
      file,
    };
  }

  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { ok: false, error: `读取失败：${err.message}`, file };
  }

  const result = createStrategy({ source, filename: file, seed });
  return { ...result, file };
}
