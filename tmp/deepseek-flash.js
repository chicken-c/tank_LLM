/*
 * deepseek-1.js — 迷宫坦克 AI 策略
 *
 * 总体思路：
 * 1) 威胁感知：每 tick 用与引擎一致的子步逻辑预测场上所有子弹（含墙面反弹）
 *    未来 1.2 秒的轨迹；只要会进入自己车身附近，就进入“规避模式”，
 *    对 3x3 种（转向 × 油门）动作做短时仿真，选最安全的一个。
 * 2) 精确射击：有子弹视线时按目标速度做提前量瞄准；开火前再用同一套子弹
 *    仿真验证“这一发真的能命中，且反弹后不会打中自己”，否则不开火。
 * 3) 反弹射击：没有直接视线时，把目标按每面墙镜像，枚举一次反射的角度，
 *    用轨迹仿真验证能命中才执行。
 * 4) 寻路推进：自建 4px 细网格 BFS 接近目标（引擎 nav 可能不连通）；
 *    前方探墙、贴墙倒车、长窗口卡住检测。
 * 5) 所有预测都按引擎的 60Hz、3px 子步、8px 半墙厚、18px 命中半径实现。
 */

const BOT_NOOP = { up: false, down: false, left: false, right: false, fire: false };

const CELL = 32; // 墙体空间索引格大小
const TURN_DEADBAND = 1.3; // 小于这个角度差就不再转，避免左右抖动

// ---------------------------------------------------------------------------
// 基础几何
// ---------------------------------------------------------------------------

function botFindMe(obs) {
  const tanks = obs.tanks || [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (t && (t.me === true || (obs.me !== undefined && t.id === obs.me))) return t;
  }
  return null;
}

// 平方距离：墙体判定是 60Hz 热路径，避免给每一段墙都开方。
function ptSegDist2(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ax = px - x1;
    const ay = py - y1;
    return ax * ax + ay * ay;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ax = px - (x1 + t * dx);
  const ay = py - (y1 + t * dy);
  return ax * ax + ay * ay;
}

// 墙体网格索引：按 32px 分格登记墙段，查询时只看周围 3x3 格。
function buildWallIndex(walls, arena) {
  const w = (arena && arena.width) || 1280;
  const h = (arena && arena.height) || 800;
  const cols = Math.ceil(w / CELL) + 1;
  const rows = Math.ceil(h / CELL) + 1;
  const cells = new Array(cols * rows);
  const list = Array.isArray(walls) ? walls : [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || s.length < 4) continue;
    const xa = Math.min(s[0], s[2]) - 12;
    const xb = Math.max(s[0], s[2]) + 12;
    const ya = Math.min(s[1], s[3]) - 12;
    const yb = Math.max(s[1], s[3]) + 12;
    let c0 = Math.floor(xa / CELL);
    let c1 = Math.floor(xb / CELL);
    let r0 = Math.floor(ya / CELL);
    let r1 = Math.floor(yb / CELL);
    if (c0 < 0) c0 = 0;
    if (r0 < 0) r0 = 0;
    if (c1 > cols - 1) c1 = cols - 1;
    if (r1 > rows - 1) r1 = rows - 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = r * cols + c;
        if (!cells[k]) cells[k] = [];
        cells[k].push(i);
      }
    }
  }
  return { walls: list, cols, rows, cells, stamp: new Int32Array(list.length).fill(-1), qid: 0 };
}

// 圆心 (x,y)、半径 r 的圆是否碰墙。返回位标记：1=竖墙（翻转 vx），2=横墙（翻转 vy）。
function wallFlagsAt(idx, x, y, r) {
  const col = Math.floor(x / CELL);
  const row = Math.floor(y / CELL);
  const walls = idx.walls;
  const stamp = idx.stamp;
  const qid = ++idx.qid;
  const limit = r + 4; // 墙半厚 4
  const limit2 = limit * limit;
  let flags = 0;
  for (let dr = -1; dr <= 1; dr++) {
    const rr = row + dr;
    if (rr < 0 || rr >= idx.rows) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const cc = col + dc;
      if (cc < 0 || cc >= idx.cols) continue;
      const cell = idx.cells[rr * idx.cols + cc];
      if (!cell) continue;
      for (let k = 0; k < cell.length; k++) {
        const wi = cell[k];
        if (stamp[wi] === qid) continue;
        stamp[wi] = qid;
        const s = walls[wi];
        if (!s || s.length < 4) continue;
        if (ptSegDist2(x, y, s[0], s[1], s[2], s[3]) < limit2) {
          if (s[0] === s[2]) flags |= 1;
          else if (s[1] === s[3]) flags |= 2;
        }
      }
    }
  }
  return flags;
}

// 只要布尔结果时用这个（提前退出，建图时大量调用）。
function wallHit(idx, x, y, r) {
  const col = Math.floor(x / CELL);
  const row = Math.floor(y / CELL);
  const walls = idx.walls;
  const stamp = idx.stamp;
  const qid = ++idx.qid;
  const limit = r + 4;
  const limit2 = limit * limit;
  for (let dr = -1; dr <= 1; dr++) {
    const rr = row + dr;
    if (rr < 0 || rr >= idx.rows) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const cc = col + dc;
      if (cc < 0 || cc >= idx.cols) continue;
      const cell = idx.cells[rr * idx.cols + cc];
      if (!cell) continue;
      for (let k = 0; k < cell.length; k++) {
        const wi = cell[k];
        if (stamp[wi] === qid) continue;
        stamp[wi] = qid;
        const s = walls[wi];
        if (!s || s.length < 4) continue;
        if (ptSegDist2(x, y, s[0], s[1], s[2], s[3]) < limit2) return true;
      }
    }
  }
  return false;
}

