/*
 * doubao 坦克策略
 *
 * 一、怎样识别一次可命中的直射：
 *   每个 tick 先按引擎顺序预测「转完 2.5°、走完 1.83px」后的车体位姿，炮口取车头前 20px。
 *   炮口不碰墙、视线通畅后，用解析式射线-圆求交同时检查敌车当前中心、以及按其车头方向
 *   前进/倒车一个弹道飞行时间后的两个可达端点；弹道落在 17.5px 命中半径内即开火。
 *   自伤只对反弹过（bounce≥1）的弹道段判定，0 次反弹的己方子弹不会伤到自己。
 *
 * 二、近距离对峙怎样打破：
 *   累计「视线通、距离 ≤200px、冷却就绪却没开火」的安静时长；超过约 2s 就进入绕后状态，
 *   沿导航网格开到敌车车尾 75px 的轴线上再恢复射击；贴脸（<100px）时先倒车拉开到安全距离，
 *   不在原地前后反复挪动拖超时平局。
 *
 * 三、没有射机时怎样换位：
 *   视线被墙挡住时用 nextWaypoint 逼近最近敌人；瞄准偏差大先原地转向；位置约 0.6s 不动则
 *   倒车并转向脱困。来弹威胁时对 9 组油门×转向推演 40 tick，选最安全且仍尽量对准敌车的动作；
 *   动作选定后再用新位姿复核开火，躲避分支不整体关火。
 */

const R = Math.PI / 180;
const DT = 1 / 60;
const TURN_STEP = 150 / 60; // 每 tick 转向量（度）
const MOVE_STEP = 110 / 60; // 每 tick 位移（px）
const MUZZLE = 20;
const BS = 320; // 子弹速度
const BR = 4; // 子弹半径
const TANK_R = 14;
const WALL_HALF = 4;
const PAD = BR + WALL_HALF; // 墙体碰撞盒外扩
const HIT_R = 17.5; // 命中判定半径（略保守于 18）
const HIT_R2 = HIT_R * HIT_R;
const SELF_R2 = 22 * 22; // 反弹自伤判定半径
const SAFE_R2 = 21 * 21; // 躲弹安全半径
const THREAT_R2 = 27 * 27; // 触发躲弹的来弹半径
const MAX_BOUNCE = 5;
const SHOT_T = 2.0; // 开火弹道最长推演时间（秒）≈ 640px
const THREAT_T = 1.0; // 来弹威胁推演时间（秒）
const GRID = 64; // 墙段索引格边长 px
const NEAR_WALL = 34; // 炮口前方这么近就有墙时拒射，避免立刻反弹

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
  const l2 = vx * vx + vy * vy;
  let t = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

function init(info) {
  return undefined;
}

// ---------- 场景预处理：墙段碰撞盒 + 网格索引 ----------

