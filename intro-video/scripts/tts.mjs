// 火山引擎（豆包语音）逐句合成解说词，生成 public/vo/*.wav 与 src/data/timeline.json。
//
// 鉴权（二选一，写在 intro-video/.env 或环境变量里）：
//   新版控制台 API Key： VOLC_TTS_API_KEY=...            （默认走 v3，资源 seed-tts-2.0）
//   旧版控制台：        VOLC_TTS_APP_ID=... VOLC_TTS_ACCESS_KEY=...（走 v1）
// 可选：VOLC_TTS_RESOURCE_ID / VOLC_TTS_SPEAKER / VOLC_TTS_SPEED / VOLC_TTS_ENDPOINT
//
// 用法：
//   node scripts/tts.mjs            # 合成所有句子（已缓存的句子会跳过）并写入 timeline.json
//   node scripts/tts.mjs --dry      # 不调用接口，用估算时长生成 timeline.json（预览画面用）
//   node scripts/tts.mjs --force    # 忽略缓存重新合成
//   node scripts/tts.mjs --test "一句话"   # 只测试接口与音色
import {readFile, writeFile, mkdir, stat, unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {NARRATION, VOICE} from '../src/vo/script.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const publicDir = path.join(projectRoot, 'public');
const voDir = path.join(publicDir, 'vo');
const dataDir = path.join(projectRoot, 'src/data');
const cacheFile = path.join(dataDir, 'voice-cache.json');
const timelineFile = path.join(dataDir, 'timeline.json');
const FPS = 30;
const AUDIO_EXT = (process.env.VOLC_TTS_FORMAT || 'pcm') === 'mp3' && process.env.VOLC_TTS_API_KEY ? 'mp3' : 'wav';

async function loadDotEnv() {
  try {
    const content = await readFile(path.join(projectRoot, '.env'), 'utf8');
    for (const raw of content.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const index = line.indexOf('=');
      if (index < 0) continue;
      const key = line.slice(0, index).trim();
      let value = line.slice(index + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

await loadDotEnv();
const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry');
const force = args.has('--force');
const testIndex = process.argv.indexOf('--test');
const testText = testIndex >= 0 ? process.argv[testIndex + 1] : null;

const CONFIG = {
  apiKey: process.env.VOLC_TTS_API_KEY || '',
  appId: process.env.VOLC_TTS_APP_ID || '',
  accessKey: process.env.VOLC_TTS_ACCESS_KEY || '',
  endpoint: process.env.VOLC_TTS_ENDPOINT || 'https://openspeech.bytedance.com/api/v3/tts/unidirectional',
  resourceId: process.env.VOLC_TTS_RESOURCE_ID || VOICE.resourceId,
  speaker: process.env.VOLC_TTS_SPEAKER || VOICE.speaker,
  speed: Number(process.env.VOLC_TTS_SPEED || VOICE.speedRatio),
  sampleRate: VOICE.sampleRate,
  format: process.env.VOLC_TTS_FORMAT || 'pcm', // pcm（默认，时长精确）或 mp3（需 ffprobe）
  uid: 'tank-intro-video',
};
const useV3 = Boolean(CONFIG.apiKey);
if (!useV3 && !(CONFIG.appId && CONFIG.accessKey)) {
  if (!dryRun) {
    console.error('缺少鉴权信息：请在 intro-video/.env 里设置 VOLC_TTS_API_KEY，或 VOLC_TTS_APP_ID + VOLC_TTS_ACCESS_KEY。');
    process.exit(1);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 逐段解析服务端返回的 JSON（可能是换行分隔，也可能是直接拼接）。
function parseJsonStream(text) {
  const items = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          items.push(JSON.parse(text.slice(start, i + 1)));
        } catch {
          // 忽略无法解析的片段
        }
        start = -1;
      }
    }
  }
  return items;
}

async function requestWithRetry(fn, label) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        console.warn(`${label} 第 ${attempt} 次失败：${error.message}，重试…`);
        await sleep(800 * attempt);
      }
    }
  }
  throw lastError;
}

