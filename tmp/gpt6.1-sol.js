/*
 * 以短时运动规划躲避含反弹的弹道，沿导航点主动接敌。
 * 枚举直射、镜像反射及少量双反射方向，预测敌人移动后瞄准。
 * 开火采用转向、移动后的炮口，并检查反弹自伤与在场弹量。
 * 所有跨 tick 记忆均保存在本回合 state 内。
 */

// 缓存内建对象，避免 vm 全局查找占用决策预算。
const G61Math = Math;

function init(info) {
  if (info && info.state) {
    info.state.tick = 0;
    info.state.side = G61Math.random() < 0.5 ? -1 : 1;
  }
}

function g61Diff(a, b) {
  return ((b - a + 540) % 360 + 360) % 360 - 180;
}

function g61Clamp(x, lo, hi) {
  return G61Math.max(lo, G61Math.min(hi, x));
}

function g61Angle(x, y) {
  return G61Math.atan2(y, x) * 180 / G61Math.PI;
}

function g61Free(e, x, y, radius) {
  if (x < radius || y < radius || x > e.width - radius || y > e.height - radius) return false;
  const reach = radius + e.half;
  const rr = reach * reach;
  for (let i = 0; i < e.walls.length; i++) {
    const w = e.walls[i];
    if (x + reach <= w[0] || x - reach >= w[2] || y + reach <= w[1] || y - reach >= w[3]) continue;
    const dx = x < w[0] ? x - w[0] : x > w[2] ? x - w[2] : 0;
    const dy = y < w[1] ? y - w[1] : y > w[3] ? y - w[3] : 0;
    if (dx * dx + dy * dy < rr) return false;
  }
  return true;
}

// 扩张墙段的射线求交；角点略保守，兼顾子步反弹误差。
function g61Wall(e, x, y, ux, uy, length, padding) {
  let best = length;
  let axis = 0;
  for (let i = 0; i < e.walls.length; i++) {
    const w = e.walls[i];
    const lx = w[0] - padding, hx = w[2] + padding;
    const ly = w[1] - padding, hy = w[3] + padding;
    let a = -1e20, b = 1e20, c = -1e20, d = 1e20;
    if (G61Math.abs(ux) < 1e-9) {
      if (x < lx || x > hx) continue;
    } else {
      a = (lx - x) / ux;
      b = (hx - x) / ux;
      if (a > b) { const z = a; a = b; b = z; }
    }
    if (G61Math.abs(uy) < 1e-9) {
      if (y < ly || y > hy) continue;
    } else {
      c = (ly - y) / uy;
      d = (hy - y) / uy;
      if (c > d) { const z = c; c = d; d = z; }
    }
    const enter = G61Math.max(a, c);
    const exit = G61Math.min(b, d);
    if (enter > exit || exit < 0.02 || enter < -0.15 || enter > best + 0.02) continue;
    const t = G61Math.max(0.02, enter);
    const mask = w[4] ? 1 : 2;
    if (G61Math.abs(t - best) < 0.05 && axis) axis |= mask;
    else if (t < best) { best = t; axis = mask; }
  }
  return [best, axis];
}

function g61Clear(e, x, y, tx, ty, radius) {
  const dx = tx - x, dy = ty - y;
  const len = G61Math.hypot(dx, dy);
  if (len < 0.01) return true;
  return !g61Wall(e, x, y, dx / len, dy / len, len, radius + e.half)[1];
}

// 每段保存起止时间，自己的未反弹子弹标记为无害。
function g61Trace(e, x, y, vx, vy, left, horizon, safe, weight) {
  const speed = G61Math.hypot(vx, vy);
  if (speed < 0.01) return [];
  let ux = vx / speed, uy = vy / speed, t = 0;
  const out = [];
  for (let n = 0; n < 8 && t < horizon; n++) {
    const hit = g61Wall(e, x, y, ux, uy, (horizon - t) * speed, e.half + e.br + 0.5);
    const duration = hit[0] / speed;
    out.push({ x: x, y: y, vx: ux * speed, vy: uy * speed,
      t: t, end: t + duration, safe: safe, weight: weight, bounce: n });
    if (!hit[1] || left <= 0) break;
    t += duration + 0.004;
    x += ux * hit[0];
    y += uy * hit[0];
    if (hit[1] & 1) ux = -ux;
    if (hit[1] & 2) uy = -uy;
    x += ux * 0.12;
    y += uy * 0.12;
    left--;
    safe = false;
  }
  return out;
}

