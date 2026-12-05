// 观战前端：SSE 接收快照，Canvas 渲染，侧栏键盘可视化，音效；v2 增加人类席位键盘操控。
import { isSoundOn, playBoom, playShot, setSound } from './sound.js';

const WIDTH = 1280;
const HEIGHT = 800;
// 人类席位按键刷新间隔（服务端超过 1s 没收到刷新会停车）
const INPUT_KEEPALIVE_MS = 150;
const TOKEN_KEY = 'tank.humanToken';

const canvas = document.getElementById('arena');
const ctx = canvas.getContext('2d');
const overlayEl = document.getElementById('overlay');
const roundEl = document.getElementById('round');
const timerEl = document.getElementById('timer');
const timerLabelEl = document.getElementById('timer-label');
const phasePillEl = document.getElementById('phase-pill');
const connEl = document.getElementById('conn');
const playersEl = document.getElementById('players');
const playerCountEl = document.getElementById('player-count');
const arenaFrameEl = document.querySelector('.arena-frame');
const sidebarEl = document.querySelector('.sidebar');
const toastEl = document.getElementById('toast');
const btnJoin = document.getElementById('btn-join');
const btnStart = document.getElementById('btn-start');
const btnPause = document.getElementById('btn-pause');
const btnReset = document.getElementById('btn-reset');
const btnSound = document.getElementById('btn-sound');

const PHASE_TEXT = {
  waiting: '等待加入',
  countdown: '准备中',
  playing: '战斗中',
  round_over: '回合结束',
  match_over: '比赛结束',
};

const FLASH_MS = 140;

let world = null;
let walls = null;
let lastUiAt = 0;
let uiTimer = null;
let overlayKey = '';
let toastTimer = null;

// 侧栏卡片：seat -> 节点引用；名单不变时只更新状态，不重建 DOM
const cards = new Map();
let rosterKey = null;
// 上一帧每席位状态，用于检测开火（冷却跳升）与阵亡
const prevSeats = new Map();
// 炮口火光
const flashes = [];
// 人类席位：{ token, seat, name }；为 null 表示当前只是观战
let me = null;
// 当前按下的物理键（e.code），刷新时映射为 up/down/left/right/fire
const keysDown = new Set();
let inputTimer = null;

// ---------- 工具 ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

async function post(path, body) {
  let data = null;
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    data = await res.json();
  } catch {
    toast('无法连接游戏服务器');
    return null;
  }
  if (!data || data.ok === false) {
    toast(data?.error || '操作失败');
    return null;
  }
  return data;
}

// 不弹提示的 POST：按键刷新、刷新页面后重新附着用
async function quietPost(path, body) {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    return await res.json();
  } catch {
    return null;
  }
}

function panOf(x) {
  return (x / WIDTH) * 2 - 1;
}

// ---------- 顶栏 ----------

function setConnection(online) {
  connEl.classList.toggle('online', online);
  connEl.classList.toggle('offline', !online);
  connEl.title = online ? 'SSE 已连接' : 'SSE 未连接';
}

function updateTopbar(state) {
  setText(roundEl, state.round ? String(state.round) : '—');

  if (state.phase === 'countdown') {
    setText(timerLabelEl, '倒计时');
    setText(timerEl, state.countdown === null ? '—' : `${state.countdown.toFixed(1)}s`);
  } else if (state.phase === 'playing') {
    setText(timerLabelEl, '剩余');
    setText(timerEl, state.timeLeft === null ? '—' : `${state.timeLeft.toFixed(1)}s`);
  } else {
    setText(timerLabelEl, '计时');
    setText(timerEl, '—');
  }

  phasePillEl.className = `pill ${state.paused ? 'paused' : state.phase}`;
  setText(phasePillEl, state.paused ? '已暂停' : PHASE_TEXT[state.phase] || state.phase);

  const running = state.phase === 'playing' || state.phase === 'countdown';
  btnStart.disabled = running;
  btnPause.disabled = !(running || state.paused);
  // 服务器未开人类席位时禁用加入按钮
  if (state.humanSeats === 0) {
    btnJoin.disabled = true;
    btnJoin.title = '服务器未开启人类席位（HUMAN_SEATS=0）';
  } else {
    btnJoin.disabled = false;
    btnJoin.title = me ? '退出后释放席位，AI 继续对战' : '用键盘操控一辆坦克';
  }
  setText(
    btnStart,
    state.matchWinner || state.phase === 'match_over'
      ? '再来一局'
      : state.phase === 'round_over'
        ? '下一回合'
        : '开始',
  );
  setText(btnPause, state.paused ? '继续' : '暂停');
}