function buildScene(walls, w, h) {
  const boxes = [];
  for (let i = 0; i < walls.length; i++) {
    const wl = walls[i];
    const x1 = Math.min(wl[0], wl[2]);
    const y1 = Math.min(wl[1], wl[3]);
    const x2 = Math.max(wl[0], wl[2]);
    const y2 = Math.max(wl[1], wl[3]);
    boxes.push({
      x1: x1 - PAD,
      y1: y1 - PAD,
      x2: x2 + PAD,
      y2: y2 + PAD,
      axis: x1 === x2 ? 1 : 2, // 1=竖墙翻 vx，2=横墙翻 vy
    });
  }
  const cols = Math.ceil(w / GRID) + 2;
  const rows = Math.ceil(h / GRID) + 2;
  const cells = new Array(cols * rows);
  for (let i = 0; i < cells.length; i++) cells[i] = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const c0 = Math.max(0, Math.floor(b.x1 / GRID));
    const c1 = Math.min(cols - 1, Math.floor(b.x2 / GRID));
    const r0 = Math.max(0, Math.floor(b.y1 / GRID));
    const r1 = Math.min(rows - 1, Math.floor(b.y2 / GRID));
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

// 收集线段经过格子里的碰撞盒索引，写入 sc.buf，返回数量（去重）。
function nearBoxesSeg(sc, x1, y1, x2, y2) {
  const gen = (sc.gen += 1);
  const stamp = sc.stamp;
  const cells = sc.cells;
  const cols = sc.cols;
  const rows = sc.rows;
  const out = sc.buf;
  let n = 0;
  const addCell = (r, c) => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) return;
    const list = cells[r * cols + c];
    for (let k = 0; k < list.length; k++) {
      const id = list[k];
      if (stamp[id] === gen) continue;
      stamp[id] = gen;
      out[n++] = id;
    }
  };

  let cx = Math.floor(x1 / GRID);
  let cy = Math.floor(y1 / GRID);
  const ex = Math.floor(x2 / GRID);
  const ey = Math.floor(y2 / GRID);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tdx = dx !== 0 ? Math.abs(GRID / dx) : Infinity;
  const tdy = dy !== 0 ? Math.abs(GRID / dy) : Infinity;
  let tmx = dx > 0 ? ((cx + 1) * GRID - x1) / dx : dx < 0 ? (cx * GRID - x1) / dx : Infinity;
  let tmy = dy > 0 ? ((cy + 1) * GRID - y1) / dy : dy < 0 ? (cy * GRID - y1) / dy : Infinity;
  addCell(cy, cx);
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
    addCell(cy, cx);
  }
  return n;
}

// 圆是否碰墙（只查附近格子）。
function hitWalls(sc, x, y, r) {
  const lim = (r + WALL_HALF) * (r + WALL_HALF);
  const n = nearBoxesSeg(sc, x - r, y - r, x + r, y + r);
  const boxes = sc.boxes;
  for (let i = 0; i < n; i++) {
    const b = boxes[sc.buf[i]];
    const ax = b.x1 + PAD;
    const ay = b.y1 + PAD;
    const cx = b.x2 - PAD;
    const cy = b.y2 - PAD;
    if (ptSeg2(x, y, ax, ay, cx, cy) < lim) return true;
  }
  return false;
}

// 两点之间视线是否被墙挡住。
function losClear(sc, x1, y1, x2, y2, margin) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(d / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (hitWalls(sc, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, margin)) return false;
  }
  return true;
}

// 射线与单个碰撞盒求交，返回进入距离（无命中为 Infinity）。
function slabT(b, px, py, dx, dy) {
  let tmin = -Infinity;
  let tmax = Infinity;
  if (dx > -1e-9 && dx < 1e-9) {
    if (px < b.x1 || px > b.x2) return Infinity;
  } else {
    let t1 = (b.x1 - px) / dx;
    let t2 = (b.x2 - px) / dx;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
  }
  if (dy > -1e-9 && dy < 1e-9) {
    if (py < b.y1 || py > b.y2) return Infinity;
  } else {
    let t1 = (b.y1 - py) / dy;
    let t2 = (b.y2 - py) / dy;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
  }
  if (tmax < 0 || tmin > tmax) return Infinity;
  return tmin > 0 ? tmin : 0;
}

