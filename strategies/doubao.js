/*
 * doubao 坦克策略
 *
 * 一、怎样识别一次可命中的直射：
 *   选定动作后先按引擎顺序预测「转完 2.5°、走完一步」后的车体位姿，炮口取车头前 20px；
 *   炮口不碰墙、视线通畅后，用解析射线-圆求交同时检查敌车当前中心、按净位移速度外推的
 *   提前点、以及沿敌车车头方向前进/倒车一个飞行时间后的两个可达端点；多数情形相交即开火。
 *   贴脸对射时再用命中容差 asin(18/d) 做一次快速领射复核。反弹回自身 21px 内的弹道拒射。
 *
 * 二、近距离对峙怎样打破：
 *   200px 内有射线、冷却就绪却连续约 2s 打不出枪，就锁定一个换位点（敌车前后轴侧面），
 *   期间只认换位点不再来回摇头；到位或超时后重新瞄准。贴脸（<320px 且有射线）时车头
 *   始终咬住目标，靠前后变速破坏对方提前量：自己装填时后撤，对方装填时压上去补枪。
 *
 * 三、没有射机时怎样换位：
 *   视线被墙挡住时，选挡射线那堵墙的端点外侧作为探出点；直达不通就用 nextWaypoint 沿
 *   导航网格逼近。无射线但敌车在 420px 内时炮口先转向敌车，避免一开门被先手。位置约
 *   0.23s 不动则扫描开阔方向驶出脱困。来弹按反弹轨迹推演 1.5s，对 7 组油门×转向
 *   动作逐帧模拟车身选最安全方案；躲完仍用新位姿复核开火，躲避分支不整体关火。
 */

const R = Math.PI / 180;
const clamp = (x, l, h) => Math.max(l, Math.min(h, x));
const stop = () => ({ up: false, down: false, left: false, right: false, fire: false });

function setup(o, s) {
  const C = o.constants || {};
  const TC = C.TANK || {};
  const BC = C.BULLET || {};
  const walls = o.walls || [];
  s.boxes = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const x1 = Math.min(w[0], w[2]);
    const x2 = Math.max(w[0], w[2]);
    const y1 = Math.min(w[1], w[3]);
    const y2 = Math.max(w[1], w[3]);
    s.boxes.push({ x1: x1, y1: y1, x2: x2, y2: y2, vert: x1 === x2 });
  }
  s.w = (o.arena && o.arena.width) || 1280;
  s.h = (o.arena && o.arena.height) || 800;
  s.pad = (C.WALL_THICKNESS || 8) / 2;
  s.r = TC.radius || 14;
  s.br = BC.radius || 4;
  s.bs = BC.speed || 320;
  s.bounces = BC.maxBounces !== undefined ? BC.maxBounces : 5;
  s.nose = TC.muzzleOffset || 20;
  s.speed = TC.speed || 110;
  s.step = (TC.turnSpeed || 150) / 60;
  s.tick = 0;
  s.track = {};
  s.band = null;
  s.stuck = 0;
  s.detach = 0;
  s.detAng = null;
  s.px = null;
  s.py = null;
  s.target = null;
  s.flank = null;
  s.wp = null;
  s.quiet = 0;
  s.relocate = null;
  s.fired = null;
  s.prevDrive = 0;
  s.cut = 1;
  s.bestDist = Infinity;
  s.progress = 0;
  s.avoid = null;
}

