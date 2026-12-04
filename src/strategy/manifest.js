// 策略冻结清单：记录 strategies/*.js 的 sha256，用于发现验证后的改动。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function buildManifest(root) {
  const dir = path.join(root, 'strategies');
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((file) => file.endsWith('.js')).sort()
    : [];
  const strategies = {};
  for (const file of files) {
    const full = path.join(dir, file);
    const stat = fs.statSync(full);
    strategies[path.basename(file, '.js')] = {
      file: `strategies/${file}`,
      sha256: sha256File(full),
      bytes: stat.size,
    };
  }
  return {
    frozenAt: new Date().toISOString(),
    note: '策略冻结清单。验证后只允许修 bug，不允许提升策略性能；改动需重新验证并记录原因。',
    strategies,
  };
}

export function verifyManifest(root, manifest) {
  const problems = [];
  const expected = manifest && manifest.strategies ? manifest.strategies : {};
  for (const [id, meta] of Object.entries(expected)) {
    const full = path.resolve(root, meta.file);
    if (!fs.existsSync(full)) {
      problems.push(`${id}: 文件丢失`);
      continue;
    }
    const now = sha256File(full);
    if (now !== meta.sha256) {
      problems.push(
        `${id}: 已修改（${meta.sha256.slice(0, 12)} → ${now.slice(0, 12)}）`,
      );
    }
  }

  const dir = path.join(root, 'strategies');
  const current = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((file) => file.endsWith('.js')).sort()
    : [];
  const known = new Set(Object.keys(expected));
  for (const file of current) {
    const id = path.basename(file, '.js');
    if (!known.has(id)) problems.push(`${id}: 新增文件未冻结`);
  }
  return problems;
}

export function readManifest(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeManifest(file, manifest) {
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}
