/*
 * claude-opus5.5 坦克策略
 *
 * 整体思路（分层决策，每 tick 重新规划）：
 * 1. 地图预处理（每回合首帧一次）：
 *    - 4px 精细格记录“到最近墙面的距离”，用于车体可达判断、视线平滑；
 *    - 10px 导航格（贴墙格加权）供 Dijkstra 寻路；
 *    - 墙矩形外扩子弹半径得到子弹碰撞盒，用 slab 射线法精确模拟反弹。
 * 2. 躲弹：场上每颗子弹（含自己已反弹的子弹）按墙面反射模拟约 1.4s；
 *    枚举 34 个两段式动作计划，逐 tick 模拟自己车体，选“不被命中 > 离子弹更远 >
 *    少站在敌方炮管指向线上 > 接近意图动作”的计划。
 * 3. 瞄准：每 3 tick 枚举可转到的 144 个角度（与每 tick 2.5° 转向对齐），
 *    0–3 次反弹射线，对敌人做直线运动预测，选“转向 + 飞行”总耗时最短、
 *    且反弹弹不会先回到自己身边的角度；原地转过去。
 * 4. 开火：每 tick 用最终动作“转完、走完后”的真实位姿复核弹道，命中才开火；
 *    炮口不能在墙里，场上己方子弹数量受限。
 * 5. 无射击角度：近距离有视线时对准敌人等待冷却（必要时后退），
 *    否则 Dijkstra 寻路逼近最近敌人；位置长时间不变则倒车转向脱困。
 */

const RAD = Math.PI / 180;
const DT = 1 / 60;
const FG = 4;        // 精细格尺寸 px
const NC = 10;       // 导航格尺寸 px
const H_DODGE = 84;  // 躲弹模拟视野（tick）
const AIM_T = 2.0;   // 瞄准时子弹最长飞行时间（秒）
const NAV_INF = 0x3fffffff;

function idleAct() {
  return { up: false, down: false, left: false, right: false, fire: false };
}

function init(info) {
  // 所有回合状态都在 decide 首帧惰性建立，这里无需处理
  return undefined;
}

function decide(obs, state) {
  try {
    return think(obs, state || {});
  } catch (e) {
    if (typeof log === 'function' && state && !state._errLogged) {
      state._errLogged = true;
      log('err', String(e && e.message));
    }
    return idleAct();
  }
}

// ---------------- 小工具 ----------------