// 解析射线与扩张墙盒/边界求交；返回 [距离, 反射轴(1竖 2横 0无), 墙盒]。
function cast(s, x, y, u, v, limit, r) {
  let d = limit;
  let axis = 0;
  let wall = null;
  const p = r + s.pad;
  const hit = (t, k) => { if (t >= -0.001 && t < d) { d = Math.max(0, t); axis = k; } };
  if (u > 0) hit((s.w - p - x) / u, 1); else if (u < 0) hit((p - x) / u, 1);
  if (v > 0) hit((s.h - p - y) / v, 2); else if (v < 0) hit((p - y) / v, 2);
  const iu = Math.abs(u) > 1e-9 ? 1 / u : Infinity;
  const iv = Math.abs(v) > 1e-9 ? 1 / v : Infinity;
  for (let i = 0; i < s.boxes.length; i++) {
    const b = s.boxes[i];
    const l = b.x1 - p - x, rr = b.x2 + p - x, t = b.y1 - p - y, f = b.y2 + p - y;
    if ((l > 0 && u <= 0) || (rr < 0 && u >= 0) || (t > 0 && v <= 0) || (f < 0 && v >= 0)) continue;
    const ax = iu === Infinity ? -Infinity : (u > 0 ? l : rr) * iu;
    const ay = iv === Infinity ? -Infinity : (v > 0 ? t : f) * iv;
    const enter = Math.max(ax, ay);
    if (enter < 0 || enter >= d) continue;
    if ((iu !== Infinity && enter > (u > 0 ? rr : l) * iu) || (iv !== Infinity && enter > (v > 0 ? f : t) * iv)) continue;
    d = enter;
    axis = b.vert ? 1 : 2;
    wall = b;
  }
  return [d, axis, wall];
}

// 圆是否不碰任何扩张墙盒与边界。
function fits(s, x, y, r) {
  if (x < r || x > s.w - r || y < r || y > s.h - r) return false;
  const p = r + s.pad;
  for (let i = 0; i < s.boxes.length; i++) {
    const b = s.boxes[i];
    const dx = Math.max(0, b.x1 - x, x - b.x2);
    const dy = Math.max(0, b.y1 - y, y - b.y2);
    if (dx * dx + dy * dy < p * p) return false;
  }
  return true;
}

// 模拟自己这颗子弹（含反弹）1.1s 内是否会回到自己车身附近；0 次反弹不伤己。
function selfBounceHit(s, mx, my, u, v, px, py) {
  let x = mx, y = my, uu = u, vv = v, t = 0, bounces = 0;
  const h = 1.1, rr = s.r + s.br + 3;
  let guard = 0;
  while (t < h && guard++ < 12) {
    const hit = cast(s, x, y, uu, vv, (h - t) * s.bs, s.br);
    const d = hit[0], axis = hit[1], dt = d / s.bs;
    if (bounces >= 1 && miss2(x - px, y - py, uu * s.bs, vv * s.bs, dt) < rr * rr) return true;
    if (!axis) break;
    x += uu * d;
    y += vv * d;
    t += dt;
    bounces++;
    if (bounces > s.bounces) break;
    if (axis === 1) uu = -uu; else vv = -vv;
    x += uu * 0.05;
    y += vv * 0.05;
  }
  return false;
}

// 相对速度下一段 dt 内的最近距离平方。
function miss2(dx, dy, vx, vy, dt) {
  const vv = vx * vx + vy * vy;
  const t = vv > 1e-8 ? clamp(-(dx * vx + dy * vy) / vv, 0, dt) : 0;
  dx += vx * t;
  dy += vy * t;
  return dx * dx + dy * dy;
}

function clearPath(s, x, y, gx, gy, r) {
  const dx = gx - x, dy = gy - y;
  const d = Math.hypot(dx, dy);
  return d < 1 || !cast(s, x, y, dx / d, dy / d, d, r)[1];
}

// 敌车速度：帧间位移 EMA；急停/换向先收回瞄点，持续同向才逐渐领射。
function trackEnemy(s, q) {
  let v = s.track[q.id];
  if (!v) { v = { x: q.x, y: q.y, vx: 0, vy: 0, run: 0 }; s.track[q.id] = v; }
  const ivx = v.x == null ? q.speed * Math.cos(q.angle * R) : clamp(60 * (q.x - v.x), -s.speed, s.speed);
  const ivy = v.y == null ? q.speed * Math.sin(q.angle * R) : clamp(60 * (q.y - v.y), -s.speed, s.speed);
  v.x = q.x;
  v.y = q.y;
  v.raw = q;
  if (v.vx * ivx + v.vy * ivy <= 0) { v.vx *= 0.25; v.vy *= 0.25; }
  v.run++;
  v.vx += 0.16 * (ivx - v.vx);
  v.vy += 0.16 * (ivy - v.vy);
  return v;
}