// 解析式弹道：按 speed×DT 采样、逐面墙反射，返回采样点与到达时刻。
function tracePath(sc, x, y, aDeg, maxT, maxBounce, speed) {
  const r = aDeg * R;
  let dx = Math.cos(r);
  let dy = Math.sin(r);
  let px = x;
  let py = y;
  let bounces = 0;
  let t = 0;
  const spd = speed > 0 ? speed : BS;
  const seg = Math.max(1.5, spd * DT);
  const xs = [];
  const ys = [];
  const ts = [];
  const bs = [];
  for (let guard = 0; guard < 24 && t < maxT; guard++) {
    const remain = spd * (maxT - t);
    const n = nearBoxesSeg(sc, px, py, px + dx * remain, py + dy * remain);
    let best = remain;
    for (let i = 0; i < n; i++) {
      const ht = slabT(sc.boxes[sc.buf[i]], px, py, dx, dy);
      if (ht > 1e-6 && ht < best) best = ht;
    }
    const segs = Math.max(1, Math.ceil(best / seg));
    for (let k = 1; k <= segs; k++) {
      const d = (k * best) / segs;
      xs.push(px + dx * d);
      ys.push(py + dy * d);
      ts.push(t + d / spd);
      bs.push(bounces);
    }
    if (best >= remain) break;
    px += dx * best;
    py += dy * best;
    t += best / spd;
    let flipX = false;
    let flipY = false;
    const m = nearBoxesSeg(sc, px - 2 * PAD, py - 2 * PAD, px + 2 * PAD, py + 2 * PAD);
    for (let i = 0; i < m; i++) {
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
    if (bounces > maxBounce) break;
    px += dx * 0.3;
    py += dy * 0.3;
  }
  return { xs: xs, ys: ys, ts: ts, bs: bs, n: xs.length };
}

// 射线-圆求交：返回命中距离，未命中返回 -1。
function rayCircle(mx, my, ux, uy, cx, cy, rad) {
  const dx = cx - mx;
  const dy = cy - my;
  const tca = dx * ux + dy * uy;
  if (tca < 0) return -1;
  const d2 = dx * dx + dy * dy - tca * tca;
  const r2 = rad * rad;
  if (d2 > r2) return -1;
  const thi = tca + Math.sqrt(r2 - d2);
  return thi > 0 ? thi : -1;
}

// ---------- 主决策 ----------

function decide(obs, state) {
  state = state || {};
  try {
    return think(obs, state);
  } catch (e) {
    return idle();
  }
}

function think(obs, state) {
  const out = idle();
  if (!obs || obs.phase !== 'playing') return out;

  const tanks = obs.tanks || [];
  let me = null;
  for (let i = 0; i < tanks.length; i++) {
    if (tanks[i].me || tanks[i].id === obs.me) { me = tanks[i]; break; }
  }
  if (!me || !me.alive) return out;

  // 每回合重建场景缓存
  if (!state.sc || state.round !== obs.round) {
    const src = obs.walls || [];
    const walls = [];
    for (let i = 0; i < src.length; i++) {
      const w = src[i];
      walls.push([Math.min(w[0], w[2]), Math.min(w[1], w[3]), Math.max(w[0], w[2]), Math.max(w[1], w[3])]);
    }
    const arena = obs.arena || { width: 1280, height: 800 };
    state.round = obs.round;
    state.sc = buildScene(walls, arena.width, arena.height);
    state.t = 0;
    state.quiet = 0;
    state.flankUntil = -1;
    state.trk = {};
    state.stuck = 0;
    state.unstuckUntil = -1;
    state.unstuckDir = 1;
    state.targetId = null;
    state.px = me.x;
    state.py = me.y;
    state.lastThrottle = 0;
    state.lastFireT = -1;
    state.orbitSide = 1;
  }
  const sc = state.sc;
  state.t += DT;

  const enemies = [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (t && !t.me && t.id !== obs.me && t.alive) enemies.push(t);
  }
  if (enemies.length === 0) return out;

  // ---- 目标选择：最近且视线可达的敌人，带少量粘滞 ----
  let target = null;
  let bestScore = Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    const los = losClear(sc, me.x, me.y, e.x, e.y, 6);
    let s = d + (los ? 0 : 420);
    if (e.id === state.targetId) s -= 15;
    if (s < bestScore) { bestScore = s; target = e; }
  }
  state.targetId = target.id;

  // ---- 敌车速度：0.3s 平均位移，抖动目标自然归零；稳定直行才加提前量 ----
  const vel = {};
  for (let i = 0; i < enemies.length; i++) vel[enemies[i].id] = enemyVel(enemies[i], state);
  const tv = vel[target.id];
  const dRaw = Math.hypot(target.x - me.x, target.y - me.y);
  const tFly = dRaw / BS;
  const aimX = target.x + (tv.active ? tv.vx * tFly : 0);
  const aimY = target.y + (tv.active ? tv.vy * tFly : 0);
  const aimB = Math.atan2(aimY - me.y, aimX - me.x) / R;

  // ---- 卡死检测：油门在动但位置几乎不变 ----
  const moved = Math.hypot(me.x - state.px, me.y - state.py);
  if (state.lastThrottle !== 0 && moved < 0.4) state.stuck += DT;
  else state.stuck = Math.max(0, state.stuck - DT * 3);
  state.px = me.x;
  state.py = me.y;
  if (state.stuck > 0.6) {
    state.stuck = 0;
    state.unstuckUntil = state.t + 0.55;
    state.unstuckDir = -state.unstuckDir;
  }

  // ---- 来弹威胁推演（含己方反弹中的子弹）----
  let danger = false;
  let threats = null;
  const bullets = obs.bullets || [];
  const threatTicks = Math.ceil(THREAT_T / DT);
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    // 自己刚打出、0 次反弹的子弹不可能击中自己
    if (b.owner === obs.me && b.bounces_left >= MAX_BOUNCE) continue;
    const spd = Math.hypot(b.vx, b.vy) || BS;
    const tr = tracePath(sc, b.x, b.y, Math.atan2(b.vy, b.vx) / R, THREAT_T, b.bounces_left, spd);
    let minD2 = Infinity;
    const n = Math.min(tr.n, threatTicks);
    for (let k = 0; k < n; k++) {
      const dx = tr.xs[k] - me.x;
      const dy = tr.ys[k] - me.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) minD2 = d2;
    }
    if (minD2 < THREAT_R2) {
      danger = true;
      if (!threats) threats = [];
      if (threats.length < 4) { tr.n = n; threats.push(tr); }
    }
  }

  // ---- 选动作：有威胁躲弹，否则战术机动 ----
  const plan = danger && threats
    ? dodgePlan(me, sc, threats, aimB)
    : tacticalPlan(me, target, aimB, state, sc);

  out.left = plan.turn < 0;
  out.right = plan.turn > 0;
  out.up = plan.throttle > 0;
  out.down = plan.throttle < 0;
  state.lastThrottle = plan.throttle;

  // ---- 开火：用本 tick 结束时的位姿复核，任何分支都复核 ----
  if (me.canFire) {
    const pose = predictPose(me, plan.turn, plan.throttle, sc);
    if (shotHitsEnemy(pose, enemies, vel, sc)) {
      out.fire = true;
      state.lastFireT = state.t;
    }
  }

  // ---- 对峙计时：近距有射线、冷却就绪却打不出去 ----
  const losNow = losClear(sc, me.x, me.y, target.x, target.y, 6);
  if (out.fire) state.quiet = 0;
  else if (losNow && dRaw <= 200 && me.canFire) state.quiet += DT;
  else state.quiet = 0;
  if (state.quiet > 2.0) {
    state.quiet = 0;
    state.flankUntil = state.t + 2.5;
  }

  return out;
}