function adiff(from, to) {
  let d = (((to - from) % 360) + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const L2 = vx * vx + vy * vy;
  let t = L2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = ax + vx * t - px, dy = ay + vy * t - py;
  return Math.sqrt(dx * dx + dy * dy);
}

// 精细格：该点到最近墙面的距离（离散近似）
function dAt(S, x, y) {
  const ix = Math.floor(x / FG), iy = Math.floor(y / FG);
  if (ix < 0 || iy < 0 || ix >= S.gw || iy >= S.gh) return 0;
  return S.D[iy * S.gw + ix];
}

// 车体能否从 (x0,y0) 移到 (x1,y1)；已贴墙时允许不更贴墙的移动
function canMove(S, x0, y0, x1, y1) {
  const d1 = dAt(S, x1, y1);
  if (d1 >= S.R) return true;
  return d1 > 2 && d1 >= dAt(S, x0, y0) - 1e-6;
}

// 子弹中心是否在墙（含子弹半径）里
function inBulletBox(S, x, y) {
  const r = S.BR + 0.5;
  if (x < r || y < r || x > S.W - r || y > S.H - r) return true;
  const R = S.rects;
  for (let i = 0; i < R.length; i += 4) {
    if (x > R[i] - r && x < R[i + 2] + r && y > R[i + 1] - r && y < R[i + 3] + r) return true;
  }
  return false;
}

// 射线与子弹碰撞盒求交：返回距离，碰撞轴写入 S.castAx（0=x 面，1=y 面）
function cast(S, x, y, dx, dy) {
  S.nCast++;
  const b = S.bb, n = b.length;
  let best = 1e9, ax = 0;
  const ix = dx !== 0 ? 1 / dx : 0, iy = dy !== 0 ? 1 / dy : 0;
  for (let i = 0; i < n; i += 4) {
    let tx0, tx1, ty0, ty1;
    if (dx !== 0) {
      const a = (b[i] - x) * ix, c = (b[i + 2] - x) * ix;
      if (a < c) { tx0 = a; tx1 = c; } else { tx0 = c; tx1 = a; }
    } else {
      if (x <= b[i] || x >= b[i + 2]) continue;
      tx0 = -1e9; tx1 = 1e9;
    }
    if (tx1 <= 1e-7 || tx0 >= best) continue;
    if (dy !== 0) {
      const a = (b[i + 1] - y) * iy, c = (b[i + 3] - y) * iy;
      if (a < c) { ty0 = a; ty1 = c; } else { ty0 = c; ty1 = a; }
    } else {
      if (y <= b[i + 1] || y >= b[i + 3]) continue;
      ty0 = -1e9; ty1 = 1e9;
    }
    const te = tx0 > ty0 ? tx0 : ty0;
    const tl = tx1 < ty1 ? tx1 : ty1;
    if (te < tl && te > 1e-7 && te < best) {
      best = te;
      ax = tx0 > ty0 ? 0 : 1;
    }
  }
  S.castAx = ax;
  return best;
}

// 子弹轨迹写入复用缓冲区 out：[x0,y0,dx,dy,d0,d1,已反弹次数] * 段数，返回已用长度
const SEG_CAP = 10;
function traceBullet(S, out, x, y, dx, dy, bl, maxD) {
  let d = 0, nb = 0, n = 0;
  for (let g = 0; g < SEG_CAP; g++) {
    const t = cast(S, x, y, dx, dy);
    const ax = S.castAx;
    out[n] = x; out[n + 1] = y; out[n + 2] = dx; out[n + 3] = dy;
    out[n + 4] = d; out[n + 5] = Math.min(d + t, maxD); out[n + 6] = nb;
    n += 7;
    if (d + t >= maxD) break;
    x += dx * t; y += dy * t; d += t;
    if (bl <= 0) break; // 无剩余反弹，碰墙消失
    if (ax === 0) dx = -dx; else dy = -dy;
    bl--; nb++;
  }
  return n;
}

function nearSegs(segs, n, x, y, rad) {
  for (let i = 0; i < n; i += 7) {
    const len = segs[i + 5] - segs[i + 4];
    let t = (x - segs[i]) * segs[i + 2] + (y - segs[i + 1]) * segs[i + 3];
    t = t < 0 ? 0 : t > len ? len : t;
    const qx = segs[i] + segs[i + 2] * t - x, qy = segs[i + 1] + segs[i + 3] * t - y;
    if (qx * qx + qy * qy < rad * rad) return true;
  }
  return false;
}

// ---------------- 地图预处理 ----------------

function setup(S, obs) {
  const K = obs.constants || {};
  const T = K.TANK || {}, B = K.BULLET || {};
  const AR = obs.arena || K.ARENA || {};
  S.W = AR.width || 1280; S.H = AR.height || 800;
  S.R = T.radius || 14; S.SPD = T.speed || 110; S.TURN = T.turnSpeed || 150;
  S.CD = T.fireCooldown || 0.5; S.MUZ = T.muzzleOffset || 20;
  S.BSPD = B.speed || 320; S.BR = B.radius || 4;
  S.BMAX = typeof B.maxBounces === 'number' ? B.maxBounces : 5;
  S.WH = (K.WALL_THICKNESS || 8) / 2;
  S.TS = S.TURN * DT; S.MS = S.SPD * DT; S.BS = S.BSPD * DT;
  S.KILL = S.R + S.BR;       // 真实命中半径
  S.HIT = S.KILL - 2.5;      // 预测命中半径（留余量）

  // 墙矩形（含厚度）
  const rects = [];
  const walls = Array.isArray(obs.walls) ? obs.walls : [];
  for (const w of walls) {
    if (!w || w.length < 4) continue;
    const a = +w[0], b = +w[1], c = +w[2], d = +w[3];
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) continue;
    rects.push(Math.min(a, c) - S.WH, Math.min(b, d) - S.WH, Math.max(a, c) + S.WH, Math.max(b, d) + S.WH);
  }
  S.rects = rects;

  // 子弹中心碰撞盒 + 场地四边
  const br = S.BR, BIG = 1e5, bb = [];
  for (let i = 0; i < rects.length; i += 4) bb.push(rects[i] - br, rects[i + 1] - br, rects[i + 2] + br, rects[i + 3] + br);
  bb.push(-BIG, -BIG, br, S.H + BIG);
  bb.push(S.W - br, -BIG, S.W + BIG, S.H + BIG);
  bb.push(-BIG, -BIG, S.W + BIG, br);
  bb.push(-BIG, S.H - br, S.W + BIG, S.H + BIG);
  S.bb = new Float64Array(bb);

  // 精细距离场与导航格的数组；实际计算在 setupStep 中分多个 tick 完成，避免单次超时
  S.gw = Math.ceil(S.W / FG); S.gh = Math.ceil(S.H / FG);
  S.D = new Float32Array(S.gw * S.gh);
  S.nw = Math.ceil(S.W / NC); S.nh = Math.ceil(S.H / NC);
  const NN = S.nw * S.nh;
  S.nfree = new Uint8Array(NN); S.ncost = new Uint8Array(NN);
  S.rx = new Float32Array(NN); S.ry = new Float32Array(NN);
  S.ndist = new Int32Array(NN); S.npar = new Int32Array(NN);
  S.buckets = [[], [], [], [], [], [], [], []];
  S.navOk = false; S.navTick = -99; S.navSrc = -1;

  // 躲弹候选计划 [第一段油门, 第一段转向, 第一段 tick 数, 第二段油门, 第二段转向]
  const P = [];
  for (const t of [1, 0, -1]) for (const r of [0, -1, 1]) P.push([t, r, 999, t, r]);
  for (const t of [1, 0, -1]) for (const r of [-1, 1]) for (const s of [10, 24]) for (const t2 of [1, -1]) P.push([t, r, s, t2, 0]);
  S.plans = P;

  S.tick = 0; S.lastFire = -1e9; S.aim = null; S.aimTick = -99;
  S.ring = new Float32Array(120); S.thrRun = 0; S.unstickUntil = 0; S.unT = -1; S.unR = 1; S.unFlip = false;
  S.holdTicks = 0; S.holdBan = 0;
  S.flankUntil = 0; S.flankSide = 0; S.flankCell = -1; S.flankX = 0; S.flankY = 0; S.focusId = -1; S.focusUntil = 0;
  S.stage = 1; S.cursor = 0; S.nCast = 0;
  S.begun = true;
}