// 挡射线墙的端点外侧探出点。
function flankGoal(s, m, e, wall) {
  if (!wall) return null;
  const vert = wall.vert;
  const side = vert ? (m.x - wall.x1 >= 0 ? 1 : -1) : (m.y - wall.y1 >= 0 ? 1 : -1);
  let best = Infinity;
  let goal = null;
  for (const end of [-1, 1]) {
    for (const gap of [35, 92]) {
      for (const face of [side, -side]) {
        const along = vert ? (end < 0 ? wall.y1 : wall.y2) + end * gap : (end < 0 ? wall.x1 : wall.x2) + end * gap;
        const across = vert ? wall.x1 : wall.y1;
        const x = vert ? across + face * 28 : along;
        const y = vert ? along : across + face * 28;
        if (!fits(s, x, y, s.r + 2)) continue;
        const walk = Math.hypot(x - m.x, y - m.y);
        if (walk < 10) continue;
        const visible = clearPath(s, x, y, e.x, e.y, s.br);
        const pathOk = clearPath(s, m.x, m.y, x, y, s.r + 1);
        const retry = s.avoid && Math.hypot(s.avoid[0] - x, s.avoid[1] - y) < 65 ? 270 : 0;
        const cost = walk + 0.55 * Math.hypot(e.x - x, e.y - y) + (visible ? 0 : 150) + (pathOk ? 0 : 180) + retry;
        if (cost < best) { best = cost; goal = [x, y]; }
      }
    }
  }
  return goal;
}

// 来弹威胁段：含反弹；己方 0 次反弹弹不伤自己。
function collectThreats(o, s, m, e) {
  const seg = [];
  const h = 1.5;
  const bullets = o.bullets || [];
  for (let bi = 0; bi < bullets.length; bi++) {
    const b = bullets[bi];
    const dx = b.x - m.x, dy = b.y - m.y;
    if (dx * dx + dy * dy > ((s.bs + s.speed) * h + 28) ** 2) continue;
    const isMine = b.owner === m.id;
    let u = b.vx / s.bs, v = b.vy / s.bs;
    let x = b.x, y = b.y, t = 0;
    let bounces = s.bounces - (b.bounces_left === undefined ? s.bounces : b.bounces_left);
    let guard = 0;
    while (t < h && guard++ < 14) {
      const hit = cast(s, x, y, u, v, (h - t) * s.bs, s.br);
      const d = hit[0], axis = hit[1];
      const dt = d / s.bs;
      if (!isMine || bounces >= 1) {
        const reach = s.speed * (t + dt) + 39;
        if (miss2(x - m.x, y - m.y, u * s.bs, v * s.bs, dt) < reach * reach) {
          seg.push([x, y, u * s.bs, v * s.bs, t, t + dt, 1]);
        }
      }
      if (!axis) break;
      x += u * d;
      y += v * d;
      t += dt;
      bounces++;
      if (bounces > s.bounces) break;
      if (axis === 1) u = -u; else v = -v;
      x += u * 0.05;
      y += v * 0.05;
    }
  }
  // 软威胁：敌车炮口已对准我且装填就绪。
  if (e.raw.canFire && (!m.canFire || e.raw.distance > 200) && e.raw.distance < 415) {
    const a = e.raw.angle * R;
    const u = Math.cos(a), v = Math.sin(a);
    const x = e.x + s.nose * u, y = e.y + s.nose * v;
    if (miss2(x - m.x, y - m.y, u * s.bs, v * s.bs, 1.25) < 40 * 40) {
      const d = cast(s, x, y, u, v, s.bs * 1.25, s.br)[0];
      seg.push([x, y, u * s.bs, v * s.bs, 0, d / s.bs, 0.34]);
    }
  }
  return seg;
}