function g61Advance(e, x, y, a, throttle, dt) {
  const distance = e.speed * throttle * dt;
  if (distance === 0) return [x, y];
  const parts = G61Math.max(1, G61Math.ceil(G61Math.abs(distance) / 3.8));
  const dx = G61Math.cos(a * G61Math.PI / 180) * distance / parts;
  const dy = G61Math.sin(a * G61Math.PI / 180) * distance / parts;
  for (let i = 0; i < parts; i++) {
    if (g61Free(e, x + dx, y, e.tr)) x += dx;
    if (g61Free(e, x, y + dy, e.tr)) y += dy;
  }
  return [x, y];
}

function g61Forecast(e, tank) {
  const points = [[tank.x, tank.y]];
  let x = tank.x, y = tank.y, a = tank.angle;
  const throttle = tank.speed > 10 ? 1 : tank.speed < -10 ? -1 : 0;
  const turn = tank.turn === 'left' ? -1 : tank.turn === 'right' ? 1 : 0;
  for (let k = 1; k <= 16; k++) {
    if (k <= 2) a += turn * e.turnRate * 0.15;
    const p = g61Advance(e, x, y, a, throttle, 0.15);
    x = p[0]; y = p[1];
    points.push([x, y]);
  }
  return { tank: tank, points: points };
}