// 敌车速度记录：0.3s 窗口平均位移。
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

// 本 tick 结束时的位姿：先转向、再沿新朝向移动，顺序与引擎一致。
function predictPose(me, turn, throttle, sc) {
  const a = wrap360(me.angle + turn * TURN_STEP);
  const ar = a * R;
  let x = me.x;
  let y = me.y;
  if (throttle !== 0) {
    const dx = Math.cos(ar) * MOVE_STEP * throttle;
    const dy = Math.sin(ar) * MOVE_STEP * throttle;
    if (!hitWalls(sc, x + dx, y, TANK_R)) x += dx;
    if (!hitWalls(sc, x, y + dy, TANK_R)) y += dy;
  }
  return { x: x, y: y, a: a };
}

// 开火判定：炮口不碰墙、反弹不回自己、弹道能命中任一敌车。
function shotHitsEnemy(pose, enemies, vel, sc) {
  const ar = pose.a * R;
  const ux = Math.cos(ar);
  const uy = Math.sin(ar);
  const mx = pose.x + ux * MUZZLE;
  const my = pose.y + uy * MUZZLE;
  if (hitWalls(sc, mx, my, BR)) return false;

  // 自伤：只检查反弹后的弹道段是否回到自己车身附近
  const tr = tracePath(sc, mx, my, pose.a, 0.9, MAX_BOUNCE, BS);
  for (let i = 0; i < tr.n; i++) {
    if (tr.bs[i] >= 1) {
      const dx = tr.xs[i] - pose.x;
      const dy = tr.ys[i] - pose.y;
      if (dx * dx + dy * dy < SELF_R2) return false;
    }
  }

  // 直射：解析射线-圆求交，检查中心与车头/车尾可达端点
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const v = vel[e.id];
    const vx = v && v.active ? v.vx : 0;
    const vy = v && v.active ? v.vy : 0;
    const dE = Math.hypot(e.x - mx, e.y - my);
    const tE = Math.max(0, (dE - MUZZLE) / BS);
    const ex = Math.cos(e.angle * R);
    const ey = Math.sin(e.angle * R);
    const reach = 110 * tE;
    const pts = [
      [e.x + vx * tE, e.y + vy * tE],
      [e.x + ex * reach, e.y + ey * reach],
      [e.x - ex * reach, e.y - ey * reach],
    ];
    for (let p = 0; p < pts.length; p++) {
      const px = pts[p][0];
      const py = pts[p][1];
      if (!losClear(sc, mx, my, px, py, BR)) continue;
      const hit = rayCircle(mx, my, ux, uy, px, py, HIT_R);
      if (hit > 0 && hit <= 640) return true;
    }
  }

  // 反弹命中采样：弹道经反射后扫过敌车当前/预测位置
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const v = vel[e.id];
    const vx = v && v.active ? v.vx : 0;
    const vy = v && v.active ? v.vy : 0;
    for (let i = 0; i < tr.n; i++) {
      const tt = tr.ts[i];
      const dx = tr.xs[i] - (e.x + vx * tt);
      const dy = tr.ys[i] - (e.y + vy * tt);
      if (dx * dx + dy * dy < HIT_R2) return true;
    }
  }
  return false;
}