// 分步构建地图数据：每次调用只做有限工作量，全部完成后置 S.ready
function setupStep(S) {
  const CAP = 40, gw = S.gw, gh = S.gh, D = S.D;
  if (S.stage === 1) {
    // 场地边界距离，每次 25 行
    const end = Math.min(gh, S.cursor + 25);
    for (let iy = S.cursor; iy < end; iy++) {
      const py = (iy + 0.5) * FG;
      let by = S.H - py < py ? S.H - py : py;
      if (by > CAP) by = CAP;
      for (let ix = 0; ix < gw; ix++) {
        const px = (ix + 0.5) * FG;
        let v = S.W - px < px ? S.W - px : px;
        if (by < v) v = by;
        D[iy * gw + ix] = v > 0 ? v : 0;
      }
    }
    S.cursor = end;
    if (end >= gh) { S.stage = 2; S.cursor = 0; }
    return;
  }
  if (S.stage === 2) {
    // 墙体距离，每次 3 面墙
    const rects = S.rects;
    const end = Math.min(rects.length, S.cursor + 12);
    for (let i = S.cursor; i < end; i += 4) {
      const x0 = rects[i], y0 = rects[i + 1], x1 = rects[i + 2], y1 = rects[i + 3];
      const ix0 = Math.max(0, Math.floor((x0 - CAP) / FG)), ix1 = Math.min(gw - 1, Math.floor((x1 + CAP) / FG));
      const iy0 = Math.max(0, Math.floor((y0 - CAP) / FG)), iy1 = Math.min(gh - 1, Math.floor((y1 + CAP) / FG));
      for (let iy = iy0; iy <= iy1; iy++) {
        const py = (iy + 0.5) * FG;
        const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
        for (let ix = ix0; ix <= ix1; ix++) {
          const px = (ix + 0.5) * FG;
          const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
          const dd = Math.sqrt(dx * dx + dy * dy);
          const k = iy * gw + ix;
          if (dd < D[k]) D[k] = dd;
        }
      }
    }
    S.cursor = end;
    if (end >= rects.length) { S.stage = 3; S.cursor = 0; }
    return;
  }
  if (S.stage === 3) {
    // 导航格：每格取代表点（中心可用则用中心，否则取格内最空旷的精细格），每次 10 行
    const nw = S.nw, nh = S.nh;
    const end = Math.min(nh, S.cursor + 10);
    for (let cy = S.cursor; cy < end; cy++) {
      for (let cx = 0; cx < nw; cx++) {
        const k = cy * nw + cx;
        const mx = cx * NC + NC / 2, my = cy * NC + NC / 2;
        let bv = dAt(S, mx, my), bx = mx, by = my;
        if (bv < S.R + 1) {
          const fx0 = Math.floor((cx * NC) / FG), fx1 = Math.min(gw - 1, Math.floor((cx * NC + NC - 0.01) / FG));
          const fy0 = Math.floor((cy * NC) / FG), fy1 = Math.min(gh - 1, Math.floor((cy * NC + NC - 0.01) / FG));
          for (let fy = fy0; fy <= fy1; fy++) {
            for (let fx = fx0; fx <= fx1; fx++) {
              const v = D[fy * gw + fx];
              if (v > bv) { bv = v; bx = (fx + 0.5) * FG; by = (fy + 0.5) * FG; }
            }
          }
        }
        if (bv >= S.R + 1) {
          S.nfree[k] = 1;
          S.ncost[k] = bv >= S.R + 10 ? 2 : bv >= S.R + 5 ? 3 : 6;
          S.rx[k] = bx; S.ry[k] = by;
        }
      }
    }
    S.cursor = end;
    if (end >= nh) { S.stage = 4; S.ready = true; }
  }
}

// ---------------- 寻路 ----------------