// 7 组动作里选躲弹代价最低的；贴脸对射且无紧急来弹时保持当前动作。
function planDodge(s, m, seg, drive, steer, commit) {
  if (!seg.length) return [drive, steer];
  const cost = (move, turn, steps) => {
    let x = m.x, y = m.y, a = m.angle, worst = 0, sum = 0;
    for (let i = 0; i < 15; i++) {
      const t = i / 10, ox = x, oy = y;
      if (i < steps) a += turn * s.step * 6;
      if (move !== 0) {
        const u = move * s.speed * 0.1 * Math.cos(a * R);
        const v = move * s.speed * 0.1 * Math.sin(a * R);
        if (fits(s, x + u, y + v, s.r)) { x += u; y += v; }
        else { if (fits(s, x + u, y, s.r)) x += u; if (fits(s, x, y + v, s.r)) y += v; }
      }
      const vx = (x - ox) * 10, vy = (y - oy) * 10;
      for (let k = 0; k < seg.length; k++) {
        const z = seg[k];
        const lo = Math.max(t, z[4]), hi = Math.min(t + 0.1, z[5]);
        if (lo >= hi) continue;
        const ddx = z[0] + z[2] * (lo - z[4]) - ox - vx * (lo - t);
        const ddy = z[1] + z[3] * (lo - z[4]) - oy - vy * (lo - t);
        const d2 = miss2(ddx, ddy, z[2] - vx, z[3] - vy, hi - lo);
        if (d2 >= 36 * 36) continue;
        const gap = Math.sqrt(d2);
        const p = z[6] * (Math.max(0, 36 - gap) * 1.4 + Math.max(0, 22 - gap) * 7 + (gap < 18 ? 95 : 0)) / (0.45 + lo);
        worst = Math.max(worst, p);
        sum += p;
      }
    }
    return worst + sum * 0.07;
  };
  if (commit) {
    let urgent = false;
    for (let k = 0; k < seg.length; k++) {
      const z = seg[k];
      if (z[4] < 0.26 && miss2(z[0] - m.x, z[1] - m.y, z[2], z[3], Math.min(0.26, z[5])) < (s.r + s.br + 3) ** 2) { urgent = true; break; }
    }
    if (!urgent) return [drive, steer];
  }
  let best = cost(drive, steer, 2);
  let out = [drive, steer];
  if (best < 2) return out;
  for (const mv of [1, -1, 0]) {
    for (const k of [0, -1, 1]) {
      if (mv === 0 && k !== 0) continue;
      const p = cost(mv, k, 4) + (mv !== drive ? 2 : 0) + (k !== steer ? 1 : 0) + (mv !== s.prevDrive ? 1 : 0);
      if (p < best) { best = p; out = [mv, k]; }
    }
  }
  return out;
}

// 直射：圆-射线求交，检查中心/提前点/前后可达端点。
function directShot(s, e, x, y, u, v, reach, needAll) {
  const intersects = (dx, dy, vx, vy) => {
    const vv = vx * vx + vy * vy, dot = dx * vx + dy * vy;
    const off = dx * vy - dy * vx;
    const disc = (s.r + s.br) ** 2 * vv - off * off;
    if (disc <= 0) return false;
    const chord = Math.sqrt(disc);
    return dot + chord >= 0 && Math.max(0, (dot - chord) / vv) * s.bs < reach;
  };
  const dx = e.x - x, dy = e.y - y;
  const bx = u * s.bs, by = v * s.bs;
  const center = intersects(dx, dy, bx, by);
  const track = intersects(dx, dy, bx - e.vx, by - e.vy);
  if (!needAll && (track || (center && e.raw.distance <= 200))) return true;
  const ax = s.speed * Math.cos(e.raw.angle * R), ay = s.speed * Math.sin(e.raw.angle * R);
  const forward = intersects(dx, dy, bx - ax, by - ay);
  const reverse = intersects(dx, dy, bx + ax, by + ay);
  return needAll ? center && track && forward && reverse : Number(center) + Number(forward) + Number(reverse) >= 2;
}