function probeAhead(idx, x, y, angleDeg, ahead, radius) {
  const a = rad(angleDeg);
  return wallFlagsAt(idx, x + Math.cos(a) * ahead, y + Math.sin(a) * ahead, radius) !== 0;
}

// 沿某方向最多能走多远（4px 采样，返回碰到墙之前的距离）。
function clearRun(idx, x, y, angleDeg, maxDist, radius) {
  const a = rad(angleDeg);
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  for (let d = 4; d <= maxDist; d += 4) {
    if (wallFlagsAt(idx, x + ux * d, y + uy * d, radius)) return d - 4;
  }
  return maxDist;
}

// ---------------------------------------------------------------------------
// 敌方速度估计（用于提前量）
// ---------------------------------------------------------------------------

function updateTankTracks(obs, st) {
  if (!st.track) st.track = {};
  const tanks = obs.tanks || [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (!t || t.id === undefined) continue;
    const prev = st.track[t.id];
    let vx;
    let vy;
    let ivx = 0;
    let ivy = 0;
    if (prev) {
      // decide 每 tick 调用一次，用固定 60Hz 估计速度；再做一点指数平滑。
      ivx = (t.x - prev.x) * 60;
      ivy = (t.y - prev.y) * 60;
      // 连续两拍位移方向相反，多半是对手在近距离用前进/倒车来回抖动。
      // 这时按瞬时速度做提前量会每 tick 翻转 180°，炮口永远追不上；直接当作静止。
      if (prev.ivx !== undefined && ivx * prev.ivx + ivy * prev.ivy < 0) {
        vx = 0;
        vy = 0;
      } else {
        vx = prev.vx * 0.2 + ivx * 0.8;
        vy = prev.vy * 0.2 + ivy * 0.8;
        if (prev.vx === 0 && prev.vy === 0 && ivx === 0 && ivy === 0) {
          vx = 0;
          vy = 0;
        }
      }
    } else {
      const a = rad(t.angle || 0);
      vx = Math.cos(a) * (t.speed || 0);
      vy = Math.sin(a) * (t.speed || 0);
    }
    let sp = Math.hypot(vx, vy);
    const maxSp = 110;
    if (sp > maxSp) {
      vx = (vx / sp) * maxSp;
      vy = (vy / sp) * maxSp;
      sp = maxSp;
    }
    st.track[t.id] = { x: t.x, y: t.y, vx, vy, ivx, ivy };
  }
}

const ZERO_VEL = { vx: 0, vy: 0 };

function trackVel(st, id) {
  const tr = st.track && st.track[id];
  if (tr && tr.vx !== undefined) return tr;
  return ZERO_VEL;
}

// ---------------------------------------------------------------------------
// 目标选择与瞄准
// ---------------------------------------------------------------------------

function lineClear(obs, x1, y1, x2, y2, margin) {
  try {
    return !lineBlocked(x1, y1, x2, y2, margin, obs.walls || []);
  } catch (err) {
    return true;
  }
}

function chooseTarget(obs, me, enemies, st) {
  let best = null;
  let bestScore = Infinity;
  let bestLos = false;
  const prevId = st.targetId;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    const los = lineClear(obs, me.x, me.y, e.x, e.y, 5);
    let score = d + (los ? 0 : 130);
    if (d > 650) score += 70;
    if (score < bestScore) {
      bestScore = score;
      best = e;
      bestLos = los;
    }
  }
  // 目标保持：上一目标分数接近时不要来回切换（混战里尤其重要）。
  if (prevId !== undefined && best && best.id !== prevId) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.id !== prevId) continue;
      const d = Math.hypot(e.x - me.x, e.y - me.y);
      const los = lineClear(obs, me.x, me.y, e.x, e.y, 5);
      const score = d + (los ? 0 : 130) + (d > 650 ? 70 : 0);
      if (score <= bestScore + 90) {
        best = e;
        bestLos = los;
        bestScore = score;
      }
      break;
    }
  }
  if (!best) return { target: null, los: false, dist: Infinity };
  st.targetId = best.id;
  return { target: best, los: bestLos, dist: Math.hypot(best.x - me.x, best.y - me.y) };
}

// 从车体中心算到目标未来位置的提前量角度（度）。
function aimAngleAt(me, e, st, bulletSpeed, muzzleOffset) {
  const tr = trackVel(st, e.id);
  const spd = bulletSpeed || 320;
  const muzz = muzzleOffset || 20;
  let ax = e.x;
  let ay = e.y;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, Math.hypot(ax - me.x, ay - me.y) - muzz);
    const t = d / spd;
    ax = e.x + tr.vx * t;
    ay = e.y + tr.vy * t;
  }
  return normDeg(deg(Math.atan2(ay - me.y, ax - me.x)));
}

// ---------------------------------------------------------------------------
// 自身运动仿真（与引擎顺序一致：转 → 分轴移动）
// ---------------------------------------------------------------------------

// wantAngle 为 null 时始终使用固定 turn；否则每 tick 朝 wantAngle 修正。
// xs/ys 可复用调用方缓冲区，减少 60Hz 下的分配压力。
function simulateSelf(me, turn, thr, wantAngle, idx, TANK, turnPerTick, steps, xs, ys) {
  const r = TANK.radius || 14;
  const speedStep = (TANK.speed || 110) / 60;
  let x = me.x;
  let y = me.y;
  let angle = me.angle;
  let firstAngle = angle;
  if (!xs || xs.length < steps) xs = new Float64Array(steps);
  if (!ys || ys.length < steps) ys = new Float64Array(steps);
  for (let i = 0; i < steps; i++) {
    let td = turn;
    if (i > 0 && wantAngle !== null && wantAngle !== undefined) {
      const d = angleDiff(angle, wantAngle);
      td = d > TURN_DEADBAND ? 1 : d < -TURN_DEADBAND ? -1 : 0;
    }
    angle = normDeg(angle + td * turnPerTick);
    if (i === 0) firstAngle = angle;
    if (thr !== 0) {
      const ux = Math.cos(rad(angle));
      const uy = Math.sin(rad(angle));
      const total = thr * speedStep;
      const nx = x + ux * total;
      if (!wallFlagsAt(idx, nx, y, r)) x = nx;
      const ny = y + uy * total;
      if (!wallFlagsAt(idx, x, ny, r)) y = ny;
    }
    xs[i] = x;
    ys[i] = y;
  }
  return { xs, ys, a0: firstAngle, x0: xs[0], y0: ys[0] };
}