function navPoint(me, gx, gy) {
  let wp = null;
  try {
    wp = nextWaypoint(gx, gy, 3);
  } catch (e) {
    wp = null;
  }
  if (wp && wp.length === 2 && isFinite(wp[0]) && isFinite(wp[1])) {
    return { x: wp[0], y: wp[1] };
  }
  return { x: gx, y: gy };
}

// 无威胁时的动作：脱困 > 绕后 > 寻路 > 对准控距。
function tacticalPlan(me, target, aimB, state, sc) {
  if (state.t < state.unstuckUntil) {
    return { turn: state.unstuckDir, throttle: -1 };
  }

  if (state.t < state.flankUntil) {
    // 绕到敌车车尾轴线上
    const hx = Math.cos(target.angle * R);
    const hy = Math.sin(target.angle * R);
    const pt = navPoint(me, target.x - hx * 75, target.y - hy * 75);
    const e2 = adiff(me.angle, Math.atan2(pt.y - me.y, pt.x - me.x) / R);
    return {
      turn: e2 > 1.2 ? 1 : e2 < -1.2 ? -1 : 0,
      throttle: Math.abs(e2) < 55 ? 1 : 0,
    };
  }

  const los = losClear(sc, me.x, me.y, target.x, target.y, 6);
  const dB = Math.hypot(target.x - me.x, target.y - me.y);
  const err = adiff(me.angle, aimB);

  if (!los) {
    const pt = navPoint(me, target.x, target.y);
    const e2 = adiff(me.angle, Math.atan2(pt.y - me.y, pt.x - me.x) / R);
    return {
      turn: e2 > 1.2 ? 1 : e2 < -1.2 ? -1 : 0,
      throttle: Math.abs(e2) < 55 ? 1 : 0,
    };
  }

  const turn = err > 0.9 ? 1 : err < -0.9 ? -1 : 0;
  let throttle;
  if (Math.abs(err) > 12) {
    // 大偏差：原地转，远距离才边走边转
    throttle = dB > 340 ? 1 : 0;
  } else if (dB > 210) {
    throttle = 1;
  } else if (dB < 100) {
    throttle = -1;
  } else {
    // 中距离：沿切线方向小幅环绕，避免站成静态靶子
    throttle = 0;
    const side = state.orbitSide;
    const orbitA = aimB + side * 40;
    const eOrbit = adiff(me.angle, orbitA);
    if (Math.abs(eOrbit) < 30) throttle = 1;
    // 贴墙时换边
    const px = me.x + Math.cos(me.angle * R) * 30;
    const py = me.y + Math.sin(me.angle * R) * 30;
    if (hitWalls(sc, px, py, TANK_R + 2)) state.orbitSide = -side;
  }
  if (throttle === 1) {
    const px = me.x + Math.cos(me.angle * R) * 30;
    const py = me.y + Math.sin(me.angle * R) * 30;
    if (hitWalls(sc, px, py, TANK_R + 2)) throttle = 0;
  }
  return { turn: turn, throttle: throttle };
}

