// 配音版的配乐与音效：时长跟随 timeline.json；人声出现时自动压低音乐（闪避）；
// 对战音效按回放在场景中的实际偏移对齐。输出 public/soundtrack-vo.wav。
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {replayOffset} from '../src/vo/replay-timing.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const timeline = JSON.parse(await readFile(path.join(projectRoot, 'src/data/timeline.json'), 'utf8'));
const openReplay = JSON.parse(await readFile(path.join(projectRoot, 'src/data/open-replay.json'), 'utf8'));
const mazeReplay = JSON.parse(await readFile(path.join(projectRoot, 'src/data/maze-replay.json'), 'utf8'));

const sampleRate = 44100;
const duration = timeline.totalSeconds;
const samples = Math.ceil(sampleRate * duration);
const music = new Float32Array(samples);
const sfx = new Float32Array(samples);
const voiceEnv = new Float32Array(samples);
let noiseState = 0x12345678;

function noise() {
  noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
  return (noiseState / 4294967296) * 2 - 1;
}

// 人声活动包络：配音前后各留 0.25s 的淡入淡出，避免音乐「跳」出来。
for (const scene of timeline.scenes) {
  const start = scene.voiceStart;
  const end = scene.voiceEnd;
  const a = Math.max(0, Math.floor((start - 0.25) * sampleRate));
  const b = Math.min(samples, Math.floor((end + 0.25) * sampleRate));
  for (let i = a; i < b; i += 1) {
    const t = i / sampleRate;
    const fadeIn = Math.min(1, (t - (start - 0.25)) / 0.25);
    const fadeOut = Math.min(1, ((end + 0.25) - t) / 0.25);
    voiceEnv[i] = Math.max(voiceEnv[i], Math.max(0, Math.min(fadeIn, fadeOut)));
  }
}

const battleStart = (timeline.scenes.find((scene) => scene.id === 'battle-open')?.from ?? 0) - 0.4;
const chordSets = [
  [110.00, 164.81, 220.00, 261.63], // Am
  [87.31, 130.81, 174.61, 220.00], // F
  [130.81, 164.81, 196.00, 246.94], // C
  [98.00, 146.83, 196.00, 293.66], // G
];
const bpm = 100;
const beat = 60 / bpm;
const bar = beat * 4;

for (let i = 0; i < samples; i += 1) {
  const t = i / sampleRate;
  const barIndex = Math.floor(t / bar);
  const chord = chordSets[barIndex % chordSets.length];
  const inBar = t % bar;

  // 和声垫：每小节淡入淡出
  const padEnv = Math.min(1, inBar / 0.5, (bar - inBar) / 0.6);
  const pad = chord.reduce((sum, f, index) => sum + Math.sin(2 * Math.PI * f * t + index * 0.6) * (index === 0 ? 0.6 : 0.4), 0) / 2.2;

  // 低音：第 1、3 拍
  const bassPhase = inBar % (beat * 2);
  const bass = Math.sin(2 * Math.PI * (chord[0] / 2) * t) * Math.exp(-bassPhase * 6);

  // 拨弦琶音：八分音符，对战段落后进入
  const eighth = inBar % (beat / 2);
  const noteIndex = Math.floor(inBar / (beat / 2)) % 4;
  const pluckFreq = chord[noteIndex] * 2;
  const pluck = t >= battleStart ? Math.sin(2 * Math.PI * pluckFreq * t) * Math.exp(-eighth * 22) * 0.5 : 0;

  // 轻鼓：对战段落开始后
  const beatPhase = inBar % beat;
  const kick = t >= battleStart ? Math.sin(2 * Math.PI * (48 * beatPhase + 2.2 * Math.exp(-beatPhase * 26))) * Math.exp(-beatPhase * 18) * (beatPhase < beat && Math.floor(inBar / beat) % 2 === 0 ? 1 : 0) : 0;
  const hatPhase = inBar % beat;
  const hat = t >= battleStart ? noise() * Math.exp(-(hatPhase - beat / 2 > 0 ? hatPhase - beat / 2 : 0) * 90) * (hatPhase > beat / 2 ? 0.5 : 0) : 0;

  const sectionGain = t < battleStart ? 0.85 : 1;
  const fade = Math.min(1, t / 1.2, Math.max(0, duration - t) / 2.5);
  const duck = 1 - 0.58 * voiceEnv[i];
  music[i] = (pad * 0.16 + bass * 0.07 + pluck * 0.045 + kick * 0.12 + hat * 0.02) * sectionGain * fade * duck;
}