function myPosAt(path, t, fallbackX, fallbackY, out) {
  if (!path) {
    out[0] = fallbackX;
    out[1] = fallbackY;
    return;
  }
  const n = path.xs.length;
  if (n === 0) {
    out[0] = fallbackX;
    out[1] = fallbackY;
    return;
  }
  let i = Math.floor(t * 60);
  if (i < 0) i = 0;
  if (i >= n) i = n - 1;
  out[0] = path.xs[i];
  out[1] = path.ys[i];
}

// ---------------------------------------------------------------------------
// 子弹轨迹仿真
// ---------------------------------------------------------------------------

// 预测场上所有子弹未来 horizonTicks 个 tick 的位置（与引擎子步/反弹一致）。
// 用 st.bfPool 复用数组，f.n 是有效样本数。
function buildBulletFutures(obs, idx, speed, horizonTicks, st) {
  const out = [];
  const bullets = obs.bullets || [];
  const pool = st && st.bfPool;
  for (let bi = 0; bi < bullets.length; bi++) {
    const b = bullets[bi];
    if (!b) continue;
    let slot = pool ? pool[bi] : null;
    if (!slot || slot.xs.length < horizonTicks) {
      slot = { xs: new Float64Array(horizonTicks), ys: new Float64Array(horizonTicks), n: 0, owner: 0 };
      if (pool) pool[bi] = slot;
    }
    slot.n = 0;
    slot.owner = b.owner;
    const xs = slot.xs;
    const ys = slot.ys;
    let x = b.x;
    let y = b.y;
    let vx = b.vx;
    let vy = b.vy;
    const spd = Math.hypot(vx, vy) || speed || 320;
    let ux = vx / spd;
    let uy = vy / spd;
    let bounces = 5 - (typeof b.bounces_left === 'number' ? b.bounces_left : 5);
    if (bounces < 0) bounces = 0;
    let n = 0;
    let dead = false;
    for (let tick = 0; tick < horizonTicks && !dead; tick++) {
      let remaining = spd / 60;
      let guard = 0;
      while (remaining > 1e-6 && guard++ < 24) {
        const step = Math.min(3, remaining);
        const nx = x + ux * step;
        const ny = y + uy * step;
        const flags = wallFlagsAt(idx, nx, ny, 4);
        if (flags) {
          bounces++;
          if (bounces > 5) {
            dead = true;
            break;
          }
          if (flags & 1) {
            vx = -vx;
            ux = -ux;
          }
          if (flags & 2) {
            vy = -vy;
            uy = -uy;
          }
          remaining -= step;
          continue;
        }
        x = nx;
        y = ny;
        remaining -= step;
      }
      xs[n] = x;
      ys[n] = y;
      n++;
    }
    slot.n = n;
    out.push(slot);
  }
  return out;
}

function bulletsThreaten(futures, me, limit) {
  const l2 = limit * limit;
  for (let i = 0; i < futures.length; i++) {
    const f = futures[i];
    const xs = f.xs;
    const ys = f.ys;
    const n = f.n;
    for (let k = 0; k < n; k++) {
      const dx = xs[k] - me.x;
      const dy = ys[k] - me.y;
      if (dx * dx + dy * dy < l2) return true;
    }
  }
  return false;
}

// 轨迹模拟：从炮口出发，返回第一个命中的敌人 / 是否自伤。
// myPath 给出自己未来位置（可空），selfX/selfY 作为超时后的兜底位置。
function traceShot(obs, idx, x0, y0, angleDeg, enemies, st, myPath, selfX, selfY, maxT, selfMargin) {
  const BULLET = (obs.constants && obs.constants.BULLET) || {};
  const spd = BULLET.speed || 320;
  const a = rad(angleDeg);
  let vx = Math.cos(a) * spd;
  let vy = Math.sin(a) * spd;
  let ux = vx / spd;
  let uy = vy / spd;
  let x = x0;
  let y = y0;
  let bounces = 0;
  const maxTicks = Math.ceil((maxT || 2.6) * 60);
  const hitR2 = 18 * 18;
  const selfR2 = (selfMargin || 18) * (selfMargin || 18);
  const selfPos = [0, 0];
  for (let tick = 0; tick < maxTicks; tick++) {
    let remaining = spd / 60;
    let guard = 0;
    while (remaining > 1e-6 && guard++ < 24) {
      const step = Math.min(3, remaining);
      const nx = x + ux * step;
      const ny = y + uy * step;
      const flags = wallFlagsAt(idx, nx, ny, 4);
      if (flags) {
        bounces++;
        if (bounces > 5) return { hitId: null, selfHit: false, t: tick / 60 };
        if (flags & 1) {
          vx = -vx;
          ux = -ux;
        }
        if (flags & 2) {
          vy = -vy;
          uy = -uy;
        }
        remaining -= step;
        continue;
      }
      x = nx;
      y = ny;
      remaining -= step;
      const t = tick / 60 + (spd / 60 - remaining) / spd;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        const tr = trackVel(st, e.id);
        const ex = e.x + tr.vx * t;
        const ey = e.y + tr.vy * t;
        const dx = x - ex;
        const dy = y - ey;
        if (dx * dx + dy * dy < hitR2) return { hitId: e.id, selfHit: false, t };
      }
      if (bounces > 0) {
        myPosAt(myPath, t, selfX, selfY, selfPos);
        const dx = x - selfPos[0];
        const dy = y - selfPos[1];
        if (dx * dx + dy * dy < selfR2) return { hitId: null, selfHit: true, t };
      }
    }
  }
  return { hitId: null, selfHit: false, t: maxT || 2.6 };
}