// 有来弹时：9 组动作里选安全且仍尽量对准敌车的。
function dodgePlan(me, sc, threats, aimB) {
  let best = { turn: 0, throttle: 0 };
  let bestScore = -Infinity;
  for (let ti = -1; ti <= 1; ti++) {
    for (let th = -1; th <= 1; th++) {
      const sim = simMove(me, ti, th, sc, 40);
      let minD2 = Infinity;
      for (let k = 0; k < threats.length; k++) {
        const tr = threats[k];
        const n = Math.min(tr.n, 40);
        for (let t = 0; t < n; t++) {
          const dx = sim.xs[t] - tr.xs[t];
          const dy = sim.ys[t] - tr.ys[t];
          const d2 = dx * dx + dy * dy;
          if (d2 < minD2) minD2 = d2;
        }
      }
      const align = Math.abs(adiff(sim.angle0, aimB));
      let score;
      if (minD2 >= SAFE_R2) {
        score = 1000 - align * 3 + Math.min(minD2, 2500) * 0.004;
      } else {
        score = -500 + minD2 * 0.01;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { turn: ti, throttle: th };
      }
    }
  }
  return best;
}

// 推演一组动作：前 14 tick 保持转向，之后沿当前朝向直行。
function simMove(me, turn, throttle, sc, ticks) {
  let a = me.angle;
  let x = me.x;
  let y = me.y;
  let angle0 = 0;
  const xs = [];
  const ys = [];
  for (let t = 0; t < ticks; t++) {
    const td = t < 14 ? turn : 0;
    a = wrap360(a + td * TURN_STEP);
    if (t === 0) angle0 = a;
    if (throttle !== 0) {
      const ar = a * R;
      const dx = Math.cos(ar) * MOVE_STEP * throttle;
      const dy = Math.sin(ar) * MOVE_STEP * throttle;
      if (!hitWalls(sc, x + dx, y, TANK_R)) x += dx;
      if (!hitWalls(sc, x, y + dy, TANK_R)) y += dy;
    }
    xs.push(x);
    ys.push(y);
  }
  return { xs: xs, ys: ys, angle0: angle0 };
}