function addTone(time, frequency, length, amplitude, type = 'sine') {
  const start = Math.floor(time * sampleRate);
  const count = Math.floor(length * sampleRate);
  for (let i = 0; i < count && start + i < samples; i += 1) {
    if (start + i < 0) continue;
    const t = i / sampleRate;
    const envelope = Math.sin(Math.PI * Math.min(1, t / length)) * Math.exp(-t * 3 / length);
    const wave = type === 'noise' ? noise() : Math.sin(2 * Math.PI * frequency * t);
    sfx[start + i] += wave * envelope * amplitude;
  }
}

// 场景切换提示音（轻）。
for (const scene of timeline.scenes) {
  if (scene.from <= 0) continue;
  addTone(scene.from - 0.05, 660, 0.3, 0.07);
  addTone(scene.from + 0.04, 990, 0.36, 0.045);
}

// 对战音效：按场景中的回放偏移对齐。
function addBattleAudio(replay, sceneId) {
  const scene = timeline.scenes.find((item) => item.id === sceneId);
  if (!scene) return;
  const offset = scene.from + replayOffset(replay, scene.duration);
  for (const shot of replay.shots) {
    const time = offset + shot.time;
    if (time > duration) continue;
    const pan = Math.max(-0.7, Math.min(0.7, (shot.x / 1280) * 1.4 - 0.7));
    const start = Math.floor(time * sampleRate);
    const count = Math.floor(0.1 * sampleRate);
    for (let i = 0; i < count && start + i < samples; i += 1) {
      const t = i / sampleRate;
      const value = Math.sin(2 * Math.PI * (720 * t - 1700 * t * t)) * Math.exp(-t * 35) * 0.2;
      sfx[start + i] += value;
    }
  }
  for (const event of replay.events.filter((item) => item.type === 'kill')) {
    const time = offset + event.time;
    if (time > duration) continue;
    const start = Math.floor(time * sampleRate);
    const count = Math.floor(0.5 * sampleRate);
    for (let i = 0; i < count && start + i < samples; i += 1) {
      const t = i / sampleRate;
      const value = (noise() * 0.2 + Math.sin(2 * Math.PI * 70 * t) * 0.18) * Math.exp(-t * 9);
      sfx[start + i] += value;
    }
  }
}
addBattleAudio(openReplay, 'battle-open');
addBattleAudio(mazeReplay, 'battle-maze');

// 混音：音乐 + 音效（音效在人声下也稍作让位），导出 16bit 立体声 WAV。
const buffer = Buffer.alloc(44 + samples * 4);
buffer.write('RIFF', 0);
buffer.writeUInt32LE(36 + samples * 4, 4);
buffer.write('WAVEfmt ', 8);
buffer.writeUInt32LE(16, 16);
buffer.writeUInt16LE(1, 20);
buffer.writeUInt16LE(2, 22);
buffer.writeUInt32LE(sampleRate, 24);
buffer.writeUInt32LE(sampleRate * 4, 28);
buffer.writeUInt16LE(4, 32);
buffer.writeUInt16LE(16, 34);
buffer.write('data', 36);
buffer.writeUInt32LE(samples * 4, 40);

let peak = 0;
const mixed = new Float32Array(samples);
for (let i = 0; i < samples; i += 1) {
  mixed[i] = music[i] + sfx[i] * (1 - 0.35 * voiceEnv[i]);
  peak = Math.max(peak, Math.abs(mixed[i]));
}
const gain = Math.min(3, 0.82 / Math.max(peak, 0.001));
for (let i = 0; i < samples; i += 1) {
  const value = Math.round(Math.max(-1, Math.min(1, mixed[i] * gain)) * 32767);
  buffer.writeInt16LE(value, 44 + i * 4);
  buffer.writeInt16LE(value, 46 + i * 4);
}
await writeFile(path.join(projectRoot, 'public/soundtrack-vo.wav'), buffer);
console.log(`已生成配音版配乐：${duration.toFixed(1)}s，闪避 ${timeline.scenes.length} 段人声，peak=${(peak * gain).toFixed(2)}`);