// ---------------------------------------------------------------------------
// 规避
// ---------------------------------------------------------------------------

function chooseEvasive(obs, st, me, idx, futures, TANK, turnPerTick, goal, sx, sy, bx, by) {
  const steps = 72; // 1.2s
  const near = 27;
  const near2 = near * near;
  let bestTurn = 0;
  let bestThr = 0;
  let bestScore = -Infinity;
  let prevScore = -Infinity;
  for (let ti = -1; ti <= 1; ti++) {
    for (let hi = -1; hi <= 1; hi++) {
      simulateSelf(me, ti, hi, null, idx, TANK, turnPerTick, steps, sx, sy);
      let score = 0;
      for (let fi = 0; fi < futures.length; fi++) {
        const f = futures[fi];
        const fx = f.xs;
        const fy = f.ys;
        const n = Math.min(steps, f.n);
        for (let k = 0; k < n; k++) {
          const dx = sx[k] - fx[k];
          const dy = sy[k] - fy[k];
          const d2 = dx * dx + dy * dy;
          if (d2 < near2) {
            const d = Math.sqrt(d2);
            const m = near - d;
            score -= m * m * 6;
          }
        }
      }
      // 少贴墙，避免被逼进角落
      let wallTicks = 0;
      for (let k = 0; k < steps; k += 6) {
        if (wallFlagsAt(idx, sx[k], sy[k], 20)) wallTicks++;
      }
      score -= wallTicks * 15;
      // 被墙卡住不动
      const moved = Math.hypot(sx[steps - 1] - me.x, sy[steps - 1] - me.y);
      if (hi !== 0 && moved < 2) score -= 250;
      // 轻微朝目标推进，避免永远逃跑
      if (goal) {
        const d0 = Math.hypot(goal[0] - me.x, goal[1] - me.y);
        const d1 = Math.hypot(goal[0] - sx[steps - 1], goal[1] - sy[steps - 1]);
        score += (d0 - d1) * 1.5;
      }
      // 动作惯性，减少左右抽动
      if (st.lastDodgeTurn === ti && st.lastDodgeThr === hi) {
        score += 8;
        prevScore = score;
      }
      if (score > bestScore) {
        bestScore = score;
        bestTurn = ti;
        bestThr = hi;
      }
    }
  }
  // 动作粘滞：上一 tick 的规避动作只要不是明显更差就继续，避免左右来回抵消
  let turn = bestTurn;
  let thr = bestThr;
  if (prevScore >= bestScore - 60 && prevScore > -Infinity) {
    turn = st.lastDodgeTurn;
    thr = st.lastDodgeThr;
  }
  const sim = simulateSelf(me, turn, thr, null, idx, TANK, turnPerTick, steps, sx, sy);
  for (let k = 0; k < steps; k++) {
    bx[k] = sx[k];
    by[k] = sy[k];
  }
  // 把剩余样本补成末端位置，时间轴检查不会读到上一 tick 的旧值
  for (let k = steps; k < bx.length; k++) {
    bx[k] = sx[steps - 1];
    by[k] = sy[steps - 1];
  }
  return { turn, thr, score: bestScore, a0: sim.a0, x0: sim.x0, y0: sim.y0 };
}

// ---------------------------------------------------------------------------
// 反弹射击
// ---------------------------------------------------------------------------

// 每 8 tick 重新枚举：把目标按每面墙镜像，求一次反射角度并用轨迹仿真验证。
function findBankShot(obs, st, me, enemies, target, idx, TANK, BULLET) {
  if (st.bankAt !== undefined && st.tick - st.bankAt < 8) return st.bankAim;
  st.bankAt = st.tick;
  st.bankAim = null;
  if (!target) return null;

  const walls = obs.walls || [];
  const spd = BULLET.speed || 320;
  const muzz = TANK.muzzleOffset || 20;
  const tr = trackVel(st, target.id);
  const tx = target.x;
  const ty = target.y;
  const cands = [];

  for (let i = 0; i < walls.length; i++) {
    const s = walls[i];
    if (!s || s.length < 4) continue;
    const vertical = s[0] === s[2];
    const horizontal = s[1] === s[3];
    if (!vertical && !horizontal) continue;
    const c = vertical ? s[0] : s[1];
    const sideMe = vertical ? me.x - c : me.y - c;
    const sideT = vertical ? tx - c : ty - c;
    // 只有目标和自己位于墙的同一侧时，反射墙才可能挡在中间。
    if (sideMe * sideT <= 0) continue;
    if (Math.abs(sideMe) < 20) continue;
    if (Math.abs(c - (vertical ? me.x : me.y)) > 420) continue;

    // 反射目标点 + 提前量迭代
    let ax = tx;
    let ay = ty;
    for (let k = 0; k < 3; k++) {
      const d = Math.max(0, Math.hypot(ax - me.x, ay - me.y) - muzz);
      const t = d / spd;
      const px = tx + tr.vx * t;
      const py = ty + tr.vy * t;
      if (vertical) {
        ax = 2 * c - px;
        ay = py;
      } else {
        ax = px;
        ay = 2 * c - py;
      }
    }

    // 炮口偏移后的瞄准角
    let ang = Math.atan2(ay - me.y, ax - me.x);
    let mx = me.x + Math.cos(ang) * muzz;
    let my = me.y + Math.sin(ang) * muzz;
    for (let k = 0; k < 2; k++) {
      ang = Math.atan2(ay - my, ax - mx);
      mx = me.x + Math.cos(ang) * muzz;
      my = me.y + Math.sin(ang) * muzz;
    }
    const angDeg = normDeg(deg(ang));

    // 转向太远就算了，先赶路
    if (Math.abs(angleDiff(me.angle, angDeg)) > 100) continue;
    if (wallFlagsAt(idx, mx, my, 5)) continue;

    // 反射点必须落在墙段内部（留 4px 余量）
    let ok = false;
    if (vertical) {
      const dx = ax - mx;
      const dy = ay - my;
      if (Math.abs(dx) > 1e-6) {
        const tt = (c - mx) / dx;
        if (tt > 0.02 && tt < 0.98) {
          const py = my + dy * tt;
          const y0 = Math.min(s[1], s[3]) + 4;
          const y1 = Math.max(s[1], s[3]) - 4;
          ok = py >= y0 && py <= y1;
        }
      }
    } else {
      const dx = ax - mx;
      const dy = ay - my;
      if (Math.abs(dy) > 1e-6) {
        const tt = (c - my) / dy;
        if (tt > 0.02 && tt < 0.98) {
          const px = mx + dx * tt;
          const x0 = Math.min(s[0], s[2]) + 4;
          const x1 = Math.max(s[0], s[2]) - 4;
          ok = px >= x0 && px <= x1;
        }
      }
    }
    if (!ok) continue;
    cands.push({ angle: angDeg, mx, my, cost: Math.abs(angleDiff(me.angle, angDeg)) });
  }

  // 只对“转向代价最小”的一小撮候选做轨迹验证，控制单 tick 开销。
  cands.sort((a, b) => a.cost - b.cost);
  const limit = Math.min(cands.length, 8);
  let best = null;
  for (let ci = 0; ci < limit; ci++) {
    const cand = cands[ci];
    const res = traceShot(
      obs, idx, cand.mx, cand.my, cand.angle, enemies, st, null, me.x, me.y, 1.8, 24,
    );
    if (res.hitId === null || res.selfHit) continue;
    const score = (res.hitId === target.id ? 0 : 30) + cand.cost;
    if (!best || score < best.score) best = { angle: cand.angle, score };
  }
  st.bankAim = best;
  return best;
}

