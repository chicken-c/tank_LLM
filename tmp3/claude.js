/*
 * claude.js —— 迷宫坦克 AI（移植自 fablev2 的思路，适配本引擎）
 *
 * 核心：
 * 1. 识别可命中的直射：本 tick 先按「转向 → 移动」预测结束时位姿，从炮口（车头前 20px）
 *    解析式推演子弹（含反弹）约 3.5s；弹道能命中敌车、炮口不在墙里、反弹后不回到
 *    自身 21px 内就开火。另有一组 144 个可达朝向的瞄准槽（每 tick 刷新一部分），
 *    选「转向时间 + 飞行时间」最短的朝向；贴脸时弹道从敌车 15px 内掠过也压制开火。
 * 2. 近距对峙：200px 内有射线、冷却就绪却连续 2s 打不出一枪，就绕到敌车车尾轴线，
 *    换角度或拉近到必中距离。
 * 3. 没有射机：有墙挡着就沿 nextWaypoint 逼近最近敌人；炮口偏差大就原地转向；
 *    位置 0.6s 不变则倒车并反向转向脱困。
 * 4. 躲弹：把来弹逐帧推演 1.2s（含反弹），对一组「转 n 帧 → 前进/后退/停」动作逐帧
 *    模拟车身，选活得久、离弹远、又不偏离瞄准意图的动作；动作库全灭时用集束搜索
 *    找穿缝路线并锁定执行。敌车炮口的假想弹道算软威胁，有余量时才避开。
 * 5. 开火与躲弹互不排斥：躲完仍用新位姿复核开火，只有这一枪会打回自己或炮口在墙里
 *    才放弃。
 *
 * fablev2 的增量（本引擎适用的部分）：
 * 6. 必杀识别：远射（命中 >22 帧）按预判命中、但子弹若没打中会在 3.5s 内弹回自己时，给
 *    敌车一组 23 种躲避动作逐帧模拟；≤3 种能躲开就算「必杀」，只要子弹 0.9s 内不弹回
 *    自己就开火（敌车躲不掉，子弹会先命中消失）。结果按敌车 + 朝向缓存 4 帧。本引擎
 *    里这条路径很少触发。近距直击（≤22 帧）不看命中后的弹回——子弹命中即消失。
 * 7. 躲弹动作库扩到 115 组（转 4~40 帧 × 原地 / 边转边走 / 转完直行或停），找到余量
 *    充足的方案即提前结束；这是实测唯一有明确收益的一项。
 * fablev2 的「自弹限额」在本引擎实测有害（这里的子弹要弹 5 次才消失，几乎每颗都会在
 * 寿命内绕回附近，限额会把它压成不敢开火），没有移植；「反弹搜索放宽到 3.3s」在
 * 本引擎实测无收益，沿用 3s / 3.5s；死亡射线、追踪导弹、道具、按键边沿/加速等属于
 * 另一引擎的机制，这里没有对应物。
 */

const R = Math.PI / 180;
const DT = 1 / 60;
const TURN = 2.5; // 每 tick 转向量（度）
const MOVE = 110 / 60; // 每 tick 位移（px）
const TANK_R = 14;
const BULLET_R = 4;
const WALL_HALF = 4;
const PAD = BULLET_R + WALL_HALF; // 墙碰撞盒外扩
const MUZZLE = 20;
const BS = 320;
const HIT_R2 = 17.5 * 17.5; // 命中判定（略保守于真实 18）
const SELF_R2 = 21 * 21; // 自伤判定
const THREAT_R2 = 27 * 27; // 触发躲弹的来弹半径
const HOT_R2 = 20 * 20; // 敌炮线离我这么近且它冷却就绪 → 当真实威胁
const SAFE_PAD = 1.8; // 躲弹安全余量（车身外）
const MAX_BOUNCE = 5;
const H = 72; // 躲弹推演帧数（1.2s）
const LEAD = 0.6; // 提前量最长按 0.6s 飞行时间给
const KSCAN = 180; // 瞄准槽最长飞行帧数（3s）
const KFIRE = 212; // 开火复核最长飞行帧数（3.5s）
const STRONG_K = 55; // 必杀：子弹 0.9s 内弹回自己才放弃
const NSLOT = 144; // 360 / 2.5
const RG = 64; // 墙段索引格边长 px
const BW = 10; // 集束搜索宽度
const SEG = 7; // 集束搜索每段帧数
const BEAM_H = 42; // 集束搜索只看近 0.7s
const BDEP = Math.floor(BEAM_H / SEG);

function idle() {
  return { up: false, down: false, left: false, right: false, fire: false };
}

function wrap360(a) {
  const d = a % 360;
  return d < 0 ? d + 360 : d;
}

function adiff(from, to) {
  return ((to - from + 540) % 360) - 180;
}

function ptSeg2(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const L2 = vx * vx + vy * vy;
  let t = L2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

function init(info) {
  return undefined;
}

function decide(obs, state) {
  state = state || {};
  try {
    return think(obs, state);
  } catch (e) {
    return idle();
  }
}

// ---------- 每回合一次的场景预处理 ----------

/**
 * 场景：墙段（归一成轴对齐线段）、外扩碰撞盒、网格索引。
 * 网格索引把「扫全部墙段」降成「扫附近十几段」，这是 decide 耗时的主要来源。
 */
function buildScene(walls, w, h) {
  const boxes = [];
  for (let i = 0; i < walls.length; i++) {
    const wl = walls[i];
    const ax = Math.min(wl[0], wl[2]);
    const ay = Math.min(wl[1], wl[3]);
    const bx = Math.max(wl[0], wl[2]);
    const by = Math.max(wl[1], wl[3]);
    boxes.push({
      // 原始线段（圆/子弹到墙的精确距离）
      ax: ax,
      ay: ay,
      bx: bx,
      by: by,
      // 外扩碰撞盒（解析式射线求交）
      x1: ax - PAD,
      y1: ay - PAD,
      x2: bx + PAD,
      y2: by + PAD,
      axis: ax === bx ? 1 : 2, // 1 = 竖墙翻 vx，2 = 横墙翻 vy
    });
  }
  const cols = Math.ceil(w / RG) + 2;
  const rows = Math.ceil(h / RG) + 2;
  const cells = new Array(cols * rows);
  for (let i = 0; i < cells.length; i++) cells[i] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const c0 = Math.max(0, Math.floor(b.x1 / RG));
    const c1 = Math.min(cols - 1, Math.floor(b.x2 / RG));
    const r0 = Math.max(0, Math.floor(b.y1 / RG));
    const r1 = Math.min(rows - 1, Math.floor(b.y2 / RG));
    for (let r = r0; r <= r1; r++) {
      const base = r * cols;
      for (let c = c0; c <= c1; c++) cells[base + c].push(i);
    }
  }
  return {
    boxes: boxes,
    cols: cols,
    rows: rows,
    cells: cells,
    stamp: new Int32Array(boxes.length),
    gen: 0,
    buf: new Int32Array(boxes.length),
    w: w,
    h: h,
  };
}

