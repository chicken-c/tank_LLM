/*
 * claude-opus-5.5 坦克策略
 *
 * 整体思路：
 * 1. 怎样识别一次可命中的直射：每 tick 先算「本 tick 转完、走完」的位姿（转向按 2.5°
 *    量化、位移按 1.83px），从炮口（车头前 20px）发出解析式射线——墙段用 AABB 求交、
 *    逐次反射，最多 5 次反弹、最长 2s，沿弹道每 1/60s 采样。弹道经过敌车车身 17.5px
 *    内、炮口不在墙里、反弹后不会回到自己 21px 内，就本 tick 返回 fire:true。
 *    敌人抖动时按当前位置判定（不追瞬时速度）；只有连续 0.3s 稳定直行才加提前量。
 * 2. 近距离对峙怎样打破：200px 内视线通、冷却就绪却连续 2s 打不出一枪，就切到绕后
 *    ——以敌车车尾 75px 处为目标走 nav 网格、绕到车头轴线，再恢复射击。
 * 3. 没有射机时怎样换位：视线被挡就沿 nextWaypoint 逼近最近敌人；炮口偏差大就原地
 *    转向（远距离才边走边转）；位置 0.6s 不变则倒车并反向转向脱困。
 * 4. 躲弹：只处理 1.2s 内会进入车身 27px 的来弹（含自己反弹中的子弹），对 9 组
 *    转向×油门推演 40 tick，优先选安全且仍尽量对准敌车的动作；躲完仍用新位姿复核开火。
 *    开火与躲弹互不排斥：除非这一枪会打回自己，否则不放弃射机。
 */

const R = Math.PI / 180;
const DT = 1 / 60;
const TURN_STEP = 2.5; // 每 tick 转向量（度）
const MOVE_STEP = 110 / 60; // 每 tick 位移（px）
const MUZZLE = 20;
const BS = 320;
const BR = 4;
const TANK_R = 14;
const WALL_HALF = 4;
const PAD = BR + WALL_HALF; // 子弹碰撞盒外扩
const HIT_R2 = 17.5 * 17.5; // 命中判定（略保守于真实 18）
const SELF_R2 = 21 * 21; // 自伤判定
const SAFE_R2 = 21 * 21; // 躲弹安全半径
const THREAT_R2 = 27 * 27; // 触发躲弹的来弹半径
const MAX_BOUNCE = 5;
const SHOT_T = 2.0; // 开火弹道最长推演时间（秒）
const RG = 64; // 墙段索引格边长 px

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
 * 场景：墙段（归一成 [x1,y1,x2,y2] 轴对齐线段）、外扩碰撞盒、网格索引。
 * 网格索引把「扫全部墙段」降成「扫附近十几段」，这是 decide 耗时的主要来源。
 */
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
      axis: x1 === x2 ? 1 : 2, // 1 = 竖墙翻 vx，2 = 横墙翻 vy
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
    walls: walls,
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

/** 收集线段 (x1,y1)-(x2,y2) 经过的每个格子里的碰撞盒索引，写入 sc.buf（去重）。 */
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