// ---------------------------------------------------------------------------
// 寻路
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 自行构建的细粒度寻路网格
// 引擎 nav 是 24px 格子 + 17px 半径，某些地图上会被判成不连通；
// 这里用 4px 格子 + 坦克半径 +1 重新建图，作为主寻路方案。
// ---------------------------------------------------------------------------

const NAV_CELL = 4;
const NAV_ROWS_PER_TICK = 7; // 分帧建图，避免单 tick 超时

function createFineNav(TANK, arena) {
  const w = (arena && arena.width) || 1280;
  const h = (arena && arena.height) || 800;
  const cols = Math.ceil(w / NAV_CELL) + 1;
  const rows = Math.ceil(h / NAV_CELL) + 1;
  return {
    cols,
    rows,
    walk: new Uint8Array(cols * rows),
    rowsDone: 0,
    ready: false,
    radius: (TANK.radius || 14) + 1, // 比车身略宽，自动避开 1-2px 的“缝隙”
  };
}

// 每 tick 只建几行；建好后 ready=true。
function advanceFineNav(nav, idx) {
  if (nav.ready) return true;
  const end = Math.min(nav.rows, nav.rowsDone + NAV_ROWS_PER_TICK);
  const r = nav.radius;
  for (let row = nav.rowsDone; row < end; row++) {
    const base = row * nav.cols;
    const y = row * NAV_CELL;
    for (let c = 0; c < nav.cols; c++) {
      nav.walk[base + c] = wallHit(idx, c * NAV_CELL, y, r) ? 0 : 1;
    }
  }
  nav.rowsDone = end;
  if (nav.rowsDone >= nav.rows) nav.ready = true;
  return nav.ready;
}

function nearestWalkableCell(nav, x, y) {
  let c0 = Math.floor(x / NAV_CELL);
  let r0 = Math.floor(y / NAV_CELL);
  if (c0 < 0) c0 = 0;
  if (r0 < 0) r0 = 0;
  if (c0 >= nav.cols) c0 = nav.cols - 1;
  if (r0 >= nav.rows) r0 = nav.rows - 1;
  if (nav.walk[r0 * nav.cols + c0]) return r0 * nav.cols + c0;
  for (let ring = 1; ring <= 6; ring++) {
    for (let dr = -ring; dr <= ring; dr++) {
      for (let dc = -ring; dc <= ring; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
        const c = c0 + dc;
        const r = r0 + dr;
        if (c < 0 || r < 0 || c >= nav.cols || r >= nav.rows) continue;
        const k = r * nav.cols + c;
        if (nav.walk[k]) return k;
      }
    }
  }
  return -1;
}

// 采样检查一段直线能否给坦克留出半径 r 的余量。
function segClear(idx, x1, y1, x2, y2, r) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(d / 8));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (wallFlagsAt(idx, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, r)) return false;
  }
  return true;
}