/** 把某格里的碰撞盒索引去重后追加到 sc.buf，返回新的 n。 */
function pushCell(sc, gen, r, c, n) {
  if (r < 0 || r >= sc.rows || c < 0 || c >= sc.cols) return n;
  const list = sc.cells[r * sc.cols + c];
  const stamp = sc.stamp;
  const out = sc.buf;
  for (let k = 0; k < list.length; k++) {
    const id = list[k];
    if (stamp[id] === gen) continue;
    stamp[id] = gen;
    out[n++] = id;
  }
  return n;
}

/** 收集轴对齐矩形范围内格子里的碰撞盒索引（短查询用，避免闭包开销）。 */
function nearBoxesBox(sc, x0, y0, x1, y1) {
  const gen = (sc.gen += 1);
  const c0 = Math.max(0, Math.floor(x0 / RG));
  const c1 = Math.min(sc.cols - 1, Math.floor(x1 / RG));
  const r0 = Math.max(0, Math.floor(y0 / RG));
  const r1 = Math.min(sc.rows - 1, Math.floor(y1 / RG));
  let n = 0;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) n = pushCell(sc, gen, r, c, n);
  }
  return n;
}

/** 收集线段 (x1,y1)-(x2,y2) 经过的每个格子里的碰撞盒索引，写入 sc.buf（去重）。 */
function nearBoxesSeg(sc, x1, y1, x2, y2) {
  const gen = (sc.gen += 1);
  let n = 0;

  // Amanatides & Woo：逐格步进，保证线段经过的格子全部被访问
  let cx = Math.floor(x1 / RG);
  let cy = Math.floor(y1 / RG);
  const ex = Math.floor(x2 / RG);
  const ey = Math.floor(y2 / RG);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tdx = dx !== 0 ? Math.abs(RG / dx) : Infinity;
  const tdy = dy !== 0 ? Math.abs(RG / dy) : Infinity;
  let tmx = dx > 0 ? ((cx + 1) * RG - x1) / dx : dx < 0 ? (cx * RG - x1) / dx : Infinity;
  let tmy = dy > 0 ? ((cy + 1) * RG - y1) / dy : dy < 0 ? (cy * RG - y1) / dy : Infinity;
  n = pushCell(sc, gen, cy, cx, n);
  for (let guard = 0; guard < 512; guard++) {
    if (cx === ex && cy === ey) break;
    if (tmx < tmy) {
      if (tmx > 1) break;
      cx += sx;
      tmx += tdx;
    } else {
      if (tmy > 1) break;
      cy += sy;
      tmy += tdy;
    }
    n = pushCell(sc, gen, cy, cx, n);
  }
  return n;
}

/** 车体（或炮口球）是否碰墙：只查附近格子。 */
function hitWalls(sc, x, y, r) {
  const lim = (r + WALL_HALF) * (r + WALL_HALF);
  const n = nearBoxesBox(sc, x - r, y - r, x + r, y + r);
  const boxes = sc.boxes;
  for (let i = 0; i < n; i++) {
    const b = boxes[sc.buf[i]];
    if (ptSeg2(x, y, b.ax, b.ay, b.bx, b.by) < lim) return true;
  }
  return false;
}

/** 两点之间视线是否被墙挡住（贴线检测，margin 为子弹或车体半径）。 */
function losClear(sc, x1, y1, x2, y2, margin) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(d / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (hitWalls(sc, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, margin)) return false;
  }
  return true;
}

// ---------- 子弹几何 ----------