function nearestCell(S, x, y) {
  const cx = Math.min(S.nw - 1, Math.max(0, Math.floor(x / NC)));
  const cy = Math.min(S.nh - 1, Math.max(0, Math.floor(y / NC)));
  for (let r = 0; r <= 4; r++) {
    let best = -1, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= S.nw || ny >= S.nh) continue;
        const k = ny * S.nw + nx;
        if (!S.nfree[k]) continue;
        const ex = S.rx[k] - x, ey = S.ry[k] - y, d = ex * ex + ey * ey;
        if (d < bd) { bd = d; best = k; }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

// Dial 桶式 Dijkstra，从自己出发
function runNav(S, x, y) {
  const src = nearestCell(S, x, y);
  S.navSrc = src;
  const dist = S.ndist, par = S.npar;
  dist.fill(NAV_INF); par.fill(-1);
  if (src < 0) { S.navOk = false; return; }
  S.navOk = true;
  const NB = 8, bk = S.buckets;
  for (const b of bk) b.length = 0;
  const nw = S.nw, nh = S.nh, free = S.nfree, cost = S.ncost;
  dist[src] = 0; bk[0].push(src);
  let pending = 1, cur = 0;
  while (pending > 0) {
    const b = bk[cur % NB];
    if (b.length === 0) { cur++; continue; }
    const u = b.pop(); pending--;
    if (dist[u] !== cur) continue;
    const ux = u % nw, uy = (u / nw) | 0;
    for (let q = 0; q < 4; q++) {
      let v;
      if (q === 0) { if (ux + 1 >= nw) continue; v = u + 1; }
      else if (q === 1) { if (ux === 0) continue; v = u - 1; }
      else if (q === 2) { if (uy + 1 >= nh) continue; v = u + nw; }
      else { if (uy === 0) continue; v = u - nw; }
      if (!free[v]) continue;
      const nd = cur + cost[v];
      if (nd < dist[v]) { dist[v] = nd; par[v] = u; bk[nd % NB].push(v); pending++; }
    }
  }
}

function lineClear(S, x0, y0, x1, y1, thr) {
  const L = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.ceil(L / 3);
  const d0 = dAt(S, x0, y0);
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    const lim = f * L < 16 ? Math.min(thr, d0 - 0.5) : thr;
    if (dAt(S, x0 + (x1 - x0) * f, y0 + (y1 - y0) * f) < lim) return false;
  }
  return true;
}

function navWaypoint(S, me, tc) {
  const path = [];
  let c = tc, g = 0;
  while (c >= 0 && c !== S.navSrc && g++ < 6000) { path.push(c); c = S.npar[c]; }
  path.reverse();
  if (!path.length) return null;
  const lim = Math.min(path.length - 1, 40);
  for (let i = lim; i >= 0; i--) {
    const px = S.rx[path[i]], py = S.ry[path[i]];
    if (lineClear(S, me.x, me.y, px, py, S.R + 4)) {
      // 太近则尝试下一个点
      if (Math.hypot(px - me.x, py - me.y) < 6 && i + 1 < path.length) continue;
      return [px, py];
    }
  }
  return [S.rx[path[0]], S.ry[path[0]]];
}

function steer(S, me, wx, wy) {
  const h = Math.atan2(wy - me.y, wx - me.x) / RAD;
  const df = adiff(me.angle, h), ad = Math.abs(df);
  const k = Math.round(ad / S.TS), r = k === 0 ? 0 : Math.sign(df);
  if (ad <= 40) return { t: 1, r, s: k, t2: 1, r2: 0 };
  return { t: 0, r, s: k, t2: 1, r2: 0 };
}

// ---------------- 预测与瞄准 ----------------

// 敌人按当前速度直线外推，碰墙停住
// vel 为观测位移估计的平均速度 [vx, vy]（px/s）；没有历史时退回瞬时速度。
// 平均速度可抵消敌人前后抖动，避免预测提前量来回翻转导致炮管原地摆动。
function predictTank(S, t, n, slot, vel) {
  if (!S.predPool) S.predPool = [];
  if (!S.predPool[slot]) S.predPool[slot] = { xs: new Float32Array(n + 1), ys: new Float32Array(n + 1), n };
  const P = S.predPool[slot], xs = P.xs, ys = P.ys;
  let x = t.x, y = t.y, dx, dy;
  if (vel) {
    dx = vel[0] * DT; dy = vel[1] * DT;
  } else {
    let v = 0;
    if (typeof t.speed === 'number' && Number.isFinite(t.speed) && Math.abs(t.speed) > 1) v = t.speed;
    else if (t.throttle === 'forward') v = S.SPD;
    else if (t.throttle === 'backward') v = -S.SPD;
    const a = (t.angle || 0) * RAD;
    dx = Math.cos(a) * v * DT; dy = Math.sin(a) * v * DT;
  }
  let moving = dx * dx + dy * dy > 1e-4;
  for (let j = 0; j <= n; j++) {
    if (j > 0 && moving) {
      const nx = x + dx, ny = y + dy;
      if (canMove(S, x, y, nx, ny)) { x = nx; y = ny; } else moving = false;
    }
    xs[j] = x; ys[j] = y;
  }
  P.n = n;
  return P;
}

// 评估一发子弹：在第 f 个 tick 从 (px,py) 朝 angDeg 发射。
// 命中敌人返回命中时刻（秒，含反弹惩罚），否则 -1；反弹弹先回到 (sx,sy) 附近也返回 -1
function evalShot(S, px, py, angDeg, f, preds, sx, sy, tMax) {
  const r = angDeg * RAD;
  let dx = Math.cos(r), dy = Math.sin(r);
  let x = px + dx * S.MUZ, y = py + dy * S.MUZ;
  if (inBulletBox(S, x, y)) return -1;
  const dMax = Math.min(AIM_T, tMax - (f - 1) * DT) * S.BSPD;
  if (dMax <= 0) return -1;
  const hr2 = S.HIT * S.HIT, step2 = 2 * S.BS;
  let d = 0, nb = 0, bl = S.BMAX, s = S.BS;
  for (let g = 0; g < 8; g++) {
    const t = cast(S, x, y, dx, dy);
    const ax = S.castAx, dEnd = d + t;
    while (s <= dEnd && s <= dMax) {
      const o = s - d, bx = x + dx * o, by = y + dy * o;
      const j = f - 1 + Math.round(s / S.BS);
      for (let q = 0; q < preds.length; q++) {
        const P = preds[q], k = j < P.n ? j : P.n;
        const ex = P.xs[k] - bx, ey = P.ys[k] - by;
        if (ex * ex + ey * ey < hr2) return j * DT + nb * 0.05;
      }
      if (nb > 0) {
        const qx = sx - bx, qy = sy - by, lim = s < S.BSPD ? 30 : 21;
        if (qx * qx + qy * qy < lim * lim) return -1;
      }
      s += step2;
    }
    if (dEnd >= dMax || bl <= 0 || nb >= 3) return -1;
    x += dx * t; y += dy * t; d = dEnd;
    if (ax === 0) dx = -dx; else dy = -dy;
    bl--; nb++;
  }
  return -1;
}

