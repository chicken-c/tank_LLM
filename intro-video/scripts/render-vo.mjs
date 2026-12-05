// 渲染配音版成片：自动寻找本机 Chrome/Chromium，避免 Remotion 重复下载浏览器。
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const candidates = [
  process.env.REMOTION_BROWSER,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browser = candidates.find((candidate) => existsSync(candidate));
const output = process.argv[2] || path.join(projectRoot, 'out/tank-intro-vo.mp4');
const codec = process.env.VO_CODEC || 'h264';

const args = [
  'remotion', 'render', 'src/index-vo.jsx', 'TankIntroVO', output,
  '--codec', codec, '--crf', codec === 'h264' ? '18' : '23', '--pixel-format', 'yuv420p',
  ...(browser ? ['--browser-executable', browser] : []),
  ...(process.env.VO_FRAMES ? ['--frames', process.env.VO_FRAMES] : []),
];
console.log(`> npx ${args.join(' ')}`);
const child = spawn('npx', args, {cwd: projectRoot, stdio: 'inherit'});
child.on('exit', (code) => process.exit(code ?? 1));