// 射线与单个外扩碰撞盒求交，返回进入距离（无命中为 Infinity）。
function slabT(b, px, py, dx, dy) {
  let tmin = -Infinity;
  let tmax = Infinity;
  if (dx > -1e-9 && dx < 1e-9) {
    if (px < b.x1 || px > b.x2) return Infinity;
  } else {
    let t1 = (b.x1 - px) / dx;
    let t2 = (b.x2 - px) / dx;
    if (t1 > t2) {
      const s = t1;
      t1 = t2;
      t2 = s;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
  }
  if (dy > -1e-9 && dy < 1e-9) {
    if (py < b.y1 || py > b.y2) return Infinity;
  } else {
    let t1 = (b.y1 - py) / dy;
    let t2 = (b.y2 - py) / dy;
    if (t1 > t2) {
      const s = t1;
      t1 = t2;
      t2 = s;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
  }
  if (tmax < 0 || tmin > tmax) return Infinity;
  return tmin > 0 ? tmin : 0;
}

/**
 * 解析式弹道：按 speed×DT 采样，返回采样点、到达时刻、反弹次数。
 * 采样缓冲复用（单线程、非重入），避免每 tick 反复分配。
 */
const TB = {
  xs: new Float64Array(260),
  ys: new Float64Array(260),
  ts: new Float64Array(260),
  bs: new Int8Array(260),
  n: 0,
};

function traceShot(sc, x, y, aDeg, maxT, speed) {
  const r = aDeg * R;
  let dx = Math.cos(r);
  let dy = Math.sin(r);
  let px = x;
  let py = y;
  let bounces = 0;
  let t = 0;
  const spd = speed > 0 ? speed : BS;
  const seg = Math.max(1.5, spd * DT);
  let n = 0;
  const cap = TB.xs.length;
  for (let guard = 0; guard < 20 && t < maxT; guard++) {
    const remain = spd * (maxT - t);
    const m = nearBoxesSeg(sc, px, py, px + dx * remain, py + dy * remain);
    let best = remain;
    for (let i = 0; i < m; i++) {
      const ht = slabT(sc.boxes[sc.buf[i]], px, py, dx, dy);
      if (ht > 1e-6 && ht < best) best = ht;
    }
    const segs = Math.max(1, Math.ceil(best / seg));
    for (let k = 1; k <= segs && n < cap; k++) {
      const d = (k * best) / segs;
      TB.xs[n] = px + dx * d;
      TB.ys[n] = py + dy * d;
      TB.ts[n] = t + d / spd;
      TB.bs[n] = bounces;
      n++;
    }
    if (best >= remain || n >= cap) break;
    px += dx * best;
    py += dy * best;
    t += best / spd;
    // 同一距离上可能同时命中竖墙与横墙（转角），引擎会同时翻转两轴
    let flipX = false;
    let flipY = false;
    const mm = nearBoxesBox(sc, px - 2 * PAD, py - 2 * PAD, px + 2 * PAD, py + 2 * PAD);
    for (let i = 0; i < mm; i++) {
      const b = sc.boxes[sc.buf[i]];
      if (slabT(b, px, py, dx, dy) < 0.05) {
        if (b.axis === 1) flipX = true;
        else flipY = true;
      }
    }
    if (!flipX && !flipY) break;
    if (flipX) dx = -dx;
    if (flipY) dy = -dy;
    bounces += 1;
    if (bounces > MAX_BOUNCE) break;
    px += dx * 0.3; // 离开墙面，避免下一轮在同一面墙以 t=0 重复命中
    py += dy * 0.3;
  }
  TB.n = n;
  return TB;
}

/**
 * 逐帧推演一颗在飞来弹：与引擎一致（每 tick 5.33px、≤3px 子步、距离墙 <8 反弹）。
 * 返回每帧结束时的位置，供躲弹时逐帧比对。
 */
function stepBullet(sc, B) {
  let remaining = BS * DT;
  let guard = 0;
  while (remaining > 1e-6 && guard++ < 4) {
    const len = Math.hypot(B.vx, B.vy) || 1;
    const step = Math.min(3, remaining);
    const ux = B.vx / len;
    const uy = B.vy / len;
    const nx = B.x + ux * step;
    const ny = B.y + uy * step;
    let flipX = false;
    let flipY = false;
    const n = nearBoxesBox(sc, nx, ny, nx, ny);
    const lim = (BULLET_R + WALL_HALF) * (BULLET_R + WALL_HALF);
    for (let i = 0; i < n; i++) {
      const b = sc.boxes[sc.buf[i]];
      if (ptSeg2(nx, ny, b.ax, b.ay, b.bx, b.by) < lim) {
        if (b.axis === 1) flipX = true;
        else flipY = true;
        if (flipX && flipY) break;
      }
    }
    if (flipX || flipY) {
      B.bounces += 1;
      if (B.bounces > MAX_BOUNCE) {
        B.dead = true;
        return;
      }
      if (flipX) B.vx = -B.vx;
      if (flipY) B.vy = -B.vy;
      remaining -= step;
      continue;
    }
    B.x = nx;
    B.y = ny;
    remaining -= step;
  }
}

// 威胁轨迹缓冲池：每 tick 复用，避免反复分配。
const TRACKS = [];
let trackUse = 0;

function resetTracks() {
  trackUse = 0;
}

function allocTrack() {
  let t = TRACKS[trackUse];
  if (!t) {
    t = { xs: new Float32Array(H + 1), ys: new Float32Array(H + 1), n: 0, soft: false };
    TRACKS[trackUse] = t;
  }
  trackUse++;
  return t;
}

/** 逐帧推演来弹轨迹（不判断命中，调用方按自己未来的车身位置比对）。 */
function threatTrace(sc, x, y, vx, vy, bouncesLeft, frames) {
  const t = allocTrack();
  const B = {
    x: x,
    y: y,
    vx: vx,
    vy: vy,
    bounces: MAX_BOUNCE - (bouncesLeft | 0),
    dead: false,
  };
  t.xs[0] = x;
  t.ys[0] = y;
  let n = 1;
  for (let k = 1; k <= frames; k++) {
    stepBullet(sc, B);
    if (B.dead) break;
    t.xs[n] = B.x;
    t.ys[n] = B.y;
    n++;
  }
  t.n = n;
  t.soft = false;
  return t;
}

function minDist2(t, x, y) {
  let best = Infinity;
  for (let i = 0; i < t.n; i++) {
    const dx = t.xs[i] - x;
    const dy = t.ys[i] - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
  }
  return best;
}

// ---------- 车体运动（与引擎一致：先转向、再分轴移动） ----------

function setT(T, x, y, a) {
  T.x = x;
  T.y = y;
  T.a = wrap360(a);
  T.c = Math.cos(T.a * R);
  T.s = Math.sin(T.a * R);
}

function stepTank(sc, T, mv, tr) {
  if (tr) {
    T.a = wrap360(T.a + TURN * tr);
    T.c = Math.cos(T.a * R);
    T.s = Math.sin(T.a * R);
  }
  if (mv) {
    const d = MOVE * mv;
    const nx = T.x + T.c * d;
    if (!hitWalls(sc, nx, T.y, TANK_R)) T.x = nx;
    const ny = T.y + T.s * d;
    if (!hitWalls(sc, T.x, ny, TANK_R)) T.y = ny;
  }
}

// 本 tick 结束时的位姿
function predictPose(sc, me, turn, throttle) {
  const T = { x: me.x, y: me.y, a: me.angle, c: 0, s: 0 };
  stepTank(sc, T, throttle, turn);
  return T;
}

// 敌车速度：0.3s 窗口的平均位移，抖动目标自然归零。
function enemyVel(e, state) {
  const trk = state.trk || (state.trk = {});
  const rec = trk[e.id];
  if (!rec) {
    trk[e.id] = { t0: state.t, x0: e.x, y0: e.y, vx: 0, vy: 0 };
    return { vx: 0, vy: 0, active: false };
  }
  const dt = state.t - rec.t0;
  if (dt >= 0.3) {
    rec.vx = (e.x - rec.x0) / dt;
    rec.vy = (e.y - rec.y0) / dt;
    rec.t0 = state.t;
    rec.x0 = e.x;
    rec.y0 = e.y;
  }
  const sp = Math.hypot(rec.vx, rec.vy);
  return { vx: rec.vx, vy: rec.vy, active: sp > 60 };
}

// ---------- 瞄准 / 开火 ----------

let shotId = -1;
let shotK = 0;
let shotMinD = 1e9;
let shotSelf = 0;

/**
 * 模拟一发子弹：checkSelf 时若反弹后先打回自身就记为 shotSelf；
 * 命中敌车记录 shotId/shotK（帧序号，1 起），并记录全程最近距离。
 */
function simShot(sc, x, y, aDeg, maxFrames, enemies, vel, sx, sy, checkSelf) {
  shotId = -1;
  shotK = 0;
  shotMinD = 1e9;
  shotSelf = 0;
  const tr = traceShot(sc, x, y, aDeg, maxFrames * DT, BS);
  for (let i = 0; i < tr.n; i++) {
    if (checkSelf && tr.bs[i] >= 1) {
      const dx = tr.xs[i] - sx;
      const dy = tr.ys[i] - sy;
      if (dx * dx + dy * dy < SELF_R2) {
        shotSelf = i + 1;
        return;
      }
    }
    const lk = tr.ts[i] < LEAD ? tr.ts[i] : LEAD; // 提前量按全程飞行时间给
    let nearest = Infinity;
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      const v = vel[e.id];
      const ex = e.x + (v ? v.vx : 0) * lk;
      const ey = e.y + (v ? v.vy : 0) * lk;
      const dx = tr.xs[i] - ex;
      const dy = tr.ys[i] - ey;
      const d2 = dx * dx + dy * dy;
      if (d2 < nearest) nearest = d2;
      if (d2 < HIT_R2) {
        shotId = e.id;
        shotK = i + 1;
        return;
      }
    }
    if (nearest < shotMinD) shotMinD = nearest;
  }
  shotMinD = Math.sqrt(shotMinD);
}

/** 刷新一个瞄准槽：当前位姿朝该朝向开火能否命中。 */
function evalSlot(sc, st, me, enemies, vel, n, base) {
  const a = base + TURN * n;
  const c = Math.cos(a * R);
  const s = Math.sin(a * R);
  st.scF[n] = st.f;
  st.scK[n] = 0;
  if (hitWalls(sc, me.x + MUZZLE * c, me.y + MUZZLE * s, BULLET_R)) return;
  simShot(sc, me.x + MUZZLE * c, me.y + MUZZLE * s, a, KSCAN, enemies, vel, me.x, me.y, true);
  if (shotId >= 0 && !shotSelf) {
    st.scK[n] = shotK;
    st.scId[n] = shotId;
  }
}

// 敌车逃生测试用的躲避动作：[转向, 转几帧, 转时油门, 之后油门]（99 = 一直转）
const ESC = [];
(function () {
  for (const mv of [0, 1, -1]) ESC.push([0, 0, mv, mv]);
  for (const tr of [1, -1]) {
    for (const mv of [1, -1]) ESC.push([tr, 99, mv, mv]);
    for (const n of [6, 12, 20]) for (const mv of [1, -1]) ESC.push([tr, n, 0, mv]);
    for (const mv of [1, -1]) ESC.push([tr, 12, mv, mv]);
  }
})();

/**
 * 敌车有几种躲法能避开这颗候选子弹（轨迹在 TB 里，采样 i ≈ 第 i+1 帧的位置）。
 * 返回能存活的方案数（最多数到 4 就停）；越小越是「必杀」。
 */
function enemyEscapes(sc, e, kEnd) {
  if (!e) return 4;
  if (kEnd > H) kEnd = H;
  let esc = 0;
  for (let p = 0; p < ESC.length && esc <= 3; p++) {
    const P = ESC[p];
    setT(T, e.x, e.y, e.angle);
    let dead = false;
    for (let k = 1; k <= kEnd && !dead; k++) {
      if (k <= P[1]) stepTank(sc, T, P[2], P[0]);
      else stepTank(sc, T, P[3], 0);
      const i = k - 1;
      if (i >= TB.n) break;
      const dx = TB.xs[i] - T.x;
      const dy = TB.ys[i] - T.y;
      if (dx * dx + dy * dy < HIT_R2) dead = true;
    }
    if (!dead) esc++;
  }
  return esc;
}

// 逃生测试结果缓存：同一敌车、同一朝向，4 帧内不重算（测试本身要模拟 23 种躲避动作，较贵）
const ESCC = { key: 0, f: -99, esc: 4 };
function enemyEscapesCached(sc, e, kEnd, key, f) {
  if (ESCC.key === key && f - ESCC.f < 4) return ESCC.esc;
  ESCC.key = key;
  ESCC.f = f;
  ESCC.esc = enemyEscapes(sc, e, kEnd);
  return ESCC.esc;
}

/**
 * 开火复核：返回 {hit, near} 或 null（炮口在墙里/会打回自己）。
 * hit = 按预判命中；near = 贴着敌车 15px 内掠过（压制）。
 */
function fireInfo(sc, pose, enemies, vel, f) {
  const c = Math.cos(pose.a * R);
  const s = Math.sin(pose.a * R);
  const mx = pose.x + MUZZLE * c;
  const my = pose.y + MUZZLE * s;
  if (hitWalls(sc, mx, my, BULLET_R)) return null;
  const tr = traceShot(sc, mx, my, pose.a, KFIRE * DT, BS);
  let minD = Infinity;
  let hit = false;
  let hitK = 0;
  let hitE = null;
  let selfK = 0;
  for (let i = 0; i < tr.n; i++) {
    if (tr.bs[i] >= 1) {
      const dx = tr.xs[i] - pose.x;
      const dy = tr.ys[i] - pose.y;
      if (dx * dx + dy * dy < SELF_R2) {
        if (!hit) return null; // 还没打到敌人就先弹回自己
        selfK = i + 1; // 命中之后（若没打中）多久弹回
        break;
      }
    }
    if (hit) continue;
    const lk = tr.ts[i] < LEAD ? tr.ts[i] : LEAD;
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      const v = vel[e.id];
      const ex = e.x + (v ? v.vx : 0) * lk;
      const ey = e.y + (v ? v.vy : 0) * lk;
      const dx = tr.xs[i] - ex;
      const dy = tr.ys[i] - ey;
      const d2 = dx * dx + dy * dy;
      if (d2 < HIT_R2) {
        hit = true;
        hitK = i + 1;
        hitE = e;
        break;
      }
      if (d2 < minD) minD = d2;
    }
  }
  if (hit) {
    // 近距直击（≤22 帧）：直接打。子弹命中即消失，命中之后的弹回轨迹不会发生，不用管
    if (hitK <= 22) return { hit: true, near: false };
    // 远射：selfK = 这颗子弹（若没打中）多久会弹回我；复核窗口（3.5s）内不会弹回就直接打
    if (!selfK) return { hit: true, near: false };
    // 0.9s 内就会弹回我：不管敌车躲不躲得掉都不打
    if (selfK < STRONG_K) return null;
    // 必杀识别：敌车 ≤3 种躲法能躲开 → 子弹会先命中消失，弹回不用管；否则不打
    const strong =
      enemyEscapesCached(
        sc,
        hitE,
        hitK + 8,
        hitE.id * 4096 + Math.round(pose.a / TURN),
        f,
      ) <= 3;
    return strong ? { hit: true, near: false } : null;
  }
  if (selfK) return null;
  if (minD >= 15 * 15) return null;
  return { hit: false, near: true };
}