// 顺路折射打分：弹道反弹后扫过敌车预测位置才算数；弹回自己则拒射。
function bounceShot(s, m, e, a, x, y) {
  let u = Math.cos(a * R), v = Math.sin(a * R);
  const mx = x + s.nose * u, my = y + s.nose * v;
  if (!fits(s, mx, my, s.br)) return -100;
  let best = -100;
  let t = 0, bounces = 0, px = mx, py = my;
  while (bounces <= 2 && t < 2.65) {
    const hit = cast(s, px, py, u, v, (2.65 - t) * s.bs, s.br);
    const d = hit[0], axis = hit[1];
    const dt = d / s.bs;
    if (bounces >= 1 && t < 0.85 && miss2(px - x, py - y, u * s.bs, v * s.bs, dt) < 23 * 23) return -100;
    const dx = px - e.x - e.vx * t, dy = py - e.y - e.vy * t;
    const mv = miss2(dx, dy, u * s.bs - e.vx, v * s.bs - e.vy, dt);
    const still = miss2(px - e.x, py - e.y, u * s.bs, v * s.bs, dt);
    const err = Math.min(Math.sqrt(mv), Math.sqrt(still) + (Math.abs(e.vx) + Math.abs(e.vy) > 35 ? 9 : 1));
    if (err < 16.8) { best = 90 - err * 1.65 - t * 12 - 6 * bounces; break; }
    if (!axis) break;
    px += u * d;
    py += v * d;
    t += dt;
    bounces++;
    if (axis === 1) u = -u; else v = -v;
    px += u * 0.05;
    py += v * 0.05;
  }
  return best;
}

function navPoint(s, gx, gy) {
  let wp = null;
  try { wp = nextWaypoint(gx, gy, 2); } catch (e) { wp = null; }
  if (wp && wp.length === 2 && isFinite(wp[0]) && isFinite(wp[1])) return [wp[0], wp[1]];
  return [gx, gy];
}

function decide(o, s) {
  s = s || {};
  try { return think(o, s); } catch (e) { return stop(); }
}