function g61Predict(enemy, t) {
  const u = g61Clamp(t / 0.15, 0, enemy.points.length - 1);
  const k = G61Math.min(enemy.points.length - 2, G61Math.floor(u));
  const f = u - k;
  const a = enemy.points[k], b = enemy.points[k + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

// 两条匀速线段在重叠时间内的最近距离。
function g61Near(s, ax, ay, bx, by, start, end) {
  const lo = G61Math.max(start, s.t), hi = G61Math.min(end, s.end);
  if (lo > hi) return [1e9, hi];
  const dt = end - start;
  const vx = (bx - ax) / dt, vy = (by - ay) / dt;
  const dx = ax + vx * (lo - start) - s.x - s.vx * (lo - s.t);
  const dy = ay + vy * (lo - start) - s.y - s.vy * (lo - s.t);
  const rx = vx - s.vx, ry = vy - s.vy;
  const at = g61Clamp(-(dx * rx + dy * ry) / (rx * rx + ry * ry + 1e-9), 0, hi - lo);
  return [G61Math.hypot(dx + rx * at, dy + ry * at), lo + at];
}

function g61Shot(e, x, y, angle, forecast, precise) {
  const a = angle * G61Math.PI / 180;
  const mx = x + G61Math.cos(a) * e.muzzle, my = y + G61Math.sin(a) * e.muzzle;
  if (!g61Free(e, mx, my, e.br + 1)) return null;
  const path = g61Trace(e, mx, my, G61Math.cos(a) * e.bs, G61Math.sin(a) * e.bs,
    G61Math.min(2, e.maxBounces), 2.25, true, 1);
  let best = null;
  let selfTime = 1e9;
  for (let i = 0; i < path.length; i++) {
    const s = path[i];
    if (!s.safe) {
      const close = g61Near(s, x, y, x, y, 0, 2.3);
      if (close[0] < e.tr + e.br + 7) selfTime = G61Math.min(selfTime, close[1]);
    }
    for (let j = 0; j < forecast.length; j++) {
      const enemy = forecast[j];
      const begin = G61Math.max(0, G61Math.floor(s.t / 0.15));
      const finish = G61Math.min(15, G61Math.floor(s.end / 0.15));
      for (let k = begin; k <= finish; k++) {
        const p = enemy.points[k], q = enemy.points[k + 1];
        const near = g61Near(s, p[0], p[1], q[0], q[1], k * 0.15, (k + 1) * 0.15);
        const allowance = precise ? e.tr + e.br - 2 : e.tr + e.br + 1;
        if (near[0] > allowance || near[1] < 0.015) continue;
        const score = 120 - near[1] * 33 - s.bounce * 10 - near[0] * 1.6;
        if (!best || score > best.score) best = { angle: angle, score: score, hitTime: near[1], path: path };
      }
    }
  }
  if (!best || selfTime < G61Math.min(best.hitTime + 0.15, 0.65)) return null;
  if (selfTime < 1.4) best.score -= 18;
  return best;
}

function g61Aim(e, me, enemies, state) {
  const candidates = [];
  const add = function (x, y) { candidates.push(g61Angle(x - me.x, y - me.y)); };
  if (state.aim) candidates.push(state.aim.angle);
  candidates.push(me.angle, me.angle - e.turnRate / 60, me.angle + e.turnRate / 60);
  const order = e.walls.map(function (w) {
    const x = g61Clamp(me.x, w[0], w[2]), y = g61Clamp(me.y, w[1], w[3]);
    return { w: w, d: G61Math.hypot(x - me.x, y - me.y) };
  }).filter(function (v) { return v.d > 27 && v.d < 650; });
  order.sort(function (a, b) { return a.d - b.d; });
  const mirrors = order.slice(0, 7).map(function (v) {
    const w = v.w;
    const axis = w[4] ? 0 : 1;
    const center = w[axis];
    const from = axis ? me.y : me.x;
    return { axis: axis, plane: center + (from < center ? -1 : 1) * (e.half + e.br + 0.5) };
  });
  const reflect = function (p, w) {
    return w.axis ? [p[0], 2 * w.plane - p[1]] : [2 * w.plane - p[0], p[1]];
  };
  for (let j = 0; j < G61Math.min(enemies.length, 3); j++) {
    const enemy = enemies[j];
    const t = G61Math.hypot(enemy.tank.x - me.x, enemy.tank.y - me.y) / e.bs;
    const p = g61Predict(enemy, t);
    add(enemy.tank.x, enemy.tank.y);
    add(p[0], p[1]);
    add((p[0] + enemy.tank.x) / 2, (p[1] + enemy.tank.y) / 2);
    for (let k = 0; k < mirrors.length; k++) {
      const first = reflect([enemy.tank.x, enemy.tank.y], mirrors[k]);
      const flight = G61Math.hypot(first[0] - me.x, first[1] - me.y) / e.bs;
      const lead = g61Predict(enemy, flight);
      const image = reflect(lead, mirrors[k]);
      add(image[0], image[1]);
      add(first[0], first[1]);
      if (j === 0 && k < 5) {
        const other = mirrors[(k + 1 + G61Math.floor(state.tick / 8) % 5) % mirrors.length];
        const two = reflect(first, other);
        if (G61Math.hypot(two[0] - me.x, two[1] - me.y) < e.bs * 2.2) {
          const q = g61Predict(enemy, G61Math.hypot(two[0] - me.x, two[1] - me.y) / e.bs);
          const image2 = reflect(reflect(q, mirrors[k]), other);
          add(image2[0], image2[1]);
        }
      }
    }
  }
  let best = null;
  const seen = Object.create(null);
  for (let i = 0; i < candidates.length && i < 65; i++) {
    const angle = candidates[i];
    const key = G61Math.round(((angle % 360 + 360) % 360) * 2);
    if (seen[key]) continue;
    seen[key] = true;
    const shot = g61Shot(e, me.x, me.y, angle, enemies, false);
    if (!shot) continue;
    shot.score -= G61Math.abs(g61Diff(me.angle, angle)) * 0.20;
    if (!best || shot.score > best.score) best = shot;
  }
  return best && { angle: best.angle, score: best.score };
}

function g61Motion(e, me, goal, aim, mode, throttle, steer) {
  let x = me.x, y = me.y, a = me.angle, t = 0;
  const points = [{ x: x, y: y, a: a, t: 0 }];
  let firstTurn = 0, firstThrottle = 0;
  for (let k = 0; k < 25; k++) {
    const dt = k === 0 ? 1 / 60 : 0.05;
    let turn = steer, drive = throttle;
    if (mode !== 'fixed') {
      const target = mode === 'aim' ? aim : g61Angle(goal[0] - x, goal[1] - y) + (throttle < 0 ? 180 : 0);
      const difference = g61Diff(a, target);
      turn = G61Math.abs(difference) > e.turnRate * dt * 0.49 ? (difference > 0 ? 1 : -1) : 0;
      if (mode === 'nav' && (G61Math.abs(difference) > 68 || G61Math.hypot(goal[0] - x, goal[1] - y) < 9)) drive = 0;
    } else if (t > 0.48) turn = 0;
    if (k === 0) { firstTurn = turn; firstThrottle = drive; }
    a += turn * e.turnRate * dt;
    const p = g61Advance(e, x, y, a, drive, dt);
    x = p[0]; y = p[1]; t += dt;
    points.push({ x: x, y: y, a: a, t: t });
  }
  return { points: points, turn: firstTurn, throttle: firstThrottle, mode: mode };
}

function g61Risk(e, points, threats) {
  let risk = 0;
  const fatal = e.tr + e.br + 2.5;
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    minX = G61Math.min(minX, p.x); maxX = G61Math.max(maxX, p.x);
    minY = G61Math.min(minY, p.y); maxY = G61Math.max(maxY, p.y);
  }
  for (let j = 0; j < threats.length; j++) {
    const s = threats[j];
    if (s.safe) continue;
    const ex = s.x + s.vx * (s.end - s.t), ey = s.y + s.vy * (s.end - s.t);
    if (G61Math.max(s.x, ex) < minX - 64 || G61Math.min(s.x, ex) > maxX + 64 ||
        G61Math.max(s.y, ey) < minY - 64 || G61Math.min(s.y, ey) > maxY + 64) continue;
    let nearest = 1e9, at = 2;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (b.t < s.t || a.t > s.end) continue;
      const near = g61Near(s, a.x, a.y, b.x, b.y, a.t, b.t);
      if (near[0] < nearest) { nearest = near[0]; at = near[1]; }
    }
    if (nearest < fatal) risk += s.weight * (24000 + (1.5 - at) * 17000);
    else if (nearest < 64) risk += s.weight * (64 - nearest) * (64 - nearest) * 0.13 / (at + 0.3);
  }
  return risk;
}