// ---------- 侧栏：选手键盘 ----------

function buildCard(player) {
  const root = el('div', 'player');
  root.style.setProperty('--c', player.color);

  const head = el('div', 'player-head');
  const name = el('span', 'player-name', player.name);
  name.title = player.name;
  head.append(el('span', 'player-dot'), name);
  if (player.bot) head.append(el('span', 'player-tag', 'LAIKA'));
  if (player.human) {
    root.classList.add('me');
    head.append(el('span', 'player-tag me', '你'));
  }
  const stateTag = el('span', 'player-tag state', '');
  const score = el('span', 'player-score', '0');
  head.append(stateTag, score);

  const sub = el('div', 'player-sub', '');
  const error = el('div', 'player-error', '');
  error.hidden = true;

  const arrows = el('div', 'arrows');
  const up = el('span', 'key k-up', '↑');
  const left = el('span', 'key k-left', '←');
  const down = el('span', 'key k-down', '↓');
  const right = el('span', 'key k-right', '→');
  arrows.append(up, left, down, right);

  const fire = el('span', 'key fire', '开火');
  const reload = el('span', 'reload ready');
  const bar = el('i');
  reload.append(bar);
  fire.append(reload);

  const pad = el('div', 'pad');
  pad.append(arrows, fire);

  root.append(head, sub, error, pad);
  return { root, stateTag, score, sub, error, up, down, left, right, fire, reload, bar };
}

function syncRoster(state) {
  const sorted = [...state.players].sort((a, b) => a.seat - b.seat);
  const key = sorted.map((p) => `${p.seat}|${p.name}|${p.color}|${p.bot ? 1 : 0}|${p.human ? 1 : 0}`).join(';');
  if (key === rosterKey) return;
  rosterKey = key;
  cards.clear();
  playersEl.replaceChildren();
  setText(playerCountEl, sorted.length ? `${sorted.length} 名` : '—');
  // 自己的席位从场上消失（例如被重置）：退出操控状态
  if (me && !sorted.some((p) => p.human && p.seat === me.seat)) setMe(null);

  if (sorted.length === 0) {
    const hint = el('div', 'empty-hint');
    hint.append(
      el('div', null, '还没有参赛者'),
      el('div', null, '在 strategies/ 放策略文件，或 LAIKA_SEATS=1 npm start'),
    );
    playersEl.append(hint);
    return;
  }
  for (const player of sorted) {
    const card = buildCard(player);
    cards.set(player.seat, card);
    playersEl.append(card.root);
  }
  requestAnimationFrame(syncSidebarHeight);
}

function updateCards(state) {
  syncRoster(state);
  const live = state.phase === 'playing' && !state.paused;
  const full = state.fireCooldown || 0.5;

  for (const p of state.players) {
    const c = cards.get(p.seat);
    if (!c) continue;
    const active = live && p.alive;
    // 等待/倒计时阶段坦克未出生，不算阵亡
    const dead = !p.alive && (state.phase === 'playing' || state.phase === 'round_over');

    c.root.classList.toggle('dead', dead);
    c.up.classList.toggle('on', active && p.throttle === 'forward');
    c.down.classList.toggle('on', active && p.throttle === 'backward');
    c.left.classList.toggle('on', active && p.turn === 'left');
    c.right.classList.toggle('on', active && p.turn === 'right');

    const loaded = Math.max(0, Math.min(1, 1 - (p.cooldown || 0) / full));
    c.bar.style.transform = `scaleX(${loaded})`;
    c.reload.classList.toggle('ready', loaded >= 1);

    setText(c.score, String(p.score));
    setText(c.stateTag, dead ? '阵亡' : '');
    setText(
      c.sub,
      `击杀 ${p.kills} · 阵亡 ${p.deaths}${p.suicides ? ` · 自毁 ${p.suicides}` : ''}`,
    );
    const err = p.error || (p.strategy?.disabled ? '策略已停用' : '');
    c.error.hidden = !err;
    setText(c.error, err);
  }
}