// ---------- 躲弹动作库 ----------

// {tr, n, mA, mB, n2}：先以 (mA, tr) 走 n 帧，再以 mB 直行 n2 帧（0 = 一直走），然后停
const PLANS = [];
(function () {
  PLANS.push({ tr: 0, n: 0, mA: 0, mB: 0, n2: 0 });
  for (const mB of [1, -1]) for (const n2 of [0, 10, 22]) PLANS.push({ tr: 0, n: 0, mA: 0, mB, n2 });
  for (const tr of [1, -1]) for (const n of [4, 9, 14, 20, 28, 40]) {
    PLANS.push({ tr, n, mA: 0, mB: 0, n2: 0 });
    for (const pr of [
      [1, 1],
      [-1, -1],
      [0, 1],
      [0, -1],
    ]) {
      for (const n2 of [0, 18]) PLANS.push({ tr, n, mA: pr[0], mB: pr[1], n2 });
    }
  }
})();

const T = { x: 0, y: 0, a: 0, c: 1, s: 0 };
let evDead = 0;
let evMin = 0;
let evSoft = 0;

/**
 * 推演一个动作方案：逐帧模拟车身，按威胁轨迹逐帧比对。
 * 得分越大越好；dead 记录最早死亡帧，minC 记录最近余量（车身外 px）。
 */