function fineWaypoint(idx, st, me, tx, ty, TANK) {
  const nav = st.fineNav;
  if (!nav || !nav.ready) return null;
  const size = nav.cols * nav.rows;
  const start = nearestWalkableCell(nav, me.x, me.y);
  const goal = nearestWalkableCell(nav, tx, ty);
  if (start < 0 || goal < 0) return null;
  if (start === goal) return [tx, ty];

  if (!st.navSeen || st.navSeen.length !== size) {
    st.navSeen = new Uint8Array(size);
    st.navPrev = new Int32Array(size);
    st.navQueue = new Int32Array(size);
    st.navGen = 0;
  }
  const seen = st.navSeen;
  const prev = st.navPrev;
  const queue = st.navQueue;
  st.navGen = (st.navGen + 1) | 0;
  if (st.navGen <= 0) {
    seen.fill(0);
    st.navGen = 1;
  }
  const gen = st.navGen;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = gen;
  let found = false;
  const cols = nav.cols;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) {
      found = true;
      break;
    }
    const c = cur % cols;
    const r = (cur - c) / cols;
    const n1 = cur + 1;
    const n2 = cur - 1;
    const n3 = cur + cols;
    const n4 = cur - cols;
    if (c + 1 < cols && seen[n1] !== gen && nav.walk[n1]) {
      seen[n1] = gen;
      prev[n1] = cur;
      queue[tail++] = n1;
    }
    if (c - 1 >= 0 && seen[n2] !== gen && nav.walk[n2]) {
      seen[n2] = gen;
      prev[n2] = cur;
      queue[tail++] = n2;
    }
    if (r + 1 < nav.rows && seen[n3] !== gen && nav.walk[n3]) {
      seen[n3] = gen;
      prev[n3] = cur;
      queue[tail++] = n3;
    }
    if (r - 1 >= 0 && seen[n4] !== gen && nav.walk[n4]) {
      seen[n4] = gen;
      prev[n4] = cur;
      queue[tail++] = n4;
    }
  }
  if (!found) return null;

  // 复用 queue 作为路径缓冲（倒序：queue[0]=goal，末尾=start），避免每次 BFS 新建大数组
  let len = 0;
  let cur = goal;
  while (true) {
    queue[len++] = cur;
    if (cur === start) break;
    cur = prev[cur];
    if (cur < 0 || len >= size) return null;
  }

  // 在路径上挑一个尽量远、且直线可达的点，避免贴着格子中心锯齿前进。
  const maxK = Math.min(len - 1, 12);
  const rTank = nav.radius;
  for (let k = maxK; k >= 1; k--) {
    const cell = queue[len - 1 - k];
    const c = cell % cols;
    const r = (cell - c) / cols;
    const px = c * NAV_CELL;
    const py = r * NAV_CELL;
    if (segClear(idx, me.x, me.y, px, py, rTank)) return [px, py];
  }
  const cell = queue[len - 2];
  const c = cell % cols;
  const r = (cell - c) / cols;
  return [c * NAV_CELL, r * NAV_CELL];
}

function getWaypoint(obs, st, me, target, idx, TANK) {
  // 缓存路径：未到达、目标也没走远时不必每 0.3s 重跑一次 BFS
  if (st.wp && st.wpAt !== undefined) {
    const age = st.tick - st.wpAt;
    const remain = Math.hypot(st.wp[0] - me.x, st.wp[1] - me.y);
    if (remain > 16 && age < 26) {
      if (age < 13 || !st.wpGoal ||
          Math.hypot(target.x - st.wpGoal[0], target.y - st.wpGoal[1]) < 70) {
        return st.wp;
      }
    }
  }
  let wp = fineWaypoint(idx, st, me, target.x, target.y, TANK);
  if (!wp) {
    try {
      const engineWp = nextWaypoint(target.x, target.y, 3);
      if (Array.isArray(engineWp) && engineWp.length >= 2 && isFinite(engineWp[0]) && isFinite(engineWp[1])) {
        wp = [engineWp[0], engineWp[1]];
      }
    } catch (err) {
      wp = null;
    }
  }
  if (wp) {
    st.wp = wp;
    st.wpAt = st.tick;
    st.wpGoal = [target.x, target.y];
    return wp;
  }
  st.wp = null;
  return null;
}

// ---------------------------------------------------------------------------
// 开火判定
// ---------------------------------------------------------------------------

