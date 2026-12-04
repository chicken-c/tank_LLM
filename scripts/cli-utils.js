// CLI 共用工具：参数解析、路径解析、策略加载。
import path from 'node:path';
import { config } from '../src/config.js';
import { loadStrategyFile } from '../src/strategy/loader.js';

export function parseArgs(argv = process.argv.slice(2)) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

export function resolveFromRoot(value) {
  const text = String(value);
  return path.isAbsolute(text) ? text : path.resolve(config.root, text);
}

export function loadStrategyEntries(files) {
  const entries = [];
  for (const file of files) {
    const loaded = loadStrategyFile({
      file,
      seed: `cli#${path.basename(file)}`,
    });
    if (!loaded.ok) {
      entries.push({ ok: false, file, error: loaded.error });
      continue;
    }
    entries.push({
      ok: true,
      file,
      name: loaded.name,
      hash: loaded.hash,
      bytes: loaded.bytes,
      source: loaded.controller.source,
    });
  }
  return entries;
}

export function toParticipant(entry) {
  return {
    kind: 'strategy',
    name: entry.name,
    file: entry.file,
    source: entry.source,
    hash: entry.hash,
  };
}

export function pct(part, total) {
  if (!total) return '—';
  return `${((100 * part) / total).toFixed(1)}%`;
}

export function pad(value, width) {
  return String(value).padEnd(width);
}

export function lpad(value, width) {
  return String(value).padStart(width);
}

export function ms(value) {
  return Number(value || 0).toFixed(3);
}