function evalPlan(sc, me, P, threats, goal) {
  setT(T, me.x, me.y, me.angle);
  let dead = 0;
  let minC = 99;
  let soft = 0;
  let softMask = 0;
  const nStop = P.n2 ? P.n + P.n2 : 9999;
  let stopped = false;
  for (let k = 1; k <= H; k++) {
    if (k <= P.n) stepTank(sc, T, P.mA, P.tr);
    else if (k <= nStop) stepTank(sc, T, P.mB, 0);
    else if (!stopped) {
      stepTank(sc, T, 0, 0);
      stopped = true;
    }
    const x = T.x;
    const y = T.y;
    for (let i = 0; i < threats.length; i++) {
      const t = threats[i];
      if (k >= t.n) continue;
      const dx = t.xs[k] - x;
      const dy = t.ys[k] - y;
      if (dx * dx + dy * dy > 1600) continue; // 40px 粗筛
      const d = Math.sqrt(dx * dx + dy * dy) - 18;
      if (t.soft) {
        if (d < 3 && !(softMask & (1 << (i & 30)))) {
          softMask |= 1 << (i & 30);
          soft += k < 54 ? 110 - 2 * k : 2;
        }
      } else if (d < SAFE_PAD) {
        dead = k;
        break;
      } else if (d < minC) {
        minC = d;
      }
    }
    if (dead) break;
  }
  let score = dead ? -6000 + dead * 50 : 0;
  score -= soft;
  if (minC < 9) score -= (9 - minC) * 7;
  const mvd = Math.hypot(T.x - me.x, T.y - me.y);
  if (goal.k === 'nav') {
    score -= Math.hypot(T.x - goal.x, T.y - goal.y) * 0.45;
  } else if (goal.k === 'aim') {
    const d = adiff(goal.a, T.a);
    score -= Math.abs(d) * 0.35;
    score -= mvd * 0.12;
  } else {
    score -= mvd * 0.1;
  }
  evDead = dead;
  evMin = minC;
  evSoft = soft;
  return score;
}

const firstMv = (P) => (P.n > 0 ? P.mA : P.mB);
const firstTr = (P) => (P.n > 0 ? P.tr : 0);

// ---------- 集束搜索（动作库全灭时找穿缝路线） ----------

const ACTS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
let beamDead = 0;
let beamSeq = null;
let gMin = 99;

function hitAt(k, x, y, threats) {
  for (let i = 0; i < threats.length; i++) {
    const t = threats[i];
    if (t.soft || k >= t.n) continue;
    const dx = t.xs[k] - x;
    const dy = t.ys[k] - y;
    if (dx * dx + dy * dy > 1600) continue;
    const d = Math.sqrt(dx * dx + dy * dy) - 18;
    if (d < SAFE_PAD) return 1;
    if (d < gMin) gMin = d;
  }
  return 0;
}