function decide(obs, state) {
  const stop = { up: false, down: false, left: false, right: false, fire: false };
  if (!obs || !state) return stop;
  const tanks = Array.isArray(obs.tanks) ? obs.tanks : [];
  const me = tanks.find(function (t) { return t.id === obs.me && t.alive; });
  if (!me || obs.phase !== 'playing') return stop;
  const alive = tanks.filter(function (t) { return t.alive && t.id !== me.id; });
  if (!alive.length) return stop;
  const c = obs.constants || {}, tc = c.TANK || {}, bc = c.BULLET || {};
  const arena = obs.arena || c.ARENA || { width: 1280, height: 800 };
  if (!state.walls || state.round !== obs.round) {
    state.walls = (Array.isArray(obs.walls) ? obs.walls : []).map(function (w) {
      return [G61Math.min(w[0], w[2]), G61Math.min(w[1], w[3]), G61Math.max(w[0], w[2]), G61Math.max(w[1], w[3]), w[0] === w[2]];
    });
    state.round = obs.round;
    state.tick = 0;
    state.aim = null;
    state.waypoint = null;
    state.side = state.side || (G61Math.random() < 0.5 ? -1 : 1);
  }
  state.tick++;
  const e = { walls: state.walls, width: arena.width, height: arena.height,
    half: (c.WALL_THICKNESS || 8) / 2, tr: tc.radius || 14,
    br: bc.radius || 4, bs: bc.speed || 320, speed: tc.speed || 110,
    turnRate: tc.turnSpeed || 150, muzzle: tc.muzzleOffset || 20,
    maxBounces: bc.maxBounces === undefined ? 5 : bc.maxBounces };
  const now = Number.isFinite(obs.time) ? obs.time : state.tick / 60;
  alive.sort(function (a, b) {
    return G61Math.hypot(a.x - me.x, a.y - me.y) - (a.id === state.target ? 60 : 0)
      - G61Math.hypot(b.x - me.x, b.y - me.y) + (b.id === state.target ? 60 : 0);
  });
  const target = alive[0];
  const enemies = alive.slice(0, 6).map(function (t) { return g61Forecast(e, t); });
  if (state.tick % 8 === 1 || state.aimAt === undefined || state.target !== target.id) {
    state.aim = g61Aim(e, me, enemies, state);
    state.aimAt = now;
  }
  const aim = state.aim && now - state.aimAt < 0.28 ? state.aim.angle : null;
  const direct = g61Clear(e, me.x, me.y, target.x, target.y, e.tr + 1.5);
  let goal = [target.x, target.y];
  if (direct) {
    const distance = G61Math.hypot(me.x - target.x, me.y - target.y);
    if (distance < 220 && distance > 1 && (obs.time_left === undefined || obs.time_left > 7)) {
      goal = [target.x + (me.x - target.x) * 145 / distance, target.y + (me.y - target.y) * 145 / distance];
    }
  } else {
    if (!state.waypoint || now >= (state.navAt || 0) || state.target !== target.id ||
        G61Math.hypot(state.waypoint[0] - me.x, state.waypoint[1] - me.y) < 19) {
      let point = typeof nextWaypoint === 'function' ? nextWaypoint(target.x, target.y, 2) : null;
      if (point && !g61Clear(e, me.x, me.y, point[0], point[1], e.tr + 0.5)) {
        point = nextWaypoint(target.x, target.y, 1);
      }
      state.waypoint = point;
      state.navAt = now + 0.22;
    }
    if (state.waypoint) goal = state.waypoint;
  }
  state.target = target.id;
  if (!state.checkAt || now - state.checkAt > 0.65) {
    if (state.checkAt && state.wasMoving && G61Math.hypot(me.x - state.checkX, me.y - state.checkY) < 6) {
      state.escapeUntil = now + 0.7;
      state.side = -state.side;
      state.navAt = 0;
    }
    state.checkX = me.x; state.checkY = me.y; state.checkAt = now;
  }
  const bullets = Array.isArray(obs.bullets) ? obs.bullets : [];
  const threats = [];
  let own = 0;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.owner === me.id) own++;
    if (G61Math.hypot(b.x - me.x, b.y - me.y) > 560) continue;
    const left = Number.isFinite(b.bounces_left) ? b.bounces_left : e.maxBounces;
    const segments = g61Trace(e, b.x, b.y, b.vx, b.vy, left, 1.5,
      b.owner === me.id && left === e.maxBounces, 1);
    for (let j = 0; j < segments.length; j++) threats.push(segments[j]);
  }
  for (let i = 0; i < G61Math.min(3, alive.length); i++) {
    const enemy = alive[i];
    const distance = G61Math.hypot(enemy.x - me.x, enemy.y - me.y);
    if (!enemy.canFire || distance > 450 || distance < 30) continue;
    const facing = G61Math.abs(g61Diff(enemy.angle, g61Angle(me.x - enemy.x, me.y - enemy.y)));
    if (facing > 12 || !g61Clear(e, enemy.x, enemy.y, me.x, me.y, e.br)) continue;
    const a = enemy.angle * G61Math.PI / 180;
    const virtual = g61Trace(e, enemy.x + G61Math.cos(a) * e.muzzle,
      enemy.y + G61Math.sin(a) * e.muzzle, G61Math.cos(a) * e.bs, G61Math.sin(a) * e.bs,
      0, 1.2, false, 0.18);
    for (let j = 0; j < virtual.length; j++) threats.push(virtual[j]);
  }
  const options = [g61Motion(e, me, goal, aim, 'nav', 1, 0),
    g61Motion(e, me, goal, aim, 'nav', -1, 0)];
  if (aim !== null) {
    for (let d = -1; d <= 1; d++) options.push(g61Motion(e, me, goal, aim, 'aim', d, 0));
  }
  if (threats.length || now < (state.escapeUntil || 0)) {
    for (let d = -1; d <= 1; d++) {
      for (let turn = -1; turn <= 1; turn++) options.push(g61Motion(e, me, goal, aim, 'fixed', d, turn));
    }
  } else if (aim === null) {
    options.push(g61Motion(e, me, goal, aim, 'fixed', 0, state.side));
  }
  let best = null, bestScore = -1e20;
  const initialDistance = G61Math.hypot(goal[0] - me.x, goal[1] - me.y);
  for (let i = 0; i < options.length; i++) {
    const plan = options[i], p = plan.points[plan.points.length - 1];
    const progress = initialDistance - G61Math.hypot(goal[0] - p.x, goal[1] - p.y);
    let score = progress * (aim === null ? 1.4 : 0.75) - g61Risk(e, plan.points, threats);
    if (aim !== null) {
      score += 65 * (1 - G61Math.abs(g61Diff(plan.points[8].a, aim)) / 180);
      score += 30 * (1 - G61Math.abs(g61Diff(p.a, aim)) / 180);
    }
    if (plan.mode === 'nav') score += 3;
    if (plan.turn === state.lastTurn && plan.throttle === state.lastThrottle) score += 2;
    if (now < (state.escapeUntil || 0) && plan.mode === 'fixed' && plan.throttle === -1 && plan.turn === state.side) score += 85;
    const moved = G61Math.hypot(p.x - me.x, p.y - me.y);
    if (plan.throttle && moved < 9) score -= 30;
    for (let j = 0; j < G61Math.min(3, enemies.length); j++) {
      const q = g61Predict(enemies[j], p.t);
      if (G61Math.hypot(p.x - q[0], p.y - q[1]) < 35) score -= 40;
    }
    if (score > bestScore) { bestScore = score; best = plan; }
  }
  if (!best) return stop;
  const action = { up: best.throttle > 0, down: best.throttle < 0,
    left: best.turn < 0, right: best.turn > 0, fire: false };
  state.lastTurn = best.turn; state.lastThrottle = best.throttle;
  state.wasMoving = best.throttle !== 0;
  if (me.canFire && own < 3 && now - (state.lastFire === undefined ? -10 : state.lastFire) > 0.49) {
    const p = best.points[1];
    const shot = g61Shot(e, p.x, p.y, p.a, enemies, true);
    if (shot && shot.score > 30) {
      // 将新弹的反弹部分与已选的运动轨迹比较。
      const selfRisk = g61Risk(e, best.points, shot.path);
      if (selfRisk < 160 && bestScore > -16000) {
        action.fire = true;
        state.lastFire = now;
      }
    }
  }
  return action;
}