// 枚举可转到的角度，找总耗时最短的命中角度（|k| 从小到大，可剪枝）
function scanAim(S, me, preds) {
  const N = Math.round(180 / S.TS);
  let bestK = null, bestSc = Infinity;
  const castLimit = S.nCast + 450; // 单次扫描射线预算，防止极端地图下超时
  for (let m = 0; m < 2 * N; m++) {
    if (S.nCast > castLimit) break;
    const k = m === 0 ? 0 : (m & 1 ? (m + 1) >> 1 : -(m >> 1));
    const ak = Math.abs(k), pen = ak * DT * 0.4;
    if (Math.max(1, ak) * DT + pen >= bestSc) break;
    const sc = evalShot(S, me.x, me.y, me.angle + k * S.TS, Math.max(1, ak), preds, me.x, me.y,
      Math.min(AIM_T + 1.3, bestSc - pen));
    if (sc >= 0 && sc + pen < bestSc) { bestSc = sc + pen; bestK = k; }
  }
  // 滞回：上次的目标角仍有效且差不多好，就继续用，避免来回摆头
  if (S.aim && bestK !== null) {
    const kp = Math.round(adiff(me.angle, S.aim.ang) / S.TS);
    if (kp !== bestK && Math.abs(kp) < N) {
      const ak = Math.abs(kp), pen = ak * DT * 0.4;
      const sc = evalShot(S, me.x, me.y, me.angle + kp * S.TS, Math.max(1, ak), preds, me.x, me.y, AIM_T + 1.3);
      if (sc >= 0 && sc + pen <= bestSc + 0.12) { bestK = kp; bestSc = sc + pen; }
    }
  }
  return bestK === null ? null : { ang: me.angle + bestK * S.TS, sc: bestSc };
}

function hasLOS(S, me, e) {
  const dx = e.x - me.x, dy = e.y - me.y, d = Math.hypot(dx, dy);
  if (d < 1) return true;
  return cast(S, me.x, me.y, dx / d, dy / d) >= d - S.R;
}

// ---------------- 躲弹 ----------------

function evalPlan(S, me, p, threats, lines, H) {
  let x = me.x, y = me.y, a = me.angle, hit = 0, clear = 16, exp = 0;
  for (let j = 1; j <= H; j++) {
    const st = j <= p[2];
    const t = st ? p[0] : p[3], r = st ? p[1] : p[4];
    a += r * S.TS;
    if (t !== 0) {
      const rr = a * RAD, nx = x + Math.cos(rr) * S.MS * t, ny = y + Math.sin(rr) * S.MS * t;
      if (canMove(S, x, y, nx, ny)) { x = nx; y = ny; }
      else if (canMove(S, x, y, nx, y)) x = nx;
      else if (canMove(S, x, y, x, ny)) y = ny;
    }
    if (j & 1) continue; // 每 2 tick 检测一次（用两 tick 的子弹扫掠段）
    for (let q = 0; q < threats.length; q++) {
      const T = threats[q];
      if (j >= T.n || !(T.arm[j] || T.arm[j - 1])) continue;
      const dd = segDist(x, y, T.xs[j - 2], T.ys[j - 2], T.xs[j], T.ys[j]) - S.KILL;
      if (dd < 2.5) { hit = j; break; }
      const cw = dd + j * 0.08; // 远期不确定，权重降低
      if (cw < clear) clear = cw;
    }
    if (hit) break;
    if (j <= 40) {
      for (let q = 0; q < lines.length; q++) if (nearSegs(lines[q].segs, lines[q].n, x, y, S.KILL + 5)) exp += lines[q].w;
    }
  }
  return { hit, clear, exp };
}

// shotOk(t, r)：该首动作执行后能否安全命中（可为 null）
function choosePlan(S, me, desP, threats, lines, shotOk) {
  if (!threats.length && !lines.length) return desP;
  const H = threats.length ? H_DODGE : 40;
  const d0 = desP[2] >= 1 ? desP[0] : desP[3], d1 = desP[2] >= 1 ? desP[1] : desP[4];
  let best = desP, bestSc = -Infinity;
  const all = S.plans;
  for (let i = -1; i < all.length; i++) {
    const p = i < 0 ? desP : all[i];
    const e = evalPlan(S, me, p, threats, lines, H);
    const f0 = p[2] >= 1 ? p[0] : p[3], f1 = p[2] >= 1 ? p[1] : p[4];
    let sc = e.hit ? -1e5 + e.hit * 100 : e.clear * 4 - e.exp;
    if (i < 0) sc += 50;
    else if (f0 === d0 && f1 === d1) sc += 20;
    else { if (f0 === d0) sc += 8; if (f1 === d1) sc += 6; }
    if (!e.hit && shotOk && shotOk(f0, f1)) sc += 30; // 躲避时尽量不丢掉射机
    if (!e.hit && f0 === S.lastT && f1 === S.lastR) sc += 25; // 滞回：避免逐 tick 前后反向抖动
    if (sc > bestSc) { bestSc = sc; best = p; }
  }
  return best;
}