/** 车体（或炮口球）是否碰墙：只查附近格子。 */
function hitWalls(sc, x, y, r) {
  const lim = (r + WALL_HALF) * (r + WALL_HALF);
  const n = nearBoxesSeg(sc, x - r, y - r, x + r, y + r);
  const boxes = sc.boxes;
  for (let i = 0; i < n; i++) {
    const b = boxes[sc.buf[i]];
    // 碰撞盒已外扩 PAD；重算原始线段边界
    const ax = b.x1 + PAD;
    const ay = b.y1 + PAD;
    const cx = b.x2 - PAD;
    const cy = b.y2 - PAD;
    if (ptSeg2(x, y, ax, ay, cx, cy) < lim) return true;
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

// 射线与单个碰撞盒求交，返回进入距离（无命中为 Infinity）。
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
 * 与引擎一致：同一位置命中竖墙+横墙时同时翻转两轴；反弹超过 maxBounce 消失。
 */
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
  for (let guard = 0; guard < 20 && t < maxT; guard++) {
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
    if (best >= remain) break; // 视野尽头仍未碰墙
    px += dx * best;
    py += dy * best;
    t += best / spd;
    // 同一距离上可能同时命中竖墙与横墙（转角），引擎会同时翻转两轴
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
    px += dx * 0.3; // 离开墙面，避免下一轮在同一面墙以 t=0 重复命中
    py += dy * 0.3;
  }
  return { xs: xs, ys: ys, ts: ts, bs: bs, n: xs.length };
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
  }
  const sc = state.sc;
  state.t += DT;

  const enemies = [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (!t.me && t.alive) enemies.push(t);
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
  const vel = {};
  for (let i = 0; i < enemies.length; i++) vel[enemies[i].id] = enemyVel(enemies[i], state);

  const tv = vel[target.id];
  const dRaw = Math.hypot(target.x - me.x, target.y - me.y);
  const tFly = dRaw / BS;
  const aimX = target.x + (tv.active ? tv.vx * tFly : 0);
  const aimY = target.y + (tv.active ? tv.vy * tFly : 0);
  const aimB = Math.atan2(aimY - me.y, aimX - me.x) / R;

  // ---- 脱困计时 ----
  const moved = Math.hypot(me.x - state.px, me.y - state.py);
  if (state.lastThrottle !== 0 && moved < 0.4) state.stuck += DT;
  else state.stuck = Math.max(0, state.stuck - DT * 3);
  state.px = me.x;
  state.py = me.y;
  if (state.stuck > 0.6) {
    state.stuck = 0;
    state.unstuckUntil = state.t + 0.55;
    state.unstuckDir = Math.random() < 0.5 ? 1 : -1;
  }

  // ---- 来弹威胁 ----
  let danger = false;
  let threats = null;
  const bullets = obs.bullets || [];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    // 自己刚打出的子弹 0 次反弹，不可能击中自己
    if (b.owner === obs.me && b.bounces_left >= MAX_BOUNCE) continue;
    const tr = tracePath(sc, b.x, b.y, (Math.atan2(b.vy, b.vx) * 180) / Math.PI,
      72 * DT, b.bounces_left, Math.hypot(b.vx, b.vy) || BS);
    let minD2 = Infinity;
    for (let k = 0; k < tr.n && k < 72; k++) {
      const dx = tr.xs[k] - me.x;
      const dy = tr.ys[k] - me.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) minD2 = d2;
    }
    if (minD2 < THREAT_R2) {
      danger = true;
      if (!threats) threats = [];
      if (threats.length < 4) {
        tr.n = Math.min(tr.n, 72);
        threats.push(tr);
      }
    }
  }

  // ---- 选动作 ----
  const plan = danger && threats
    ? dodgePlan(me, sc, threats, aimB)
    : tacticalPlan(me, target, aimB, state, sc);

  out.left = plan.turn < 0;
  out.right = plan.turn > 0;
  out.up = plan.throttle > 0;
  out.down = plan.throttle < 0;
  state.lastThrottle = plan.throttle;

  // ---- 开火：用本 tick 结束时的位姿复核，任何时候都复核 ----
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

// 开火判定：炮口不在墙里、弹道能命中敌车、反弹不回到自己身上。
function shotHitsEnemy(pose, enemies, vel, sc) {
  const ar = pose.a * R;
  const mx = pose.x + Math.cos(ar) * MUZZLE;
  const my = pose.y + Math.sin(ar) * MUZZLE;
  if (hitWalls(sc, mx, my, BR)) return false;

  const tr = tracePath(sc, mx, my, pose.a, SHOT_T, MAX_BOUNCE, BS);

  // 自伤：自己打出的子弹只有反弹后才可能命中自己
  for (let i = 0; i < tr.n; i++) {
    if (tr.bs[i] >= 1) {
      const dx = tr.xs[i] - pose.x;
      const dy = tr.ys[i] - pose.y;
      if (dx * dx + dy * dy < SELF_R2) return false;
    }
  }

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

// 无威胁时的动作：对准并控制距离；没射线就走 nav 绕行。
function tacticalPlan(me, target, aimB, state, sc) {
  if (state.t < state.unstuckUntil) {
    return { turn: state.unstuckDir, throttle: -1 };
  }

  if (state.t < state.flankUntil) {
    // 绕后：绕到敌车车尾轴线上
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
  } else if (dB > 180 90) {
    throttle = 1;
  } else if (dB < ) {
    throttle = -1;
  } else {
    throttle = 0;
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
  for (let ti = 0; ti < 3; ti++) {
    const td = ti - 1;
    for (let th = -1; th <= 1; th++) {
      const sim = simMove(me, td, th, sc, 40);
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
        score = 1000 - align * 3 + (th === 1 ? 5 : th === -1 ? -2 : 0) +
          Math.min(minD2, 2500) * 0.004;
      } else {
        score = -500 + minD2 * 0.01;
      }
      if (score > bestScore) {
        bestScore = score;
        best = { turn: td, throttle: th };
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

