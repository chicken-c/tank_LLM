// 音效：Web Audio 实时合成，无音频文件。偏好存 localStorage。
const STORE_KEY = 'tank.sound';

let ctx = null;
let master = null;
let noiseBuf = null;
let enabled = localStorage.getItem(STORE_KEY) === '1';

function ensureContext() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = 0.55;
  // 轻压缩，多人同时开火时不爆音
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 6;
  master.connect(comp).connect(ctx.destination);

  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return ctx;
}

function ready() {
  if (!enabled || document.hidden) return false;
  if (!ensureContext()) return false;
  if (ctx.state === 'suspended') ctx.resume();
  return ctx.state === 'running';
}

function output(pan) {
  if (!ctx.createStereoPanner) return master;
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan || 0));
  panner.connect(master);
  return panner;
}

function noise(dest, t, dur, type, from, to, gain) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(from, t);
  filter.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(filter).connect(g).connect(dest);
  src.start(t, Math.random() * 0.5, dur);
}

function tone(dest, t, dur, wave, from, to, gain) {
  const osc = ctx.createOscillator();
  osc.type = wave;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

/** 开火：短促下滑音 + 炮口气流。pan ∈ [-1, 1] */
export function playShot(pan = 0) {
  if (!ready()) return;
  const t = ctx.currentTime;
  const dest = output(pan * 0.6);
  const pitch = 1 + (Math.random() - 0.5) * 0.12;
  tone(dest, t, 0.11, 'triangle', 720 * pitch, 150, 0.32);
  noise(dest, t, 0.06, 'highpass', 2400, 900, 0.22);
}

/** 击毁：低频闷响 + 碎裂噪声 */
export function playBoom(pan = 0) {
  if (!ready()) return;
  const t = ctx.currentTime;
  const dest = output(pan * 0.6);
  tone(dest, t, 0.35, 'sine', 110, 38, 0.7);
  noise(dest, t, 0.55, 'lowpass', 1800, 90, 0.55);
}

export function isSoundOn() {
  return enabled;
}

export function setSound(on) {
  enabled = Boolean(on);
  localStorage.setItem(STORE_KEY, enabled ? '1' : '0');
  // 在用户手势里创建/恢复 AudioContext
  if (enabled && ensureContext() && ctx.state === 'suspended') ctx.resume();
  return enabled;
}

// 已保存为开启时，首次交互即解锁音频
function unlock() {
  if (enabled && ensureContext() && ctx.state === 'suspended') ctx.resume();
}
window.addEventListener('pointerdown', unlock, { once: true });
window.addEventListener('keydown', unlock, { once: true });