function firstAct(p) {
  return p[2] >= 1 ? { t: p[0], r: p[1] } : { t: p[3], r: p[4] };
}

// 本 tick 执行动作后的位姿（开火使用该位姿）
function stepPose(S, me, act) {
  let x = me.x, y = me.y;
  const a = me.angle + act.r * S.TS;
  if (act.t !== 0) {
    const rr = a * RAD, nx = x + Math.cos(rr) * S.MS * act.t, ny = y + Math.sin(rr) * S.MS * act.t;
    if (canMove(S, x, y, nx, ny)) { x = nx; y = ny; }
    else if (canMove(S, x, y, nx, y)) x = nx;
    else if (canMove(S, x, y, x, ny)) y = ny;
  }
  return { x, y, a };
}

// 选择侧翼点：绕目标旋转 65°，首次选近的一侧，之后仍僵持则换另一侧；混战换目标
function startFlank(S, me, enemies, ne) {
  let tgt = ne;
  if (enemies.length >= 2) {
    let bd = Infinity;
    for (const e of enemies) {
      if (e.id === S.focusId) continue;
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      if (d < bd) { bd = d; tgt = e; }
    }
  }
  if (!tgt) return;
  S.focusId = tgt.id; S.focusUntil = S.tick + 300;
  const dx = me.x - tgt.x, dy = me.y - tgt.y, d = Math.hypot(dx, dy) || 1;
  const ux = dx / d, uy = dy / d, R1 = Math.min(280, Math.max(170, d));
  const cand = [];
  for (const side of [1, -1]) {
    const a = side * 65 * RAD, c = Math.cos(a), sn = Math.sin(a);
    let px = tgt.x + (ux * c - uy * sn) * R1, py = tgt.y + (ux * sn + uy * c) * R1;
    px = Math.min(S.W - 20, Math.max(20, px)); py = Math.min(S.H - 20, Math.max(20, py));
    const cell = nearestCell(S, px, py);
    cand.push({ side, cell, d: cell >= 0 ? Math.hypot(S.rx[cell] - me.x, S.ry[cell] - me.y) : Infinity });
  }
  let pick = null;
  if (S.flankSide) pick = cand.find((c) => c.side === -S.flankSide && c.cell >= 0) || null;
  if (!pick) pick = cand[0].d <= cand[1].d ? cand[0] : cand[1];
  if (!pick || pick.cell < 0) return;
  S.flankSide = pick.side; S.flankCell = pick.cell;
  S.flankX = S.rx[pick.cell]; S.flankY = S.ry[pick.cell];
  S.flankUntil = S.tick + 150;
  S.navTick = -99; // 立即按新目标重算路径
}

// ---------------- 主逻辑 ----------------