function v3Hint(status, body) {
  const text = body.slice(0, 400);
  if (/speaker|voice/i.test(text)) return `音色 ${CONFIG.speaker} 不可用，请检查 VOLC_TTS_SPEAKER 与资源 ${CONFIG.resourceId} 是否匹配。`;
  if (status === 401 || status === 403 || /auth|key|token/i.test(text)) return '鉴权失败：请检查 API Key 是否正确、是否已开通语音合成服务。';
  if (/resource/i.test(text)) return `资源 ${CONFIG.resourceId} 不可用：2.0 音色需 seed-tts-2.0，1.0 音色需 seed-tts-1.0。`;
  return `HTTP ${status}：${text}`;
}

async function synthesizeV3(text) {
  return requestWithRetry(async () => {
    const response = await fetch(CONFIG.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': CONFIG.apiKey,
        'X-Api-Resource-Id': CONFIG.resourceId,
        'X-Api-Request-Id': crypto.randomUUID(),
      },
      body: JSON.stringify({
        user: {uid: CONFIG.uid},
        req_params: {
          text,
          speaker: CONFIG.speaker,
          audio_params: {
            format: CONFIG.format,
            sample_rate: CONFIG.sampleRate,
            ...(CONFIG.speed !== 1 ? {speech_rate: Math.round((CONFIG.speed - 1) * 100)} : {}),
          },
        },
      }),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(v3Hint(response.status, body));
    const items = parseJsonStream(body);
    const failure = items.find((item) => item.code !== undefined && item.code !== 0 && item.code !== 20000000);
    if (failure) throw new Error(`接口返回 code=${failure.code} ${failure.message ?? ''} ${v3Hint(response.status, body)}`);
    const chunks = items.filter((item) => item.data).map((item) => Buffer.from(item.data, 'base64'));
    const audio = Buffer.concat(chunks);
    if (audio.length < CONFIG.sampleRate * 0.2) throw new Error('返回音频为空：请检查音色与资源 ID 是否匹配');
    if (CONFIG.format === 'mp3') {
      await mkdir(voDir, {recursive: true});
      const file = path.join(voDir, 'probe.mp3');
      await writeFile(file, audio);
      const duration = await mp3Duration(file);
      return {pcm: null, mp3: audio, duration};
    }
    return {pcm: audio, mp3: null, duration: audio.length / 2 / CONFIG.sampleRate};
  }, 'v3');
}

// mp3 兜底路径需要 ffprobe 取时长（macOS 可用 brew install ffmpeg）。
function mp3Duration(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], (error, stdout) => {
      if (error) return reject(new Error('mp3 时长解析失败，需要 ffprobe；或改用 VOLC_TTS_FORMAT=pcm'));
      resolve(Number.parseFloat(stdout.trim()));
    });
  });
}

async function synthesizeV1(text) {
  return requestWithRetry(async () => {
    const response = await fetch('https://openspeech.bytedance.com/api/v1/tts', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: `Bearer;${CONFIG.accessKey}`},
      body: JSON.stringify({
        app: {appid: CONFIG.appId, token: CONFIG.accessKey, cluster: 'volcano_tts'},
        user: {uid: CONFIG.uid},
        audio: {voice_type: CONFIG.speaker, encoding: 'wav', rate: CONFIG.sampleRate, speed_ratio: CONFIG.speed},
        request: {reqid: crypto.randomUUID(), text, text_type: 'plain', operation: 'query'},
      }),
    });
    const json = await response.json();
    if (json.code !== 3000) throw new Error(`接口返回 code=${json.code} ${json.message}`);
    const pcm = wavToPcm(Buffer.from(json.data, 'base64'), CONFIG.sampleRate);
    return {pcm, mp3: null, duration: pcm.length / 2 / CONFIG.sampleRate};
  }, 'v1');
}