function think(o, s) {
  if (!o || o.phase !== 'playing') return stop();
  const tanks = o.tanks || [];
  let m = null;
  for (let i = 0; i < tanks.length; i++) {
    if (tanks[i].me || tanks[i].id === o.me) { m = tanks[i]; break; }
  }
  if (!m || !m.alive) return stop();
  if (!s.boxes) setup(o, s);
  s.tick++;

  // ---- 目标选择：距离为主，视线可达与粘滞加权 ----
  let e = null;
  let priority = Infinity;
  for (let i = 0; i < tanks.length; i++) {
    const q = tanks[i];
    if (q.id === m.id || !q.alive) continue;
    const v = trackEnemy(s, q);
    const los = clearPath(s, m.x, m.y, q.x, q.y, s.br);
    const p = q.distance - (q.id === s.target ? 60 : 0) - (los ? 120 : 0);
    if (p < priority) { e = v; priority = p; }
  }
  if (!e) return stop();
  const changed = e.raw.id !== s.target;
  if (changed) {
    s.target = e.raw.id;
    s.flank = null;
    s.wp = null;
    s.avoid = null;
    s.quiet = 0;
    s.relocate = null;
  }

  const dx = e.x - m.x, dy = e.y - m.y;
  const d = Math.max(0.01, Math.hypot(dx, dy));
  const wallHit = cast(s, m.x, m.y, dx / d, dy / d, d, s.br);
  const los = !wallHit[1];
  const brawl = los && d < 320;
  let a;
  let drive = 1;

  if (los) {
    s.flank = null;
    s.wp = null;
    s.avoid = null;
    // 迭代一次飞行时间求领射点；起步/换向未稳定时收回提前量。
    let t = Math.max(0, (d - s.nose) / s.bs);
    for (let i = 0; i < 3; i++) t = Math.max(0, (Math.hypot(dx + e.vx * t, dy + e.vy * t) - s.nose) / s.bs);
    t *= Math.min(1, e.run / 16) * clamp(((d - s.nose) * s.speed / s.bs - (s.r + s.br)) / (2 * s.r), 0, 1);
    if (!clearPath(s, e.x, e.y, e.x + e.vx * t, e.y + e.vy * t, s.r)) t = 0;
    a = Math.atan2(dy + e.vy * t, dx + e.vx * t) / R;

    if (brawl) {
      // 贴脸对射：车头咬住目标，前后变速破坏预判。
      s.quiet = 0;
      s.relocate = null;
      if (d < 88) s.band = 0; else if (d > 152) s.band = 1; else if (s.band == null) s.band = 1;
      if (!m.canFire) drive = -1;
      else if (!e.raw.canFire) drive = 1;
      else drive = s.band ? 1 : -1;
      const nx = m.x + drive * s.speed / 60 * Math.cos(m.angle * R);
      const ny = m.y + drive * s.speed / 60 * Math.sin(m.angle * R);
      if (drive && !fits(s, nx, ny, s.r)) drive = drive > 0 ? 0 : -1;
    } else {
      // 装填前半段斜切，不沿刚发出的弹道追；后半段留回正时间。
      const reload = s.fired == null ? 99 : s.tick - s.fired;
      if (!m.canFire && reload < 14 && d > 120) {
        const side = Math.sin(e.raw.angle * R) * (dx) - Math.cos(e.raw.angle * R) * (dy) >= 0 ? 1 : -1;
        if (s.tick - s.fired <= 2 || !s.cut) s.cut = side;
        const cut = a + s.cut * 29;
        const cu = Math.cos(cut * R), cv = Math.sin(cut * R);
        if (clearPath(s, m.x, m.y, m.x + cu * 42, m.y + cv * 42, s.r)) a = cut;
      }
      // 对峙换位：锁定敌车前后轴侧面一点，期间不再来回切瞄。
      s.quiet = d <= 200 ? s.quiet + 1 : 0;
      const quietLimit = o.time_left < 10 ? 78 : 126;
      if (s.quiet > quietLimit && !s.relocate) {
        const ex = Math.cos(e.raw.angle * R), ey = Math.sin(e.raw.angle * R);
        const gap = 4 * s.r;
        for (const sign of [-1, 1]) {
          const gx = e.x + sign * gap * ex, gy = e.y + sign * gap * ey;
          if (fits(s, gx, gy, s.r) && clearPath(s, m.x, m.y, gx, gy, s.r)) {
            s.relocate = [gx, gy, s.tick + 45];
            break;
          }
        }
        s.quiet = 0;
      }
      if (s.relocate) {
        const gx = s.relocate[0], gy = s.relocate[1], until = s.relocate[2];
        if (s.tick >= until || Math.hypot(m.x - gx, m.y - gy) < s.r) s.relocate = null;
        else a = Math.atan2(gy - m.y, gx - m.x) / R;
      }
      drive = Math.abs(((a - m.angle + 540) % 360) - 180) > 58 ? 0 : 1;
    }
  } else {
    // ---- 无射线：绕墙端探出，导航逼近 ----
    s.quiet = 0;
    s.relocate = null;
    const f = s.flank;
    const remaining = f ? Math.hypot(m.x - f[0], m.y - f[1]) : 0;
    if (f && remaining + 12 < s.bestDist) { s.bestDist = remaining; s.progress = s.tick; }
    if (f && (remaining < 9 || s.tick - s.progress > (o.time_left < 10 ? 68 : 110))) {
      s.avoid = f;
      s.flank = null;
      s.wp = null;
    }
    if (!s.flank) {
      s.flank = flankGoal(s, m, e, wallHit[2]);
      s.progress = s.tick;
      s.bestDist = Infinity;
    }
    let gx = e.x, gy = e.y;
    if (s.flank) { gx = s.flank[0]; gy = s.flank[1]; }
    if (!clearPath(s, m.x, m.y, gx, gy, s.r + 1)) {
      if (!s.wp || s.tick % 12 === 1 || Math.hypot(m.x - s.wp[0], m.y - s.wp[1]) < 8) {
        s.wp = navPoint(s, gx, gy);
        if (s.wp && !clearPath(s, m.x, m.y, s.wp[0], s.wp[1], s.r)) s.wp = navPoint(s, gx, gy);
      }
      gx = s.wp[0]; gy = s.wp[1];
    } else s.wp = null;
    a = Math.atan2(gy - m.y, gx - m.x) / R;
    // 隔墙也提前把炮口转向敌车，避免开门被先手。
    const toE = Math.atan2(dy, dx) / R;
    if (d < 420) a = toE;
    drive = Math.abs(((a - m.angle + 540) % 360) - 180) > 52 ? 0 : 1;
  }

  // ---- 卡死脱困 ----
  const moved = s.px == null ? 0 : Math.hypot(m.x - s.px, m.y - s.py);
  if (drive !== 0 && moved < 0.45) s.stuck++; else s.stuck = 0;
  s.px = m.x; s.py = m.y;
  if (s.stuck > 14) {
    s.detach = s.tick + 30;
    let bestAng = m.angle, bestRoom = -1;
    for (const off of [-135, -90, -45, 0, 45, 90, 135]) {
      const ang = m.angle + off;
      const ux = Math.cos(ang * R), uy = Math.sin(ang * R);
      let room = 0;
      while (room < 90 && fits(s, m.x + ux * (room + 10), m.y + uy * (room + 10), s.r)) room += 10;
      if (room > bestRoom) { bestRoom = room; bestAng = ang; }
    }
    s.detAng = bestAng;
    s.stuck = 0;
  }
  if (s.detach && s.tick < s.detach) {
    a = s.detAng;
    const ux = Math.cos(s.detAng * R), uy = Math.sin(s.detAng * R);
    drive = fits(s, m.x + ux * 12, m.y + uy * 12, s.r) ? 1 : -1;
  }

  let diff = ((a - m.angle + 540) % 360) - 180;
  let steer = Math.abs(diff) > s.step * 0.5 ? (diff > 0 ? 1 : -1) : 0;

  // ---- 躲弹：装填前段允许完整躲弹，贴脸非紧急保持动作 ----
  const reload = s.fired == null ? 99 : s.tick - s.fired;
  const seg = collectThreats(o, s, m, e);
  [drive, steer] = planDodge(s, m, seg, drive, steer, brawl && (m.canFire || reload >= 22));
  s.prevDrive = drive;

  // ---- 预测本 tick 结束位姿（先转向后移动，与引擎一致）----
  const ang = m.angle + s.step * steer;
  const ar = ang * R;
  const l = drive * s.speed / 60;
  let nx = m.x + l * Math.cos(ar);
  let ny = m.y + l * Math.sin(ar);
  if (!fits(s, nx, m.y, s.r)) nx = m.x;
  if (!fits(s, nx, ny, s.r)) ny = m.y;
  const u = Math.cos(ar), v = Math.sin(ar);
  const mx = nx + s.nose * u, my = ny + s.nose * v;

  // 倒车贴墙保护：后退方向没有落脚空间就不要退。
  if (drive === -1 && !fits(s, m.x - Math.abs(l) * Math.cos(ar), m.y - Math.abs(l) * Math.sin(ar), s.r)) drive = 0;

  let fire = false;
  if (m.canFire && fits(s, mx, my, s.br) && clearPath(s, nx, ny, mx, my, s.br)) {
    const muzzleHit = cast(s, mx, my, u, v, s.w + s.h, s.br);
    const reach = muzzleHit[0];
    // 自弹反弹后是否会回到自己车身；有此风险时直射要求四种未来姿态全部命中。
    const selfRisk = selfBounceHit(s, mx, my, u, v, nx, ny);
    for (let i = 0; i < tanks.length; i++) {
      const q = tanks[i];
      if (!q.alive || q.id === m.id) continue;
      const qv = s.track[q.id] || e;
      if (directShot(s, qv, mx, my, u, v, reach, selfRisk)) { fire = true; break; }
    }
    // 贴脸快速复核：领射点或中心点任一落入容差、视线通即开火。
    if (!fire && brawl) {
      const lt = clamp((d - s.nose) / s.bs, 0, 0.6);
      const px = e.x + e.vx * lt, py = e.y + e.vy * lt;
      const tol = Math.asin(Math.min(1, (s.r + s.br + 1) / d)) / R;
      const errLead = Math.abs(((Math.atan2(py - ny, px - nx) / R - ang + 540) % 360) - 180);
      const errCenter = Math.abs(((Math.atan2(e.y - ny, e.x - nx) / R - ang + 540) % 360) - 180);
      if ((errLead <= tol + 2 || errCenter <= tol + 1.5) && clearPath(s, mx, my, e.x, e.y, s.br)) fire = true;
    }
    // 顺路近程折射。
    if (!fire && !selfRisk && !los && reach > 50) fire = bounceShot(s, m, e, ang, nx, ny) > 62;
  }
  if (fire) { s.fired = s.tick; s.quiet = 0; s.relocate = null; }

  return { up: drive === 1, down: drive === -1, left: steer === -1, right: steer === 1, fire };
}