function think(obs, S) {
  if (!obs || typeof obs !== 'object') return idleAct();
  const tanks = Array.isArray(obs.tanks) ? obs.tanks : [];
  let me = null;
  for (const t of tanks) if (t && t.id === obs.me) { me = t; break; }
  if (!me || me.alive === false || !Number.isFinite(me.x) || !Number.isFinite(me.y)) return idleAct();
  // 地图数据分多个 tick 构建（倒计时期间即可完成）
  if (!S.begun) { setup(S, obs); return idleAct(); }
  if (!S.ready) { setupStep(S); return idleAct(); }
  if (obs.phase && obs.phase !== 'playing') return idleAct();
  S.tick++;
  if (!Number.isFinite(me.angle)) me.angle = 0;
  const now = typeof obs.time === 'number' ? obs.time : S.tick * DT;

  const enemies = [];
  for (const t of tanks) {
    if (t && t.alive !== false && t.id !== obs.me && Number.isFinite(t.x) && Number.isFinite(t.y)) {
      if (!Number.isFinite(t.angle)) t.angle = 0;
      enemies.push(t);
    }
  }

  const cdRemain = me.canFire ? 0 : Math.max(0.05, S.lastFire + S.CD - now);
  const bullets = Array.isArray(obs.bullets) ? obs.bullets : [];
  let myB = 0;
  for (const b of bullets) if (b && b.owner === obs.me) myB++;

  // 敌人位置历史（约 0.33s 窗口）估计平均速度
  if (!S.eh) S.eh = {};
  if (!S.evel) S.evel = {};
  const preds = [];
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    let h = S.eh[e.id];
    if (!h) h = S.eh[e.id] = { xs: new Float32Array(32), ys: new Float32Array(32), n: 0, i: 0 };
    h.xs[h.i] = e.x; h.ys[h.i] = e.y; h.i = (h.i + 1) & 31; if (h.n < 32) h.n++;
    let vel = null;
    const k = Math.min(h.n - 1, 20);
    if (k >= 4) {
      const oi = (h.i - 1 - k + 64) & 31;
      let vx = (e.x - h.xs[oi]) / (k * DT), vy = (e.y - h.ys[oi]) / (k * DT);
      const sp = Math.hypot(vx, vy);
      if (sp < 15) { vx = 0; vy = 0; }
      else if (sp > S.SPD) { vx *= S.SPD / sp; vy *= S.SPD / sp; }
      vel = S.evel[e.id] = [vx, vy];
    } else S.evel[e.id] = null;
    preds.push(predictTank(S, e, 200, i, vel));
  }

  // —— 子弹威胁：模拟反弹轨迹，过滤掉不可能够到自己的 ——
  const threats = [];
  for (const b of bullets) {
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    const vx = +b.vx || 0, vy = +b.vy || 0, sp = Math.hypot(vx, vy);
    if (!(sp > 1)) continue;
    const bl = typeof b.bounces_left === 'number' ? b.bounces_left : S.BMAX;
    const mine = b.owner === obs.me && bl >= S.BMAX; // 自己尚未反弹的子弹无害
    const step = sp * DT;
    const segs = S.segBuf || (S.segBuf = new Float64Array(SEG_CAP * 7));
    const sl = traceBullet(S, segs, b.x, b.y, vx / sp, vy / sp, bl, step * H_DODGE + 1);
    const n = H_DODGE;
    if (!S.thrPool) S.thrPool = [];
    const ti = threats.length;
    if (!S.thrPool[ti]) S.thrPool[ti] = { xs: new Float32Array(n + 1), ys: new Float32Array(n + 1), arm: new Uint8Array(n + 1), n: 0 };
    const TP = S.thrPool[ti], xs = TP.xs, ys = TP.ys, arm = TP.arm;
    let si = 0, cnt = 0, threat = false;
    for (let j = 0; j <= n; j++) {
      const s = j * step;
      while (si < sl && s > segs[si + 5] + 1e-9) si += 7;
      if (si >= sl) break;
      const o = s - segs[si + 4];
      xs[j] = segs[si] + segs[si + 2] * o;
      ys[j] = segs[si + 1] + segs[si + 3] * o;
      arm[j] = !mine || segs[si + 6] > 0 ? 1 : 0;
      cnt = j + 1;
      if (arm[j] && !threat) {
        const ddx = xs[j] - me.x, ddy = ys[j] - me.y, lim = S.KILL + 8 + S.MS * j;
        if (ddx * ddx + ddy * ddy < lim * lim) threat = true;
      }
    }
    if (threat && cnt >= 3) { TP.n = cnt; threats.push(TP); }
  }

  // —— 敌方炮管指向线（软威胁）——
  const lines = [];
  for (const e of enemies) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d > 520 || (e.canFire === false && d > 250)) continue;
    const r = e.angle * RAD, dx = Math.cos(r), dy = Math.sin(r);
    const mx = e.x + dx * S.MUZ, my = e.y + dy * S.MUZ;
    if (inBulletBox(S, mx, my)) continue;
    const w = 4 * Math.min(2.5, Math.max(0.6, 300 / Math.max(d, 1)));
    if (!S.linePool) S.linePool = [];
    const li = lines.length;
    if (!S.linePool[li]) S.linePool[li] = { segs: new Float64Array(SEG_CAP * 7), n: 0, w: 0 };
    const L = S.linePool[li];
    L.n = traceBullet(S, L.segs, mx, my, dx, dy, 1, 520);
    L.w = w;
    lines.push(L);
  }

  // —— 意图动作 ——
  let des = null;
  S.mode = 'idle';
  if (S.unstickUntil > S.tick) { des = { t: S.unT, r: S.unR, s: 99, t2: S.unT, r2: S.unR }; S.mode = 'unstick'; }

  if (!des && enemies.length) {
    if (myB < 4 && cdRemain < 0.9 && S.tick - S.aimTick >= 3) {
      S.aim = scanAim(S, me, preds);
      S.aimTick = S.tick;
    } else if (S.tick - S.aimTick > 6) S.aim = null;
    if (S.aim) {
      const k = Math.round(adiff(me.angle, S.aim.ang) / S.TS), ak = Math.abs(k);
      const flanking = S.flankUntil > S.tick;
      if (ak <= (flanking ? 12 : 48) && cdRemain <= ak * DT + 0.15) {
        des = { t: 0, r: Math.sign(k), s: ak, t2: 0, r2: 0 }; S.mode = 'aim';
      }
    }
  }

  let ne = null, nd = Infinity;
  for (const e of enemies) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < nd) { nd = d; ne = e; }
  }

  // 迂回：已承诺的侧翼点，坚持走到或超时，不逐 tick 反向
  if (!des && S.flankUntil > S.tick) {
    if (Math.hypot(me.x - S.flankX, me.y - S.flankY) < 30) S.flankUntil = 0;
    else {
      if (S.tick - S.navTick >= 8 || !S.navOk) { runNav(S, me.x, me.y); S.navTick = S.tick; }
      const wp = S.navOk && S.ndist[S.flankCell] < NAV_INF ? navWaypoint(S, me, S.flankCell) : null;
      const w = wp || [S.flankX, S.flankY];
      des = steer(S, me, w[0], w[1]);
      S.mode = 'flank';
    }
  }

  if (!des && ne) {
    const late = typeof obs.time_left === 'number' && obs.time_left < 20;
    const holdR = late ? 170 : 260;
    if (nd < holdR && S.holdBan <= S.tick && hasLOS(S, me, ne)) {
      // 近距离有视线：对准敌人等冷却
      S.holdTicks++;
      if (S.holdTicks > 180) { S.holdBan = S.tick + 90; S.holdTicks = 0; }
      const h = Math.atan2(ne.y - me.y, ne.x - me.x) / RAD;
      const k = Math.round(adiff(me.angle, h) / S.TS);
      const t = nd < 130 ? -1 : 0;
      des = { t, r: Math.sign(k), s: Math.abs(k), t2: t, r2: 0 };
      S.mode = 'hold';
    } else if (S.holdTicks > 0) S.holdTicks--;
  }

  if (!des && enemies.length) {
    if (S.tick - S.navTick >= 8 || !S.navOk) { runNav(S, me.x, me.y); S.navTick = S.tick; }
    let tc = -1, bd = NAV_INF, tgt = ne;
    if (S.navOk) {
      const focus = S.focusUntil > S.tick ? enemies.find((e) => e.id === S.focusId) : null;
      for (const e of focus ? [focus] : enemies) {
        const c = nearestCell(S, e.x, e.y);
        if (c >= 0 && S.ndist[c] < bd) { bd = S.ndist[c]; tc = c; tgt = e; }
      }
    }
    let wp = tc >= 0 ? navWaypoint(S, me, tc) : null;
    if (!wp && tgt) wp = [tgt.x, tgt.y];
    if (wp) { des = steer(S, me, wp[0], wp[1]); S.mode = 'nav'; }
  }
  if (!des) des = { t: 0, r: 0, s: 0, t2: 0, r2: 0 };

  const desP = [des.t, des.r, des.s, des.t2, des.r2];

  // —— 开火判定 + 躲弹选择 ——
  const canShoot = !!me.canFire && enemies.length > 0;
  const budget = (sc) => myB < 2 || (myB < 3 && sc < 1.2) || (myB < 4 && sc < 0.6);
  // 每种首动作（9 种）执行后的弹道评估，本 tick 内缓存
  if (!S.shotSc) { S.shotSc = new Float64Array(9); S.shotMark = new Int32Array(9).fill(-1); }
  const shotFor = (t, r) => {
    const key = (t + 1) * 3 + (r + 1);
    if (S.shotMark[key] !== S.tick) {
      const p1 = stepPose(S, me, { t, r });
      S.shotSc[key] = evalShot(S, p1.x, p1.y, p1.a, 1, preds, p1.x, p1.y, AIM_T);
      S.shotMark[key] = S.tick;
    }
    return S.shotSc[key];
  };
  const shotOk = (t, r) => { const sc = shotFor(t, r); return sc >= 0 && budget(sc); };
  let plan = null;
  const da = firstAct(desP);
  if (canShoot && shotOk(da.t, da.r)) {
    const e = threats.length ? evalPlan(S, me, desP, threats, [], H_DODGE) : null;
    if (!e || !e.hit) plan = desP;
  }
  if (!plan) plan = choosePlan(S, me, desP, threats, lines, canShoot ? shotOk : null);
  const act = firstAct(plan);
  // 开火与移动不互斥：按最终动作转向、移动后的位姿复核
  const fire = canShoot && shotOk(act.t, act.r);
  if (fire) S.lastFire = now;

  // —— 僵局看门狗：连续 3s 无安全射机且位移不足 100px，才承诺一次侧翼迂回 ——
  if (enemies.length) {
    const chance = fire || (canShoot && shotFor(act.t, act.r) >= 0);
    if (S.wdTick === undefined || chance) {
      S.wdTick = S.tick; S.wdX = me.x; S.wdY = me.y;
      if (chance) S.flankUntil = 0;
    } else if (S.tick - S.wdTick >= 180) {
      const disp = Math.hypot(me.x - S.wdX, me.y - S.wdY);
      if (disp < 100 && S.flankUntil <= S.tick) startFlank(S, me, enemies, ne);
      S.wdTick = S.tick; S.wdX = me.x; S.wdY = me.y;
    }
  }

  // —— 卡住检测 ——
  const ri = (S.tick % 60) * 2;
  S.ring[ri] = me.x; S.ring[ri + 1] = me.y;
  // 只统计同一方向的连续油门：前进/倒车来回抵消不算卡住（否则脱困会自我循环）
  if (act.t !== 0 && act.t === S.lastT) S.thrRun++; else S.thrRun = act.t !== 0 ? 1 : 0;
  S.lastT = act.t; S.lastR = act.r;
  if (S.thrRun >= 45 && S.unstickUntil <= S.tick) {
    const oi = ((S.tick - 45) % 60) * 2;
    const dx = me.x - S.ring[oi], dy = me.y - S.ring[oi + 1];
    if (dx * dx + dy * dy < 36) {
      S.unstickUntil = S.tick + 24;
      S.unT = act.t > 0 ? -1 : 1;
      S.unFlip = !S.unFlip;
      S.unR = S.unFlip ? 1 : -1;
      S.thrRun = 0;
    }
  }

  return {
    up: act.t > 0,
    down: act.t < 0,
    left: act.r < 0,
    right: act.r > 0,
    fire,
  };
}