function beamSearch(sc, me, threats, goal) {
  let cur = [{ x: me.x, y: me.y, a: me.angle, minC: 99, sc: 0, seq: [] }];
  let lateK = 0;
  let lateSeq = null;
  for (let d = 0; d < BDEP; d++) {
    const next = [];
    for (let ni = 0; ni < cur.length; ni++) {
      const nd = cur[ni];
      for (let ai = 0; ai < 9; ai++) {
        setT(T, nd.x, nd.y, nd.a);
        let dead = 0;
        gMin = nd.minC;
        for (let k = d * SEG + 1; k <= (d + 1) * SEG; k++) {
          stepTank(sc, T, ACTS[ai][0], ACTS[ai][1]);
          if (hitAt(k, T.x, T.y, threats)) {
            dead = k;
            break;
          }
        }
        if (dead) {
          if (dead > lateK) {
            lateK = dead;
            lateSeq = nd.seq.concat(ai);
          }
          continue;
        }
        let score = (gMin < 10 ? gMin : 10) * 6;
        if (goal.k === 'nav') score -= Math.hypot(T.x - goal.x, T.y - goal.y) * 0.1;
        if (nd.seq.length && nd.seq[nd.seq.length - 1] === ai) score += 1.5;
        next.push({
          x: T.x,
          y: T.y,
          a: T.a,
          minC: gMin,
          sc: score,
          seq: nd.seq.concat(ai),
        });
      }
    }
    if (!next.length) {
      beamDead = lateK;
      beamSeq = lateSeq;
      return;
    }
    next.sort((p, q) => q.sc - p.sc);
    const seen = new Set();
    cur = [];
    for (let i = 0; i < next.length && cur.length < BW; i++) {
      const nd = next[i];
      const key =
        ((Math.floor(nd.x / 5) & 1023) * 1024 + (Math.floor(nd.y / 5) & 1023)) * 30 +
        Math.floor((((nd.a % 360) + 360) % 360) / 12);
      if (seen.has(key)) continue;
      seen.add(key);
      cur.push(nd);
    }
  }
  beamDead = 0;
  beamSeq = cur[0].seq;
}

/** 验证锁定序列从 off 帧开始是否仍然安全；返回死亡帧（0 = 安全）。 */
function evalSeq(sc, me, seq, off, threats) {
  setT(T, me.x, me.y, me.angle);
  const n = seq.length * SEG - off;
  gMin = 99;
  for (let k = 1; k <= n; k++) {
    const a = ACTS[seq[Math.floor((off + k - 1) / SEG)]];
    stepTank(sc, T, a[0], a[1]);
    if (hitAt(k, T.x, T.y, threats)) return k;
  }
  for (let k = n + 1; k <= H; k++) {
    if (hitAt(k, T.x, T.y, threats)) return k;
  }
  return 0;
}

// ---------- 导航 ----------

/** 朝 (wx,wy) 开；allowRev 时可倒车。 */
function steerTo(me, wx, wy, allowRev, out) {
  const dx = wx - me.x;
  const dy = wy - me.y;
  const dist = Math.hypot(dx, dy);
  out.mv = 0;
  out.tr = 0;
  if (dist < 2.5) return;
  const ang = Math.atan2(dy, dx) / R;
  let d = adiff(me.angle, ang);
  let dir = 1;
  if (allowRev && Math.abs(d) > 95) {
    d = adiff(me.angle, ang + 180);
    dir = -1;
  }
  const ad = Math.abs(d);
  if (ad > 1.3) out.tr = d > 0 ? 1 : -1;
  if (ad < 32 || (ad < 60 && dist > 60)) out.mv = dir;
}

function navIntent(state, me, tx, ty, allowRev) {
  let wp = null;
  const c = state.wp;
  if (
    c &&
    state.f - c.f < 4 &&
    Math.abs(c.tx - tx) < 10 &&
    Math.abs(c.ty - ty) < 10 &&
    Math.hypot(c.x - me.x, c.y - me.y) > 20
  ) {
    wp = [c.x, c.y];
  } else {
    try {
      wp = nextWaypoint(tx, ty, 4);
    } catch (e) {
      wp = null;
    }
    if (!wp || wp.length !== 2 || !isFinite(wp[0]) || !isFinite(wp[1])) {
      wp = [tx, ty];
    }
    state.wp = { x: wp[0], y: wp[1], tx: tx, ty: ty, f: state.f };
  }
  const des = { mv: 0, tr: 0 };
  steerTo(me, wp[0], wp[1], allowRev, des);
  return { mv: des.mv, tr: des.tr, goal: { k: 'nav', x: wp[0], y: wp[1] } };
}

// ---------- 主决策 ----------

