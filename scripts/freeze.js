#!/usr/bin/env node
// 策略冻结：生成或校验 strategies/manifest.sha256.json。
import path from 'node:path';
import { config } from '../src/config.js';
import {
  buildManifest,
  verifyManifest,
  readManifest,
  writeManifest,
} from '../src/strategy/manifest.js';
import { parseArgs } from './cli-utils.js';

const args = parseArgs();
const manifestFile = path.join(config.root, 'strategies', 'manifest.sha256.json');

if (args.check) {
  let manifest;
  try {
    manifest = readManifest(manifestFile);
  } catch (err) {
    console.error(`✗ 无法读取冻结清单：${err.message}`);
    console.error('  先运行 npm run freeze');
    process.exit(1);
  }
  const problems = verifyManifest(config.root, manifest);
  if (problems.length > 0) {
    console.error('✗ 策略已漂移：');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log('✓ 所有策略与冻结清单一致');
  process.exit(0);
}

const manifest = buildManifest(config.root);
const ids = Object.keys(manifest.strategies);
if (ids.length === 0) {
  console.error('✗ strategies/ 下没有 .js 策略文件');
  process.exit(1);
}
writeManifest(manifestFile, manifest);
console.log(`✓ 已冻结 ${ids.length} 个策略：${ids.join(', ')}`);
console.log(`  清单：${manifestFile}`);
console.log(`  时间：${manifest.frozenAt}`);