// 从 WAV 中取出 16bit 单声道 PCM；采样率不符时直接报错而不是错误播放。
function wavToPcm(wav, sampleRate) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF') throw new Error('返回数据不是 WAV');
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      const channels = wav.readUInt16LE(offset + 10);
      const rate = wav.readUInt32LE(offset + 12);
      const bits = wav.readUInt16LE(offset + 22);
      if (channels !== 1 || bits !== 16 || rate !== sampleRate) {
        throw new Error(`WAV 格式不符：${rate}Hz ${bits}bit ${channels}ch`);
      }
    }
    if (id === 'data') return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV 中没有 data 块');
}

function pcmToWav(pcm, sampleRate) {
  const buffer = Buffer.alloc(44 + pcm.length);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + pcm.length, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(pcm.length, 40);
  pcm.copy(buffer, 44);
  return buffer;
}

// 去掉首尾静音（保留 80ms / 200ms 呼吸空间），让字幕与开口对齐。
function trimSilence(pcm, sampleRate) {
  const threshold = 600; // 约 -35 dBFS
  const samples = pcm.length / 2;
  let start = 0;
  let end = samples;
  while (start < samples && Math.abs(pcm.readInt16LE(start * 2)) < threshold) start += 1;
  while (end > start && Math.abs(pcm.readInt16LE((end - 1) * 2)) < threshold) end -= 1;
  if (start >= samples) return pcm;
  const head = Math.max(0, start - Math.round(sampleRate * 0.08));
  const tail = Math.min(samples, end + Math.round(sampleRate * 0.2));
  return pcm.subarray(head * 2, tail * 2);
}

function estimateDuration(text) {
  const pauseMarks = (text.match(/[，。；：、！？]/g) ?? []).length;
  const letters = (text.match(/[A-Za-z0-9]/g) ?? []).length;
  const chars = [...text].length - pauseMarks - letters;
  return (chars * 0.215 + letters * 0.075 + pauseMarks * 0.16 + 0.35) / CONFIG.speed;
}

function hashOf(text) {
  return crypto.createHash('sha256').update(`${text}|${CONFIG.speaker}|${CONFIG.speed}|${CONFIG.sampleRate}|${useV3 ? CONFIG.resourceId : 'v1'}`).digest('hex').slice(0, 16);
}

async function loadCache() {
  try {
    return JSON.parse(await readFile(cacheFile, 'utf8'));
  } catch {
    return {};
  }
}

function captionChunks(line) {
  const total = line.captions.reduce((sum, text) => sum + captionWeight(text), 0);
  return line.captions.map((text) => ({text, weight: captionWeight(text) / total}));
}

function captionWeight(text) {
  const pauseMarks = (text.match(/[，。；：、！？]/g) ?? []).length;
  return Math.max(1, [...text].length - pauseMarks) + pauseMarks * 0.7;
}

export function buildTimeline(durations, {estimated}) {
  const scenes = [];
  let cursor = 0;
  for (const line of NARRATION) {
    const voiceDuration = durations[line.id];
    const from = cursor;
    const voiceStart = from + line.leadIn;
    const duration = line.leadIn + voiceDuration + line.tail;
    const chunks = captionChunks(line);
    let offset = 0;
    const captions = chunks.map((chunk) => {
      const start = voiceStart + offset * voiceDuration;
      offset += chunk.weight;
      return {text: chunk.text, start: Number(start.toFixed(3)), end: Number((voiceStart + offset * voiceDuration).toFixed(3))};
    });
    scenes.push({
      id: line.id,
      scene: line.scene,
      from: Number(from.toFixed(3)),
      duration: Number(duration.toFixed(3)),
      leadIn: line.leadIn,
      tail: line.tail,
      voiceStart: Number(voiceStart.toFixed(3)),
      voiceDuration: Number(voiceDuration.toFixed(3)),
      voiceEnd: Number((voiceStart + voiceDuration).toFixed(3)),
      audio: `vo/${line.id}.${AUDIO_EXT}`,
      text: line.text,
      captions,
    });
    cursor += duration;
  }
  const totalSeconds = Number(cursor.toFixed(3));
  return {
    fps: FPS,
    estimated: Boolean(estimated),
    voice: {speaker: CONFIG.speaker, resourceId: useV3 ? CONFIG.resourceId : 'volcano_tts', speed: CONFIG.speed},
    totalSeconds,
    totalFrames: Math.round(totalSeconds * FPS),
    scenes,
  };
}