function tryFire(obs, st, idx, mx, my, angleDeg, enemies, path, me, TANK) {
  if (wallFlagsAt(idx, mx, my, 5)) return false; // 炮口在墙里，反弹容易打自己
  // 自伤检查留 30px 余量：擦身而过的反弹弹会逼自己一直躲闪，等于丢掉射击节奏。
  const res = traceShot(obs, idx, mx, my, angleDeg, enemies, st, path, me.x, me.y, 2.6, 30);
  if (res.selfHit || res.hitId === null) return false;
  const bullets = obs.bullets || [];
  let own = 0;
  for (let i = 0; i < bullets.length; i++) {
    if (bullets[i] && bullets[i].owner === obs.me) own++;
  }
  // 场上自己的弹太多时收手：长距离弹命中率低，反弹回来还会逼自己躲闪。
  if (own >= 5) return false;
  if (own >= 3 && res.t > 0.35) return false;
  if (res.t > 0.75 && own >= 2) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 主决策
// ---------------------------------------------------------------------------

function init(info) {
  if (info && info.state) info.state.tick = 0;
}

// ---------------------------------------------------------------------------
// 预热：沙箱加载时会用空局面调用一次 decide（100ms 预算），
// 这里把热点函数都跑几遍，避免第一回合 JIT/分配尖峰撞上 10ms 硬超时。
// ---------------------------------------------------------------------------

function warmupBot(obs, st) {
  if (st.warmed) return;
  st.warmed = true;
  try {
    const C = obs.constants || {};
    const TANK = C.TANK || {};
    const BULLET = C.BULLET || {};
    const tp = (TANK.turnSpeed || 150) / 60;
    const me = botFindMe(obs) || { x: 100, y: 100, angle: 45, id: 1, alive: true };
    const wallList = [[me.x + 160, 0, me.x + 160, 800]];
    const idx = buildWallIndex(wallList, obs.arena);
    const target = { id: 2, x: me.x + 220, y: me.y + 30, angle: 0, speed: 0, alive: true, me: false };
    const budget = {
      me: obs.me,
      phase: 'playing',
      time_left: 50,
      arena: obs.arena,
      constants: C,
      walls: wallList,
      tanks: [me, target],
      bullets: [{ x: me.x + 90, y: me.y, vx: -320, vy: 0, owner: 2, bounces_left: 5 }],
      scores: [],
      events: [],
    };
    const scratch = { tick: 1, track: { 2: { vx: 0, vy: 0 } }, bfPool: [] };
    const simA = new Float64Array(72);
    const simB = new Float64Array(72);
    const bestA = new Float64Array(72);
    const bestB = new Float64Array(72);
    for (let k = 0; k < 6; k++) {
      const futures = buildBulletFutures(budget, idx, BULLET.speed || 320, 16, scratch);
      bulletsThreaten(futures, me, 26);
      simulateSelf(me, (k % 3) - 1, (k % 3) - 1, 45, idx, TANK, tp, 72, simA, simB);
      chooseEvasive(
        budget, { lastDodgeTurn: 99, lastDodgeThr: 99 }, me, idx, futures, TANK, tp,
        [target.x, target.y], simA, simB, bestA, bestB,
      );
      traceShot(budget, idx, me.x + 20, me.y, 45, [target], scratch, null, me.x, me.y, 0.5);
    }
    findBankShot(budget, scratch, me, [target], target, idx, TANK, BULLET);
    // 用小尺寸网格跑一遍 BFS 路径重建
    const nav = { cols: 200, rows: 200, walk: new Uint8Array(40000), ready: true, radius: 15 };
    nav.walk.fill(1);
    scratch.fineNav = nav;
    fineWaypoint(idx, scratch, me, me.x + 60, me.y + 60, TANK);
  } catch (err) {
    // 预热失败不影响正式回合
  }
}

function decide(obs, state) {
  const st = state || {};
  st.tick = (st.tick || 0) + 1;

  const me = botFindMe(obs);
  if (!me || !me.alive || obs.phase !== 'playing') return BOT_NOOP;

  const tanks = obs.tanks || [];
  const enemies = [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (t && !t.me && t.alive) enemies.push(t);
  }
  if (enemies.length === 0) {
    warmupBot(obs, st);
    return BOT_NOOP;
  }

  try {
    const C = obs.constants || {};
    const TANK = C.TANK || {};
    const BULLET = C.BULLET || {};
    const turnPerTick = (TANK.turnSpeed || 150) / 60;
    const muzzle = TANK.muzzleOffset || 20;
    const timeLeft = typeof obs.time_left === 'number' ? obs.time_left : 60;
    const walls = obs.walls || [];

    if (!st.wallIndex) st.wallIndex = buildWallIndex(walls, obs.arena);
    const idx = st.wallIndex;
    st.arena = obs.arena;
    if (!st.fineNav) st.fineNav = createFineNav(TANK, obs.arena);
    advanceFineNav(st.fineNav, idx);
    if (!st.simA) {
      st.simA = new Float64Array(72);
      st.simB = new Float64Array(72);
      st.bestA = new Float64Array(72);
      st.bestB = new Float64Array(72);
      st.bfPool = [];
    }

    updateTankTracks(obs, st);

    // ---- 威胁预测 ----
    const futures = buildBulletFutures(obs, idx, BULLET.speed || 320, 72, st);
    const threat = bulletsThreaten(futures, me, 26);

    // ---- 目标与视线 ----
    const pick = chooseTarget(obs, me, enemies, st);
    const target = pick.target;
    const tDist = pick.dist;

    let turn = 0;
    let thr = 0;
    let wantAngle = null;
    let aiming = false;
    let path = null;

    if (threat) {
      // ---- 规避：优先保命 ----
      const goal = pick.los && target ? [target.x, target.y] : null;
      const ev = chooseEvasive(
        obs, st, me, idx, futures, TANK, turnPerTick, goal,
        st.simA, st.simB, st.bestA, st.bestB,
      );
      turn = ev.turn;
      thr = ev.thr;
      path = { xs: st.bestA, ys: st.bestB, a0: ev.a0, x0: ev.x0, y0: ev.y0 };
      st.lastDodgeTurn = turn;
      st.lastDodgeThr = thr;
      st.unstick = 0;
    } else {
      st.lastDodgeTurn = 99;
      st.lastDodgeThr = 99;

      let wantThr = 0;
      aiming = Boolean(target && pick.los && tDist <= 620);
      if (aiming) {
        // ---- 有视线：精确瞄准 ----
        wantAngle = aimAngleAt(me, target, st, BULLET.speed || 320, muzzle);
        if (tDist > 430) wantThr = 1;
        else if (tDist < 270) wantThr = -1;
        else wantThr = 0;
        if (timeLeft < 12) wantThr = tDist > 110 ? 1 : 0;
      } else if (target) {
        // ---- 无视线：先尝试一次反弹射击，否则寻路 ----
        let bank = null;
        const bankOk =
          tDist < 520 &&
          timeLeft > 10 &&
          (st.bankCooldownUntil === undefined || st.tick >= st.bankCooldownUntil);
        if (bankOk) {
          bank = findBankShot(obs, st, me, enemies, target, idx, TANK, BULLET);
        }
        if (bank) {
          wantAngle = bank.angle;
          wantThr = 0;
          st.bankHold = (st.bankHold || 0) + 1;
          if (st.bankHold > 55) {
            st.bankCooldownUntil = st.tick + 70;
            st.bankHold = 0;
          }
        } else {
          st.bankHold = 0;
          const wp = getWaypoint(obs, st, me, target, idx, TANK);
          if (wp) wantAngle = normDeg(deg(Math.atan2(wp[1] - me.y, wp[0] - me.x)));
          else wantAngle = normDeg(deg(Math.atan2(target.y - me.y, target.x - me.x)));
          wantThr = 1;
        }
      } else {
        wantAngle = null;
        wantThr = 0;
      }

      // ---- 障碍处理 ----
      const r = TANK.radius || 14;
      if (wantAngle !== null && wantThr > 0) {
        if (Math.abs(angleDiff(me.angle, wantAngle)) > 70) {
          wantThr = 0; // 大角度先原地转
        }
      }
      if (aiming) {
        // 有视线时优先保住炮口指向：前方贴墙就停车继续瞄，不为了绕路丢掉射击机会
        if (wantAngle !== null && wantThr > 0 &&
            probeAhead(idx, me.x, me.y, wantAngle, 30, r)) {
          wantThr = 0;
        }
        if (wantAngle !== null && wantThr < 0 &&
            clearRun(idx, me.x, me.y, normDeg(me.angle + 180), 30, r) < 14) {
          // 后退被墙挡住：停车继续瞄。以前这里把 wantAngle 改成 ±60°，
          // 每个 tick 又按当前车头重算，等于一直追一个 60° 外的角，原地转圈。
          wantThr = 0;
        }
      } else if (st.avoidUntil !== undefined && st.tick < st.avoidUntil) {
        // 正在倒车脱困：保持朝向直线倒车，忽略“勉强可走”的前方，打破来回震荡
        wantAngle = normDeg(me.angle);
        wantThr = -1;
      } else if (wantAngle !== null && wantThr > 0) {
        if (probeAhead(idx, me.x, me.y, wantAngle, 30, r)) {
          // 前方被挡：在若干候选方向里挑能走最远的，避免对着墙原地不动
          let bestAngle = wantAngle;
          let bestRun = -1;
          const offs = [-90, -60, -35, 0, 35, 60, 90];
          for (let oi = 0; oi < offs.length; oi++) {
            const cand = normDeg(wantAngle + offs[oi]);
            const run = clearRun(idx, me.x, me.y, cand, 52, r);
            if (run > bestRun) {
              bestRun = run;
              bestAngle = cand;
            }
          }
          if (bestRun < 22) {
            // 前方几乎堵死：保持朝向倒车一小段
            st.avoidUntil = st.tick + 12;
            wantAngle = normDeg(me.angle);
            wantThr = -1;
          } else {
            wantAngle = bestAngle;
          }
        }
      }
      if (!aiming && wantAngle !== null && wantThr < 0) {
        if (clearRun(idx, me.x, me.y, normDeg(me.angle + 180), 30, r) < 14) {
          // 后方也堵：向更空的一侧原地转，别僵住
          const leftRun = clearRun(idx, me.x, me.y, normDeg(me.angle - 60), 40, r);
          const rightRun = clearRun(idx, me.x, me.y, normDeg(me.angle + 60), 40, r);
          wantAngle = normDeg(me.angle + (leftRun >= rightRun ? -60 : 60));
          wantThr = 0;
        }
      }

      if (wantAngle !== null) {
        const diff = angleDiff(me.angle, wantAngle);
        turn = diff > TURN_DEADBAND ? 1 : diff < -TURN_DEADBAND ? -1 : 0;
        thr = wantThr;
      } else {
        turn = 0;
        thr = 0;
      }

      // ---- 卡住检测：长时间推墙不动就倒车换向 ----
      if (thr !== 0) {
        if (st.lastX !== undefined) {
          const moved = Math.hypot(me.x - st.lastX, me.y - st.lastY);
          st.stuck = moved < 0.25 ? (st.stuck || 0) + 1 : 0;
        }
      } else {
        st.stuck = 0;
      }
      st.lastX = me.x;
      st.lastY = me.y;
      // 30 tick 窗口内“一直想走却没挪窝”（含来回震荡）也算卡住
      st.winTicks = (st.winTicks || 0) + 1;
      st.winMove = (st.winMove || 0) + (thr !== 0 ? 1 : 0);
      if (st.winX === undefined) {
        st.winX = me.x;
        st.winY = me.y;
        st.winMax = 0;
      }
      const winDist = Math.hypot(me.x - st.winX, me.y - st.winY);
      if (winDist > st.winMax) st.winMax = winDist;
      if (st.winTicks >= 30) {
        if (st.winMove >= 16 && st.winMax < 12) {
          st.unstick = 26;
          st.unstickDir = Math.random() < 0.5 ? -1 : 1;
          st.avoidUntil = st.tick + 14;
        }
        st.winTicks = 0;
        st.winMove = 0;
        st.winMax = 0;
        st.winX = me.x;
        st.winY = me.y;
      }
      if (st.unstick && st.unstick > 0) {
        st.unstick -= 1;
        turn = st.unstickDir || 1;
        thr = -1;
        wantAngle = null;
      } else if ((st.stuck || 0) > 24) {
        st.stuck = 0;
        st.unstick = 20;
        st.unstickDir = Math.random() < 0.5 ? -1 : 1;
        turn = st.unstickDir;
        thr = -1;
        wantAngle = null;
      }

      path = simulateSelf(me, turn, thr, wantAngle, idx, TANK, turnPerTick, 72, st.bestA, st.bestB);
    }

    // ---- 开火：用“转向、移动之后”的位姿验证 ----
    let fire = false;
    if (me.canFire && path) {
      const poseAngle = path.a0;
      const mx = path.x0 + Math.cos(rad(poseAngle)) * muzzle;
      const my = path.y0 + Math.sin(rad(poseAngle)) * muzzle;
      // 有明显视线但炮口还差很多时，不必做完整轨迹验证；开火只会浪费冷却。
      let skip = false;
      if (aiming && wantAngle !== null) {
        const tol = deg(Math.atan2(24, Math.max(50, tDist))) + 3;
        if (Math.abs(angleDiff(poseAngle, wantAngle)) > tol) skip = true;
      }
      if (!skip) fire = tryFire(obs, st, idx, mx, my, poseAngle, enemies, path, me, TANK);
    }

    return {
      up: thr > 0,
      down: thr < 0,
      left: turn < 0,
      right: turn > 0,
      fire,
    };
  } catch (err) {
    log('bot error', err && err.message ? err.message : String(err));
    return BOT_NOOP;
  }
}