function think(obs, state) {
  const out = idle();
  if (!obs || obs.phase !== 'playing') return out;

  const tanks = obs.tanks || [];
  let me = null;
  for (let i = 0; i < tanks.length; i++) {
    if (tanks[i].me) {
      me = tanks[i];
      break;
    }
  }
  if (!me || !me.alive) return out;

  if (!state.round || state.round !== obs.round) {
    const src = obs.walls || [];
    const walls = [];
    for (let i = 0; i < src.length; i++) {
      const w = src[i];
      walls.push([
        Math.min(w[0], w[2]),
        Math.min(w[1], w[3]),
        Math.max(w[0], w[2]),
        Math.max(w[1], w[3]),
      ]);
    }
    const arena = obs.arena || { width: 1280, height: 800 };
    state.round = obs.round;
    state.sc = buildScene(walls, arena.width, arena.height);
    state.t = 0;
    state.f = 0;
    state.quiet = 0;
    state.flankUntil = -1;
    state.trk = {};
    state.stuck = 0;
    state.unstuckUntil = -1;
    state.unstuckDir = 1;
    state.targetId = null;
    state.px = me.x;
    state.py = me.y;
    state.lastMv = 0;
    state.lastTr = 0;
    state.scK = new Int16Array(NSLOT);
    state.scF = new Int32Array(NSLOT);
    state.scF.fill(-9999);
    state.scId = new Int16Array(NSLOT);
    state.scPtr = 0;
    state.solSlot = -1;
    state.wp = null;
    state.bseq = null;
    state.bseqF = 0;
  }
  const sc = state.sc;
  state.t += DT;
  state.f += 1;
  const f = state.f;

  const enemies = [];
  for (let i = 0; i < tanks.length; i++) {
    const tk = tanks[i];
    if (!tk.me && tk.alive) enemies.push(tk);
  }
  if (enemies.length === 0) return out;

  // ---- 目标：最近且视线可达的敌人，15px 粘滞 ----
  let target = null;
  let bestScore = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    const los = losClear(sc, me.x, me.y, e.x, e.y, 6);
    let s = d + (los ? 0 : 420);
    if (e.id === state.targetId) s -= 15;
    if (s < bestScore) {
      bestScore = s;
      target = e;
    }
  }
  state.targetId = target.id;

  // ---- 敌车速度：只在连续 0.3s 稳定直行时做提前量 ----
  // 敌车速度直接取 obs 的油门 + 朝向（瞬时值，比 0.3s 窗口平均准得多）
  const vel = {};
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const sp = e.throttle === 'forward' ? 110 : e.throttle === 'backward' ? -110 : 0;
    vel[e.id] = { vx: Math.cos(e.angle * R) * sp, vy: Math.sin(e.angle * R) * sp };
  }

  // ---- 双方装填倒计时：由 canFire 的跳变推算（开火后下一帧变 false，约 30 帧）----
  const cds = state.cds || (state.cds = {});
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const p = cds[e.id];
    cds[e.id] = e.canFire ? 0 : p ? Math.max(1, p - 1) : 29;
  }
  const mCd = me.canFire ? 0 : state.mCd ? Math.max(1, state.mCd - 1) : 29;
  state.mCd = mCd;

  // ---- 脱困计时 ----
  const moved = Math.hypot(me.x - state.px, me.y - state.py);
  if (state.lastMv !== 0 && moved < 0.4) state.stuck += DT;
  else state.stuck = Math.max(0, state.stuck - DT * 3);
  state.px = me.x;
  state.py = me.y;
  if (state.stuck > 0.6) {
    state.stuck = 0;
    state.unstuckUntil = state.t + 0.55;
    state.unstuckDir = Math.random() < 0.5 ? 1 : -1;
  }

  // ---- 来弹威胁：真实子弹 + 敌车炮口假想弹道 ----
  const threats = [];
  resetTracks();
  const bullets = obs.bullets || [];
  for (let i = 0; i < bullets.length && threats.length < 4; i++) {
    const b = bullets[i];
    // 自己刚打出的子弹 0 次反弹，不可能击中自己
    if (b.owner === obs.me && b.bounces_left >= MAX_BOUNCE) continue;
    if (Math.hypot(b.x - me.x, b.y - me.y) > 540) continue;
    const tr = threatTrace(sc, b.x, b.y, b.vx, b.vy, b.bounces_left, H);
    if (minDist2(tr, me.x, me.y) < THREAT_R2) threats.push(tr);
  }
  for (let i = 0; i < enemies.length && threats.length < 6; i++) {
    const e = enemies[i];
    if (Math.hypot(e.x - me.x, e.y - me.y) > 330) continue;
    const c = Math.cos(e.angle * R);
    const s = Math.sin(e.angle * R);
    const tr = threatTrace(sc, e.x + MUZZLE * c, e.y + MUZZLE * s, c * BS, s * BS, MAX_BOUNCE, 62);
    const md = minDist2(tr, me.x, me.y);
    if (md < 900) {
      // 敌车冷却就绪、炮线已经压着我（±20px）：这一枪随时会来，按真实威胁处理，
      // 躲弹搜索会提前离开炮线，而不是等子弹出膛才反应（近距那时已来不及）。
      tr.soft = true;
      threats.push(tr);
    }
  }

  // ---- 瞄准槽扫描 ----
  const base = ((me.angle % TURN) + TURN) % TURN;
  const slot0 = ((Math.round((me.angle - base) / TURN) % NSLOT) + NSLOT) % NSLOT;
  let sol = -1;
  let solCost = 1e9;
  const per = enemies.length >= 4 ? 7 : 10;
  for (let q = 0; q < per; q++) {
    evalSlot(sc, state, me, enemies, vel, state.scPtr, base);
    state.scPtr = (state.scPtr + 1) % NSLOT;
  }
  for (let n = 0; n < NSLOT; n++) {
    if (!state.scK[n] || f - state.scF[n] > 18) continue;
    let dn = Math.abs(n - slot0);
    if (dn > NSLOT / 2) dn = NSLOT - dn;
    const cost = state.scK[n] + dn * 1.2 + (n === state.solSlot ? -6 : 0);
    if (cost < solCost) {
      solCost = cost;
      sol = n;
    }
  }
  if (sol >= 0 && state.scF[sol] !== f) {
    evalSlot(sc, state, me, enemies, vel, sol, base);
    if (!state.scK[sol]) {
      sol = -1;
      solCost = 1e9;
    }
  }
  // 直视目标时，把正对它的两个槽也立即刷新（最常用的解）
  if (target && (f & 1) === 0) {
    const dB0 = Math.hypot(target.x - me.x, target.y - me.y);
    if (dB0 < 420 && losClear(sc, me.x, me.y, target.x, target.y, 3)) {
      const a = Math.atan2(target.y - me.y, target.x - me.x) / R;
      const n1 = ((Math.floor((a - base) / TURN) % NSLOT) + NSLOT) % NSLOT;
      const n2 = (n1 + 1) % NSLOT;
      for (let q = 0; q < 2; q++) {
        const n = q === 0 ? n1 : n2;
        if (state.scF[n] !== f) evalSlot(sc, state, me, enemies, vel, n, base);
        if (state.scK[n]) {
          let dn = Math.abs(n - slot0);
          if (dn > NSLOT / 2) dn = NSLOT - dn;
          const cost = state.scK[n] + dn * 1.2;
          if (cost < solCost) {
            solCost = cost;
            sol = n;
          }
        }
      }
    }
  }
  state.solSlot = sol;
  const solAng = sol >= 0 ? base + TURN * sol : 0;
  const solK = sol >= 0 ? state.scK[sol] : 0;

  // ---- 意图：瞄准 / 绕后 / 逼近 / 脱困 ----
  const dB = Math.hypot(target.x - me.x, target.y - me.y);
  let mv = 0;
  let tr = 0;
  let goal = { k: 'hold' };

  if (state.t < state.unstuckUntil) {
    mv = -1;
    tr = state.unstuckDir;
    goal = { k: 'hold' };
  } else if (state.t < state.flankUntil) {
    // 绕后：绕到敌车车尾轴线上
    const hx = Math.cos(target.angle * R);
    const hy = Math.sin(target.angle * R);
    const fi = navIntent(state, me, target.x - hx * 75, target.y - hy * 75, true);
    mv = fi.mv;
    tr = fi.tr;
    goal = fi.goal;
  } else {
    // 子弹口径（4px）的视线：敌人能顺着这条路打我，我就该沿这条路瞄，而不是绕路逼近
    const los = losClear(sc, me.x, me.y, target.x, target.y, 4);
    // 决斗判断：对枪时停车瞄准最危险——开火后装填的 30 帧里继续停着，对方的回击弹
    // 沿我车头方向飞来，前进后退都躲不开。所以：我在装填而对方马上能开火 → 先躲；
    // 双方都能开火但对方会先对准（近距）→ 也先躲。躲 = 车头转向垂直于对方炮线并移动，
    // 让它的任何一枪都能靠「继续 / 反向」闪开；等它开火进入装填，再转身开火。
    const eCd = cds[target.id];
    const lineA = Math.atan2(me.y - target.y, me.x - target.x) / R; // 敌 → 我
    const tolDeg = Math.asin(Math.min(1, 18 / Math.max(dB, 1))) / R; // 对方炮误差在此内就能打中我
    const eAlign = (Math.abs(adiff(target.angle, lineA)) - tolDeg) / TURN; // 对方还要几帧能开火
    let duel = 0;
    if (los && dB <= 320 && enemies.length === 1) {
      if (mCd > 4 && eCd <= 6) duel = 2;
      else if (
        me.canFire &&
        eCd === 0 &&
        dB < 240 &&
        (sol < 0 || Math.abs(adiff(me.angle, solAng)) / TURN > eAlign + 2)
      ) {
        duel = 2;
      }
    }
    if (!los) {
      const fi = navIntent(state, me, target.x, target.y, false);
      mv = fi.mv;
      tr = fi.tr;
      goal = fi.goal;
    } else if (duel === 2) {
      // 四个躲避朝向：垂直于炮线 ±10°，前进 / 倒车各两种；选转向最少且不顶墙的
      let bestC = 1e9;
      for (let q = 0; q < 4; q++) {
        const a = lineA + (q < 2 ? 80 : 100) * (q % 2 === 0 ? 1 : -1);
        const m = q < 2 ? 1 : -1;
        let c = Math.abs(adiff(me.angle, a));
        const mx = me.x + Math.cos(a * R) * 30 * m;
        const my = me.y + Math.sin(a * R) * 30 * m;
        if (hitWalls(sc, mx, my, TANK_R)) c += 120;
        if (c < bestC) {
          bestC = c;
          const d = adiff(me.angle, a);
          tr = d > 1.3 ? 1 : d < -1.3 ? -1 : 0;
          mv = Math.abs(d) < 60 ? m : 0;
          goal = { k: 'aim', a: a };
        }
      }
    } else if (sol >= 0 && solK <= 190) {
      const err = adiff(me.angle, solAng);
      tr = err > 1.3 ? 1 : err < -1.3 ? -1 : 0;
      // 已大致对正、且不是贴脸速射时，边瞄边压上缩短飞行时间
      if (
        Math.abs(err) <= 6 &&
        solK > 55 &&
        solK < 160 &&
        dB > 150 &&
        enemies.length + 1 <= 3
      ) {
        mv = 1;
      } else if (dB < 80 && Math.abs(err) > 12) {
        mv = -1;
      }
      goal = { k: 'aim', a: solAng };
    } else {
      const fi = navIntent(state, me, target.x, target.y, false);
      mv = fi.mv;
      tr = fi.tr;
      goal = fi.goal;
    }
  }

  // ---- 躲弹：先验证「按意图走」是否安全，不安全才搜索动作库 ----
  if (threats.length) {
    let turnN = 8;
    if (goal.k === 'aim') {
      turnN = Math.round(Math.abs(adiff(goal.a, me.angle)) / TURN);
      if (turnN > 48) turnN = 48;
    }
    const gate = {
      tr: tr,
      n: tr ? turnN : mv ? 12 : 0,
      mA: mv,
      mB: goal.k === 'aim' ? 0 : mv,
      n2: 0,
    };
    let bestSc = evalPlan(sc, me, gate, threats, goal);
    // 只有真实来弹才算危险：敌车炮口假想弹道只参与动作打分，
    // 不能因为「被瞄准」就放弃射机（本引擎里对枪时先开火更有利）。
    const unsafe = evDead || evMin < 7;
    const gateDead = evDead;
    let follow = false;
    if (!gateDead) state.bseq = null;
    else if (state.bseq) {
      const off = f - state.bseqF;
      if (off < state.bseq.length * SEG && !evalSeq(sc, me, state.bseq, off, threats)) {
        const a = ACTS[state.bseq[Math.floor(off / SEG)]];
        mv = a[0];
        tr = a[1];
        follow = true;
      } else {
        state.bseq = null;
      }
    }
    if (!follow && unsafe) {
      bestSc += 5;
      let bDead = gateDead;
      for (let p = 0; p < PLANS.length; p++) {
        const P = PLANS[p];
        let score = evalPlan(sc, me, P, threats, goal);
        const m1 = firstMv(P);
        const t1 = firstTr(P);
        if (m1 === state.lastMv && t1 === state.lastTr) score += 3;
        if (score > bestSc) {
          bestSc = score;
          mv = m1;
          tr = t1;
          bDead = evDead;
          // 已经找到全程安全且余量充足的方案，不必再扫完整个动作库
          if (evDead === 0 && evMin >= 3) break;
        }
      }
      if (bDead && bDead < 30) {
        beamSearch(sc, me, threats, goal);
        if (beamSeq && (!beamDead || beamDead > bDead + 2)) {
          const a0 = ACTS[beamSeq[0]];
          mv = a0[0];
          tr = a0[1];
          state.bseq = beamSeq;
          state.bseqF = f;
          bDead = beamDead;
        }
      }
    }
  }

  // ---- 输出按键 ----
  out.left = tr < 0;
  out.right = tr > 0;
  out.up = mv > 0;
  out.down = mv < 0;

  // ---- 开火：用本 tick 结束时的位姿复核，任何时候都复核 ----
  if (me.canFire) {
    const pose = predictPose(sc, me, tr, mv);
    const info = fireInfo(sc, pose, enemies, vel, f);
    if (info) out.fire = true;
  }

  // ---- 对峙计时：近距有射线、冷却就绪却打不出去 ----
  const losNow = losClear(sc, me.x, me.y, target.x, target.y, 6);
  if (out.fire) state.quiet = 0;
  else if (losNow && dB <= 200 && me.canFire) state.quiet += DT;
  else state.quiet = 0;
  if (state.quiet > 2.0) {
    state.quiet = 0;
    state.flankUntil = state.t + 2.5;
  }

  state.lastMv = mv;
  state.lastTr = tr;
  return out;
}