async function main() {
  await mkdir(voDir, {recursive: true});
  await mkdir(dataDir, {recursive: true});
  const cache = force ? {} : await loadCache();

  const ext = useV3 && CONFIG.format === 'mp3' ? 'mp3' : 'wav';

  // 统一产出：WAV（pcm 路径，去首尾静音）或 MP3（原样保存，用 ffprobe 取时长）。
  async function renderLine(text) {
    const result = useV3 ? await synthesizeV3(text) : await synthesizeV1(text);
    if (result.mp3) return {bytes: result.mp3, duration: result.duration, ext: 'mp3'};
    const trimmed = trimSilence(result.pcm, CONFIG.sampleRate);
    return {bytes: pcmToWav(trimmed, CONFIG.sampleRate), duration: trimmed.length / 2 / CONFIG.sampleRate, ext: 'wav'};
  }

  if (testText) {
    const result = await renderLine(testText);
    const testFile = path.join(voDir, `test.${result.ext}`);
    await writeFile(testFile, result.bytes);
    console.log(`接口正常：${result.duration.toFixed(2)}s，${CONFIG.speaker}，资源 ${CONFIG.resourceId}，已写入 ${path.relative(projectRoot, testFile)}`);
    return;
  }

  const durations = {};
  let synthesized = 0;
  for (const line of NARRATION) {
    const hash = hashOf(line.text);
    const file = path.join(voDir, `${line.id}.${ext}`);
    const cached = cache[line.id];
    let reused = false;
    if (!dryRun && cached && cached.hash === hash && cached.ext === ext) {
      try {
        await stat(file);
        durations[line.id] = cached.duration;
        reused = true;
      } catch {
        // 文件丢失，重新合成
      }
    }
    if (!reused) {
      if (dryRun) {
        durations[line.id] = Number(estimateDuration(line.text).toFixed(3));
      } else {
        const result = await renderLine(line.text);
        await writeFile(file, result.bytes);
        // 换格式时清掉旧文件，避免 public/vo 里残留
        const stale = path.join(voDir, `${line.id}.${ext === 'wav' ? 'mp3' : 'wav'}`);
        await unlink(stale).catch(() => {});
        durations[line.id] = Number(result.duration.toFixed(3));
        cache[line.id] = {hash, ext, duration: durations[line.id], chars: [...line.text].length};
        synthesized += 1;
        console.log(`✓ ${line.id.padEnd(13)} ${durations[line.id].toFixed(2)}s  ${line.text.slice(0, 24)}…`);
      }
    }
    if (reused) console.log(`· ${line.id.padEnd(13)} ${durations[line.id].toFixed(2)}s  （缓存）`);
  }

  const timeline = buildTimeline(durations, {estimated: dryRun});
  await writeFile(timelineFile, JSON.stringify(timeline, null, 2));
  if (!dryRun) await writeFile(cacheFile, JSON.stringify(cache, null, 2));
  const totalSpeech = Object.values(durations).reduce((sum, value) => sum + value, 0);
  console.log(`${dryRun ? '估算' : '配音'}完成：新合成 ${synthesized} 句，语音 ${totalSpeech.toFixed(1)}s，成片 ${timeline.totalSeconds.toFixed(1)}s（${timeline.totalFrames} 帧 @${FPS}fps）${dryRun ? '—— 预览用估算时间线' : ''}`);
}

await main();
