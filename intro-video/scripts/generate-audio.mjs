import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sampleRate = 44100;
const duration = 60;
const samples = sampleRate * duration;
const left = new Float32Array(samples);
const right = new Float32Array(samples);
let noiseState = 0x12345678;

function noise() {
  noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
  return (noiseState / 4294967296) * 2 - 1;
}

function addTone(time, frequency, length, amplitude, pan = 0, type = 'sine') {
  const start = Math.floor(time * sampleRate);
  const count = Math.floor(length * sampleRate);
  for (let i = 0; i < count && start + i < samples; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.sin(Math.PI * Math.min(1, t / length)) * Math.exp(-t * 3 / length);
    const wave = type === 'noise' ? noise() : Math.sin(2 * Math.PI * frequency * t);
    const value = wave * envelope * amplitude;
    left[start + i] += value * (1 - Math.max(0, pan)) * 0.7;
    right[start + i] += value * (1 + Math.min(0, pan)) * 0.7;
  }
}

// 112 BPM 的克制电子背景：和声垫底、短 bass、轻 kick 与 hat。
const chords = [
  [110, 164.81, 220, 261.63],
  [87.31, 130.81, 174.61, 220],
  [98, 146.83, 196, 246.94],
  [98, 146.83, 196, 293.66],
];
const beat = 60 / 112;
for (let i = 0; i < samples; i += 1) {
  const t = i / sampleRate;
  const chord = chords[Math.floor(t / 4) % chords.length];
  const pad = chord.reduce((sum, f, index) => sum + Math.sin(2 * Math.PI * f * t + index * 0.4), 0) / 4;
  const beatPhase = t % beat;
  const bassFrequency = chord[0] / 2;
  const bass = Math.sin(2 * Math.PI * bassFrequency * t) * Math.exp(-beatPhase * 7);
  const kick = Math.sin(2 * Math.PI * (52 * beatPhase + 2.5 * Math.exp(-beatPhase * 24))) * Math.exp(-beatPhase * 20);
  const hatPhase = t % (beat / 2);
  const hat = noise() * Math.exp(-hatPhase * 85);
  const sectionGain = t < 5 ? 0.65 : t >= 21 && t < 41 ? 0.72 : 1;
  const fade = Math.min(1, t / 1.5, (duration - t) / 2);
  const value = (pad * 0.14 + bass * 0.07 + kick * 0.1 + hat * 0.018) * sectionGain * Math.max(0, fade);
  left[i] = value;
  right[i] = value;
}

// 转场提示音。
for (const time of [0.3, 5, 12, 21, 41, 49, 55]) {
  addTone(time, 660, 0.32, 0.12, -0.15);
  addTone(time + 0.08, 990, 0.4, 0.08, 0.15);
}

async function addBattleAudio(filename, offset) {
  const replay = JSON.parse(await readFile(path.resolve(here, '../src/data', filename), 'utf8'));
  for (const shot of replay.shots) {
    const pan = Math.max(-0.75, Math.min(0.75, shot.x / 1280 * 1.5 - 0.75));
    const start = Math.floor((offset + shot.time) * sampleRate);
    const count = Math.floor(0.1 * sampleRate);
    for (let i = 0; i < count && start + i < samples; i += 1) {
      const t = i / sampleRate;
      const value = Math.sin(2 * Math.PI * (720 * t - 1700 * t * t)) * Math.exp(-t * 35) * 0.24;
      left[start + i] += value * (1 - Math.max(0, pan));
      right[start + i] += value * (1 + Math.min(0, pan));
    }
  }
  for (const event of replay.events.filter((item) => item.type === 'kill')) {
    const start = Math.floor((offset + event.time) * sampleRate);
    const count = Math.floor(0.48 * sampleRate);
    for (let i = 0; i < count && start + i < samples; i += 1) {
      const t = i / sampleRate;
      const value = (noise() * 0.22 + Math.sin(2 * Math.PI * 72 * t) * 0.2) * Math.exp(-t * 9);
      left[start + i] += value;
      right[start + i] += value;
    }
  }
}

await addBattleAudio('open-replay.json', 21);
await addBattleAudio('maze-replay.json', 31);

let peak = 0;
for (let i = 0; i < samples; i += 1) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
const gain = Math.min(1, 0.88 / Math.max(peak, 0.001));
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
for (let i = 0; i < samples; i += 1) {
  buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i] * gain)) * 32767), 44 + i * 4);
  buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i] * gain)) * 32767), 46 + i * 4);
}
await writeFile(path.resolve(here, '../public/soundtrack.wav'), buffer);
console.log(`已生成代码合成音轨：${duration}s，peak=${(peak * gain).toFixed(2)}`);