// ---------- 开火 / 阵亡检测 ----------

function onShot(player) {
  const card = cards.get(player.seat);
  if (card) {
    // 重新触发闪烁动画
    card.fire.classList.remove('shot');
    void card.fire.offsetWidth;
    card.fire.classList.add('shot');
  }
  flashes.push({
    x: player.x + Math.cos(player.angle) * 24,
    y: player.y + Math.sin(player.angle) * 24,
    color: player.color,
    t: performance.now(),
  });
  playShot(panOf(player.x));
}

function detectEvents(state) {
  for (const p of state.players) {
    const prev = prevSeats.get(p.seat);
    if (prev && prev.round === state.round && prev.name === p.name) {
      // 冷却只会在开火时跳升
      if (p.cooldown > prev.cooldown + 0.02) onShot(p);
      if (prev.alive && !p.alive) playBoom(panOf(p.x));
    }
    prevSeats.set(p.seat, {
      round: state.round,
      name: p.name,
      cooldown: p.cooldown || 0,
      alive: p.alive,
    });
  }
}

// ---------- 中央覆盖层 ----------

function updateOverlay(state) {
  let content = null;
  if (!state) {
    content = { big: '连接中', small: '正在等待游戏服务器' };
  } else if (state.paused) {
    content = { big: '已暂停', small: '点击「继续」恢复对局' };
  } else if (state.phase === 'waiting') {
    content = {
      big: '等待开始',
      small: `已加入 ${state.players.length} 人 · 至少 2 人开始`,
    };
  } else if (state.phase === 'countdown') {
    content = {
      big: String(Math.max(1, Math.ceil(state.countdown ?? 0))),
      small: `第 ${state.round} 回合`,
    };
  } else if (state.phase === 'round_over') {
    content = {
      big: state.roundWinner ? `${state.roundWinner} 胜` : '平局',
      small: `第 ${state.round} 回合结束`,
    };
  } else if (state.phase === 'match_over') {
    if (state.summary) {
      renderSummary(state.summary);
      return;
    }
    content = {
      big: state.matchWinner ? `${state.matchWinner} 夺冠` : '比赛结束',
      small: '点击「再来一局」重新开始',
      match: true,
    };
  }

  if (!content) {
    if (!overlayEl.classList.contains('hidden')) overlayEl.classList.add('hidden');
    overlayKey = '';
    return;
  }

  const key = `${content.big}|${content.small}|${content.match ? 1 : 0}`;
  if (key === overlayKey) return;
  overlayKey = key;
  overlayEl.className = `overlay${content.match ? ' match' : ''}`;
  overlayEl.replaceChildren(el('div', 'big', content.big), el('div', 'small', content.small));
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m} 分 ${String(s).padStart(2, '0')} 秒` : `${s} 秒`;
}

/** 赛后小结：名次表 + 本场数据 + 再来一局。人类席位所在行高亮。 */
function renderSummary(summary) {
  const human = summary.players.find((p) => p.human);
  const key = `summary|${summary.winner}|${summary.rounds}|${summary.players
    .map((p) => `${p.seat}:${p.name}:${p.score}`)
    .join(',')}`;
  if (key === overlayKey) return;
  overlayKey = key;
  overlayEl.className = 'overlay match';

  const panel = el('div', 'summary');

  const head = el('div', 'summary-head');
  head.append(el('span', 'summary-kicker', '赛后小结'));
  head.append(el('h2', 'summary-title', summary.winner ? `${summary.winner} 夺冠` : '比赛结束'));

  const facts = [`共 ${summary.rounds} 回合`, `用时 ${formatDuration(summary.durationSec)}`];
  if (human) facts.push(`你排第 ${human.rank} / ${summary.players.length} 名 · ${human.score} 分`);
  head.append(el('p', 'summary-sub', facts.join(' · ')));
  panel.append(head);

  const table = el('table', 'summary-table');
  const headRow = el('tr');
  for (const [label, cls] of [
    ['名次', 'rank'],
    ['选手', 'name'],
    ['积分', 'score'],
    ['击杀', 'kills'],
    ['死亡', 'deaths'],
    ['自杀', 'suicides'],
  ]) {
    headRow.append(el('th', cls, label));
  }
  const thead = el('thead');
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  for (const player of summary.players) {
    const row = el('tr', player.human ? 'me' : '');
    row.append(el('td', 'rank', String(player.rank)));

    const nameCell = el('td', 'name');
    const dot = el('span', 'row-dot');
    dot.style.setProperty('--c', player.color);
    nameCell.append(dot, el('span', 'row-name', player.name));
    if (player.human) nameCell.append(el('span', 'row-tag', '你'));
    else if (player.bot) nameCell.append(el('span', 'row-tag', 'LAIKA'));
    row.append(nameCell);

    row.append(el('td', 'score', String(player.score)));
    row.append(el('td', 'kills', String(player.kills)));
    row.append(el('td', 'deaths', String(player.deaths)));
    row.append(el('td', 'suicides', String(player.suicides)));
    tbody.append(row);
  }
  table.append(tbody);
  panel.append(table);

  const actions = el('div', 'summary-actions');
  const restart = el('button', 'btn primary', '再来一局');
  restart.type = 'button';
  restart.addEventListener('click', () => btnStart.click());
  actions.append(restart);
  panel.append(actions);

  overlayEl.replaceChildren(panel);
}

// ---------- 节流 UI ----------

function scheduleUi() {
  if (uiTimer) return;
  const wait = Math.max(0, 120 - (performance.now() - lastUiAt));
  uiTimer = setTimeout(() => {
    uiTimer = null;
    lastUiAt = performance.now();
    if (!world) return;
    updateTopbar(world);
    updateOverlay(world);
  }, wait);
}

// ---------- Canvas ----------

function setupCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(WIDTH * dpr);
  const targetH = Math.round(HEIGHT * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function roundRect(x, y, w, h, r) {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWalls() {
  if (!walls) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#34363b';
  ctx.lineWidth = 8;
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of walls) {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
}

function drawBullets(bullets) {
  for (const b of bullets) {
    const ux = Math.cos(b.angle);
    const uy = Math.sin(b.angle);

    ctx.fillStyle = 'rgba(24, 26, 30, 0.12)';
    ctx.beginPath();
    ctx.arc(b.x - ux * 11, b.y - uy * 11, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(24, 26, 30, 0.28)';
    ctx.beginPath();
    ctx.arc(b.x - ux * 5.5, b.y - uy * 5.5, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#16181c';
    ctx.beginPath();
    ctx.arc(b.x, b.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawParticles(particles) {
  for (const p of particles) {
    const alpha = Math.max(0, Math.min(1, p.life / (p.maxLife || 1)));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.5 + alpha * 0.5), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawFlashes(now) {
  for (let i = flashes.length - 1; i >= 0; i--) {
    const f = flashes[i];
    const k = (now - f.t) / FLASH_MS;
    if (k >= 1) {
      flashes.splice(i, 1);
      continue;
    }
    ctx.globalAlpha = (1 - k) * 0.45;
    ctx.fillStyle = f.color;
    ctx.beginPath();
    ctx.arc(f.x, f.y, 5 + k * 12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawTank(player) {
  const alive = player.alive;
  ctx.save();
  ctx.translate(player.x, player.y);
  ctx.rotate(player.angle);

  if (!alive) ctx.globalAlpha = 0.28;

  // 履带
  ctx.fillStyle = '#2a2c31';
  roundRect(-15, -17, 30, 6, 2.5);
  ctx.fill();
  roundRect(-15, 11, 30, 6, 2.5);
  ctx.fill();

  // 车身
  ctx.fillStyle = alive ? player.color : '#8a8c92';
  ctx.strokeStyle = 'rgba(20, 22, 26, 0.5)';
  ctx.lineWidth = 1.5;
  roundRect(-13, -13, 26, 26, 5);
  ctx.fill();
  ctx.stroke();

  // 炮管
  ctx.fillStyle = '#2a2c31';
  roundRect(4, -2.6, 19, 5.2, 2.6);
  ctx.fill();

  // 白色徽记
  ctx.beginPath();
  ctx.arc(-3.5, 0, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#fdfcf8';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(20, 22, 26, 0.3)';
  ctx.stroke();

  ctx.restore();

  // 自己的坦克：虚线描边环，混战中一眼找到
  if (alive && player.human) {
    ctx.save();
    ctx.strokeStyle = player.color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(player.x, player.y, 23, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawTankName(player) {
  ctx.save();
  ctx.font = '600 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // 左右按实际字宽留白；贴近顶边时改画在车身下方。
  const pad = 8;
  const maxWidth = WIDTH - 2 * pad;
  const inset = pad + Math.min(ctx.measureText(player.name).width, maxWidth) / 2;
  const x = Math.max(inset, Math.min(WIDTH - inset, player.x));
  const y = player.y < 44 ? player.y + 30 : player.y - 30;
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(253, 252, 248, 0.92)';
  ctx.strokeText(player.name, x, y, maxWidth);
  ctx.fillStyle = player.alive ? player.color : 'rgba(70, 74, 82, 0.6)';
  ctx.fillText(player.name, x, y, maxWidth);
  ctx.restore();
}

function draw(now) {
  setupCanvas();
  ctx.fillStyle = '#fdfcf8';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  drawWalls();
  if (world) {
    drawParticles(world.particles);
    // 阵亡坦克先画，避免盖住存活坦克
    const players = [...world.players].sort((a, b) => Number(a.alive) - Number(b.alive));
    for (const player of players) drawTank(player);
    drawFlashes(now);
    drawBullets(world.bullets);
    for (const player of players) drawTankName(player);
  }

  requestAnimationFrame(draw);
}

// ---------- SSE ----------

function connect() {
  const source = new EventSource('/events');
  source.onopen = () => setConnection(true);
  source.onerror = () => setConnection(false);
  source.onmessage = (event) => {
    let next;
    try {
      next = JSON.parse(event.data);
    } catch (err) {
      console.error('快照解析失败', err);
      return;
    }
    world = next;
    if (next.map && Array.isArray(next.map.walls)) walls = next.map.walls;
    // 键盘与音效按帧更新（约 30Hz），其余 UI 节流
    updateCards(next);
    detectEvents(next);
    scheduleUi();
  };
}

// ---------- 交互 ----------

btnStart.addEventListener('click', async () => {
  const data = await post('/api/start');
  if (data) toast('对局开始');
});

btnPause.addEventListener('click', async () => {
  const data = await post('/api/pause');
  if (data) toast(data.paused ? '已暂停' : '已继续');
});

btnReset.addEventListener('click', async () => {
  const data = await post('/api/reset');
  if (data) toast('对局已重置');
});

// ---------- 人类席位：加入 / 退出 / 键盘 ----------

const KEY_MAP = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  Space: 'fire',
};

function currentKeys() {
  const keys = { up: false, down: false, left: false, right: false, fire: false };
  for (const code of keysDown) {
    const action = KEY_MAP[code];
    if (action) keys[action] = true;
  }
  return keys;
}

function renderJoinButton() {
  btnJoin.classList.toggle('joined', Boolean(me));
  setText(btnJoin, me ? '退出战斗' : '加入战斗');
}

function setMe(next) {
  me = next;
  if (next) sessionStorage.setItem(TOKEN_KEY, next.token);
  else {
    sessionStorage.removeItem(TOKEN_KEY);
    keysDown.clear();
  }
  renderJoinButton();
}

// 按键变化立即发送；加入期间定时重发作为心跳，服务端超时未收到会停车
async function sendInput() {
  if (!me) return;
  const data = await quietPost('/api/input', { token: me.token, keys: currentKeys() });
  // token 失效（服务重启 / 席位被释放）：回到观战
  if (data && data.ok === false && data.status === 401) setMe(null);
}

function startInputLoop() {
  if (inputTimer) clearInterval(inputTimer);
  inputTimer = setInterval(() => {
    if (me) sendInput();
  }, INPUT_KEEPALIVE_MS);
}

function isTypingTarget(target) {
  return Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
}

btnJoin.addEventListener('click', async () => {
  if (me) {
    const token = me.token;
    const data = await post('/api/leave', { token });
    if (data) {
      setMe(null);
      toast('已退出战斗');
    }
    return;
  }
  const name = window.prompt('给你的坦克起个名字（1-20 个字符）', '指挥官');
  if (name === null) return;
  if (!name.trim()) {
    toast('名字不能为空');
    return;
  }
  const data = await post('/api/join', { name: name.trim() });
  if (data) {
    setMe(data);
    toast(`已加入为「${data.name}」，对局已重置`);
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'm' && e.key !== 'M') {
    if (!me || isTypingTarget(e.target)) return;
    if (!KEY_MAP[e.code]) return;
    e.preventDefault();
    if (keysDown.has(e.code)) return;
    keysDown.add(e.code);
    sendInput();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  toggleSound();
});

window.addEventListener('keyup', (e) => {
  if (!me || !KEY_MAP[e.code]) return;
  keysDown.delete(e.code);
  sendInput();
});

// 切走窗口时松开所有键，避免坦克一直往前冲
window.addEventListener('blur', () => {
  if (!me || keysDown.size === 0) return;
  keysDown.clear();
  sendInput();
});

// 刷新页面后凭 token 重新附着
async function reattach() {
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) return;
  const data = await quietPost('/api/attach', { token });
  if (data && data.ok) setMe(data);
  else sessionStorage.removeItem(TOKEN_KEY);
}

function renderSoundButton() {
  btnSound.setAttribute('aria-pressed', String(isSoundOn()));
  btnSound.title = isSoundOn() ? '音效：开（M）' : '音效：关（M）';
}

function toggleSound() {
  const on = setSound(!isSoundOn());
  renderSoundButton();
  if (on) playShot(0);
  toast(on ? '音效已开启' : '音效已关闭');
}

btnSound.addEventListener('click', toggleSound);

// ---------- 侧栏与地图等高 ----------

const stackedLayout = window.matchMedia('(max-width: 820px)');

function syncSidebarHeight() {
  if (!arenaFrameEl || !sidebarEl) return;
  if (stackedLayout.matches) {
    sidebarEl.style.height = '';
    return;
  }
  const h = arenaFrameEl.getBoundingClientRect().height;
  if (!(h > 0)) {
    sidebarEl.style.height = '';
    return;
  }
  sidebarEl.style.height = `${Math.round(h)}px`;
  // 窄屏下地图较矮、卡片放不下时，退回自适应高度，优先保证 6 人全部可见
  if (playersEl && playersEl.scrollHeight > playersEl.clientHeight + 1) {
    sidebarEl.style.height = '';
  }
}

if (arenaFrameEl) new ResizeObserver(syncSidebarHeight).observe(arenaFrameEl);
window.addEventListener('resize', syncSidebarHeight);
stackedLayout.addEventListener('change', syncSidebarHeight);
syncSidebarHeight();

// ---------- 启动 ----------

renderSoundButton();
renderJoinButton();
syncRoster({ players: [] });
updateOverlay(null);
startInputLoop();
reattach();
connect();
requestAnimationFrame(draw);
