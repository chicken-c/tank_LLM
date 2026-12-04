/* 策略概述（deepseek-v4.1-flash）
 *
 * 1) 怎样识别一次可命中的直射：
 *    先按本 tick 的转向/移动/分离结果算出炮口位姿，再沿候选角度做 0~2 次反弹的弹道仿真；
 *    敌车未来按“保持当前速度 / 停车 / 反向”三条时间轨迹采样，子弹轨迹与每条未来轨迹做
 *    时间对齐的最小距离判定（< 18px 算命中）。直射清晰时优先瞄当前中心/拦截点；
 *    近处只要停住不动的那条未来会被命中就扣扳机，远处要求多数未来同时成立。
 *
 * 2) 近距离对峙怎样打破：
 *    ≤200px 有射线、冷却就绪、炮口基本对住敌车中心时立即开火；唯一例外是炮口在墙里，
 *    或这一枪会先反弹打回自己。连续近距有射线却打不出时累计 quiet，超过约 1.2s 就把
 *    “绕到敌车车头/车尾轴线或拉近”作为移动目标，side 选定后保持到有失败证据。
 *
 * 3) 没有射机时怎样换位：
 *    优先用 nextWaypoint 绕墙找射线；直射被挡时偶尔搜索 0~2 次反弹的反弹射机；
 *    位置长时间不动就倒车换向。来弹按实际反弹轨迹预测 1.2s，选代价最小的动作，
 *    并在该动作执行后的炮口位姿上再复核一次开火（不会因为进入躲避分支就整 tick 关火）。
 */

var T_D2R = Math.PI / 180;
var T_R2D = 180 / Math.PI;
var T_TICK = 1 / 60;
var T_HIT = 18;      // 子弹命中半径：坦克 14 + 子弹 4
var T_PRED = 17;     // 预测时略保守
var T_DEBUG = false;

function tWrap(a) {
  a = a % 360;
  return a < 0 ? a + 360 : a;
}
function tDiff(from, to) {
  return ((to - from + 540) % 360) - 180;
}
function tClamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}
function tLen(dx, dy) {
  return Math.sqrt(dx * dx + dy * dy);
}
function tNorm(x, y) {
  var d = Math.sqrt(x * x + y * y);
  if (d < 1e-9) return { x: 0, y: 0, d: 0 };
  return { x: x / d, y: y / d, d: d };
}

function tSetup(obs, state) {
  var c = obs.constants || {};
  var tc = c.TANK || {};
  var bc = c.BULLET || {};
  var s = {
    r: tc.radius || 14,
    speed: tc.speed || 110,
    turn: tc.turnSpeed || 150,
    cooldown: tc.fireCooldown || 0.5,
    nose: tc.muzzleOffset || 20,
    bs: bc.speed || 320,
    br: bc.radius || 4,
    maxBounces: bc.maxBounces || 5,
    wallHalf: (c.WALL_THICKNESS || 8) / 2,
    stepDeg: (tc.turnSpeed || 150) / 60,
    stepPx: (tc.speed || 110) / 60,
    width: (obs.arena && obs.arena.width) || 1280,
    height: (obs.arena && obs.arena.height) || 800,
    walls: [],
    boxes: [],
  };
  var walls = obs.walls || [];
  var pad = s.br + s.wallHalf;
  for (var i = 0; i < walls.length; i++) {
    var w = walls[i];
    var x1 = Math.min(w[0], w[2]);
    var y1 = Math.min(w[1], w[3]);
    var x2 = Math.max(w[0], w[2]);
    var y2 = Math.max(w[1], w[3]);
    s.walls.push([x1, y1, x2, y2]);
    s.boxes.push([x1 - pad, y1 - pad, x2 + pad, y2 + pad, w[0] === w[2] ? 1 : 2]);
  }
  state.s = s;
  state.setup = true;
  state.tick = 0;
  state.targetId = null;
  state.targetAt = 0;
  state.lastDrive = 0;
  state.lastSteer = 0;
  state.prevX = null;
  state.prevY = null;
  state.stuck = 0;
  state.quiet = 0;
  state.unstickUntil = -1;
  state.unstickSide = 1;
  state.nav = null;
  state.navAt = -999;
  state.bank = null;
  state.relocate = null;
  state.firedTick = -999;
  state.weaveUntil = -1;
  state.weaveAngle = 0;
  state.weaveSide = 1;
  state.tx = new Float64Array(48);
  state.ty = new Float64Array(48);
  state.tt = new Float64Array(48);
}

/* ---------- 几何：射线 / 弹道 ---------- */

// 从 (x,y) 沿单位方向 (ux,uy) 打到最近的墙；返回 [距离, 墙轴]。
// 墙轴 1=竖墙(翻 vx)，2=横墙(翻 vy)，0=没打到。墙按“半厚 + 子弹半径”外扩。
function tCast(s, x, y, ux, uy, maxD) {
  var best = maxD;
  var axis = 0;
  var boxes = s.boxes;
  // 先用整条射线的包围盒滤掉远离的墙，稠密地图下能省一大半线段测试。
  var ex = x + ux * maxD;
  var ey = y + uy * maxD;
  var minX = x < ex ? x : ex;
  var maxX = x < ex ? ex : x;
  var minY = y < ey ? y : ey;
  var maxY = y < ey ? ey : y;
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    if (b[0] > maxX || b[2] < minX || b[1] > maxY || b[3] < minY) continue;
    var tmin = -Infinity;
    var tmax = Infinity;
    var ax = 0;
    if (Math.abs(ux) < 1e-12) {
      if (x < b[0] || x > b[2]) continue;
    } else {
      var tx1 = (b[0] - x) / ux;
      var tx2 = (b[2] - x) / ux;
      if (tx1 > tx2) {
        var tt = tx1;
        tx1 = tx2;
        tx2 = tt;
      }
      tmin = tx1;
      tmax = tx2;
      ax = 1;
    }
    if (Math.abs(uy) < 1e-12) {
      if (y < b[1] || y > b[3]) continue;
    } else {
      var ty1 = (b[1] - y) / uy;
      var ty2 = (b[3] - y) / uy;
      if (ty1 > ty2) {
        var tt2 = ty1;
        ty1 = ty2;
        ty2 = tt2;
      }
      if (ty1 > tmin) {
        tmin = ty1;
        ax = 2;
      }
      if (ty2 < tmax) tmax = ty2;
    }
    if (tmin > tmax || tmax < 0 || tmin < 0) continue;
    if (tmin < best) {
      best = tmin;
      axis = b[4] || ax;
    }
  }
  if (axis === 0) return [maxD, 0];
  return [best, axis];
}

// 两点之间是否被墙挡住（单次射线，比采样式 lineBlocked 便宜得多）。
function tClearLine(s, x1, y1, x2, y2) {
  var dx = x2 - x1;
  var dy = y2 - y1;
  var d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1) return true;
  var hit = tCast(s, x1, y1, dx / d, dy / d, d + 4);
  return hit[1] === 0 || hit[0] >= d - 2;
}

// 生成子弹轨迹线段：每段 {x0,y0,t0,dt,vx,vy,bounced}。
// bounced = 进入该段前已经反弹的次数（第一段为 0）。
function tTrace(s, x, y, angDeg, maxBounces, maxTime) {
  var ux = Math.cos(angDeg * T_D2R);
  var uy = Math.sin(angDeg * T_D2R);
  var segs = [];
  var t = 0;
  var b = 0;
  var guard = 0;
  while (t < maxTime - 1e-6 && guard++ < 12) {
    var remain = s.bs * (maxTime - t);
    var hit = tCast(s, x, y, ux, uy, remain);
    var d = hit[0];
    if (d >= remain) {
      segs.push({
        x0: x, y0: y, t0: t, dt: maxTime - t,
        vx: ux * s.bs, vy: uy * s.bs, bounced: b,
      });
      break;
    }
    if (d > 1e-6) {
      segs.push({
        x0: x, y0: y, t0: t, dt: d / s.bs,
        vx: ux * s.bs, vy: uy * s.bs, bounced: b,
      });
    }
    t += d / s.bs;
    x += ux * d;
    y += uy * d;
    if (b >= maxBounces) break;
    b += 1;
    if (hit[1] === 1) ux = -ux;
    else uy = -uy;
    x += ux * 0.05;
    y += uy * 0.05;
  }
  return segs;
}

// 一段弹道与一条匀速未来轨迹的时间对齐最近距离。
function tSegHit(seg, fx, fy, fvx, fvy, hitR) {
  var ax = seg.x0 - seg.vx * seg.t0 - fx;
  var ay = seg.y0 - seg.vy * seg.t0 - fy;
  var vx = seg.vx - fvx;
  var vy = seg.vy - fvy;
  var vv = vx * vx + vy * vy;
  var t = seg.t0 + seg.dt * 0.5;
  if (vv > 1e-9) {
    var tt = -(ax * vx + ay * vy) / vv;
    if (tt < seg.t0) t = seg.t0;
    else if (tt > seg.t0 + seg.dt) t = seg.t0 + seg.dt;
    else t = tt;
  }
  var dx = ax + vx * t;
  var dy = ay + vy * t;
  return { d2: dx * dx + dy * dy, t: t };
}

// 敌车未来：保持当前速度 / 停车 / 反向。权重偏向最可能的一条。
function tFutures(s, e) {
  var sp = e.speed > 30 ? s.speed : e.speed < -30 ? -s.speed : 0;
  var ux = Math.cos(e.angle * T_D2R);
  var uy = Math.sin(e.angle * T_D2R);
  var list = [
    { kind: 'cont', x: e.x, y: e.y, vx: ux * sp, vy: uy * sp, w: sp !== 0 ? 2 : 1 },
    { kind: 'stop', x: e.x, y: e.y, vx: 0, vy: 0, w: sp !== 0 ? 1 : 2 },
  ];
  if (sp !== 0) {
    list.push({ kind: 'opp', x: e.x, y: e.y, vx: -ux * sp, vy: -uy * sp, w: 1 });
  } else {
    list.push({ kind: 'fwd', x: e.x, y: e.y, vx: ux * s.speed, vy: uy * s.speed, w: 1 });
    list.push({ kind: 'rev', x: e.x, y: e.y, vx: -ux * s.speed, vy: -uy * s.speed, w: 1 });
  }
  return list;
}

// 一条弹道对若干未来轨迹的命中情况。
function tShotInfo(segs, futures) {
  var score = 0;
  var firstT = Infinity;
  var currentT = Infinity;
  var hitCount = 0;
  for (var i = 0; i < futures.length; i++) {
    var f = futures[i];
    var bestT = Infinity;
    for (var j = 0; j < segs.length; j++) {
      var h = tSegHit(segs[j], f.x, f.y, f.vx, f.vy, T_PRED);
      if (h.d2 < T_PRED * T_PRED && h.t < bestT) bestT = h.t;
    }
    if (bestT < Infinity) {
      score += f.w;
      hitCount += 1;
      if (bestT < firstT) firstT = bestT;
      if (f.kind === 'stop' && bestT < currentT) currentT = bestT;
    }
  }
  return { score: score, hits: hitCount, firstT: firstT, currentT: currentT };
}

function tDirectSeg(s, mx, my, ang, maxTime) {
  var ux = Math.cos(ang * T_D2R);
  var uy = Math.sin(ang * T_D2R);
  var hit = tCast(s, mx, my, ux, uy, s.bs * maxTime);
  var len = Math.min(hit[0], s.bs * maxTime);
  return [{
    x0: mx, y0: my, t0: 0, dt: len / s.bs,
    vx: ux * s.bs, vy: uy * s.bs, bounced: 0,
  }];
}

// 直射（0 反弹）的命中判定，不分配线段对象。
function tDirectInfo(s, mx, my, ang, futures) {
  var ux = Math.cos(ang * T_D2R);
  var uy = Math.sin(ang * T_D2R);
  var hit = tCast(s, mx, my, ux, uy, s.bs * 2.6);
  var len = Math.min(hit[0], s.bs * 2.6);
  var dt = len / s.bs;
  var vx = ux * s.bs;
  var vy = uy * s.bs;
  var score = 0;
  var hits = 0;
  var firstT = Infinity;
  var currentT = Infinity;
  for (var i = 0; i < futures.length; i++) {
    var f = futures[i];
    var ax = mx - f.x;
    var ay = my - f.y;
    var rvx = vx - f.vx;
    var rvy = vy - f.vy;
    var vv = rvx * rvx + rvy * rvy;
    var t = dt * 0.5;
    if (vv > 1e-9) {
      var tt = -(ax * rvx + ay * rvy) / vv;
      if (tt < 0) t = 0;
      else if (tt > dt) t = dt;
      else t = tt;
    }
    var ex = ax + rvx * t;
    var ey = ay + rvy * t;
    if (ex * ex + ey * ey < T_PRED * T_PRED) {
      score += f.w;
      hits += 1;
      if (t < firstT) firstT = t;
      if (f.kind === 'stop' && t < currentT) currentT = t;
    }
  }
  return { score: score, hits: hits, firstT: firstT, currentT: currentT, len: len };
}

function tMuzzle(s, pose) {
  return {
    x: pose.x + Math.cos(pose.angle * T_D2R) * s.nose,
    y: pose.y + Math.sin(pose.angle * T_D2R) * s.nose,
  };
}

// 预测本 tick 结束后的位姿：转向 → 移动 → 软分离（用敌车当前油门预测其落点）。
// exact=false 时省略墙体与分离检测，只用于动作打分；最终开火会用 exact=true 复核。
function tPredictPose(s, me, drive, steer, others, exact) {
  var angle = tWrap(me.angle + steer * s.stepDeg);
  var ux = Math.cos(angle * T_D2R);
  var uy = Math.sin(angle * T_D2R);
  var step = drive * s.stepPx;
  var x = me.x;
  var y = me.y;
  if (exact) {
    var nx = x + ux * step;
    if (!circleHitsWalls(nx, y, s.r)) x = nx;
    var ny = y + uy * step;
    if (!circleHitsWalls(x, ny, s.r)) y = ny;
    for (var i = 0; i < others.length; i++) {
      var o = others[i];
      var dx = x - o.x;
      var dy = y - o.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < s.r * 2) {
        if (d < 1e-6) {
          dx = 1;
          dy = 0;
          d = 1;
        }
        var push = (s.r * 2 - d) / 2;
        var ax = x + (dx / d) * push;
        var ay = y + (dy / d) * push;
        if (!circleHitsWalls(ax, ay, s.r)) {
          x = ax;
          y = ay;
        }
      }
    }
  } else {
    x += ux * step;
    y += uy * step;
  }
  return { x: x, y: y, angle: angle, moved: tLen(x - me.x, y - me.y) };
}

function tPredictOther(s, o) {
  var turnSign = o.turn === 'left' ? -1 : o.turn === 'right' ? 1 : 0;
  var angle = tWrap(o.angle + turnSign * s.stepDeg);
  var sp = o.throttle === 'forward' ? s.speed : o.throttle === 'backward' ? -s.speed : 0;
  var step = sp * T_TICK;
  var ux = Math.cos(angle * T_D2R);
  var uy = Math.sin(angle * T_D2R);
  var x = o.x;
  var y = o.y;
  var nx = x + ux * step;
  if (!circleHitsWalls(nx, y, s.r)) x = nx;
  var ny = y + uy * step;
  if (!circleHitsWalls(x, ny, s.r)) y = ny;
  return { x: x, y: y };
}

/* ---------- 命中与自伤判定 ---------- */

function tSelfHitTime(segs, pose, drive, s) {
  // 把“本车继续沿当前油门匀速移动”当成一条未来轨迹，和反弹后的子弹做时间对齐。
  var rr = s.r + s.br + 4;
  var ux = Math.cos(pose.angle * T_D2R);
  var uy = Math.sin(pose.angle * T_D2R);
  var pvx = ux * drive * s.speed;
  var pvy = uy * drive * s.speed;
  var best = Infinity;
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i];
    if (seg.bounced < 1) continue;
    var h = tSegHit(seg, pose.x, pose.y, pvx, pvy, rr);
    if (h.d2 < rr * rr && h.t < best) best = h.t;
  }
  return best;
}

// 开火评估。full=false 时只做命中判断（动作打分用）；full=true 时补自伤检查（真要开火时用）。
function tShotAllowed(info, d) {
  if (!(info.hits > 0)) return false;
  if (info.firstT > 2.6) return false;
  // 近处必须命中“敌车停住”的那条未来：否则看似有两条移动未来，实际是赌博。
  if (d <= 240) return info.currentT < Infinity;
  if (d <= 300) return info.hits >= 2;
  // 远距离只打“敌车沿车头方向前进/停车/倒车都躲不开”的确定线。
  return info.hits >= 3;
}

function tEvalFire(s, me, enemy, pose, futures, full, allowBank) {
  if (!me.canFire) return { ok: false };
  var m = tMuzzle(s, pose);
  if (circleHitsWalls(m.x, m.y, s.br)) return { ok: false };
  var d = tLen(enemy.x - me.x, enemy.y - me.y);
  var info = tDirectInfo(s, m.x, m.y, pose.angle, futures);
  var ok = tShotAllowed(info, d);
  if (!ok && allowBank) {
    var segs = tTrace(s, m.x, m.y, pose.angle, 2, 2.6);
    var binfo = tShotInfo(segs, futures);
    if (tShotAllowed(binfo, d)) {
      info = binfo;
      ok = true;
    }
  }
  if (!ok) return { ok: false };
  if (full) {
    var fullSegs = tTrace(s, m.x, m.y, pose.angle, s.maxBounces, 2.6);
    var selfT = tSelfHitTime(fullSegs, pose, 0, s);
    if (selfT < info.firstT - 0.01) return { ok: false };
    // 沿当前油门方向再核一次：反弹弹可能正打向本 tick 的落点。
    var selfT2 = tSelfHitTime(fullSegs, pose, 1, s);
    var selfT3 = tSelfHitTime(fullSegs, pose, -1, s);
    if (Math.min(selfT2, selfT3) < info.firstT - 0.01) return { ok: false };
  }
  return { ok: true, info: info, mx: m.x, my: m.y };
}

/* ---------- 瞄准 ---------- */

// 子弹与匀速目标的拦截时间。
function tIntercept(mx, my, ex, ey, vx, vy, bs) {
  var dx = ex - mx;
  var dy = ey - my;
  var a = vx * vx + vy * vy - bs * bs;
  var b = 2 * (dx * vx + dy * vy);
  var c = dx * dx + dy * dy;
  if (Math.abs(a) < 1e-6) {
    if (Math.abs(b) < 1e-6) return 0;
    var t0 = -c / b;
    return t0 > 0 ? t0 : 0;
  }
  var disc = b * b - 4 * a * c;
  if (disc < 0) return 0;
  var sq = Math.sqrt(disc);
  var t1 = (-b - sq) / (2 * a);
  var t2 = (-b + sq) / (2 * a);
  var best = Infinity;
  if (t1 > 0.02 && t1 < best) best = t1;
  if (t2 > 0.02 && t2 < best) best = t2;
  return best === Infinity ? 0 : best;
}

// 直射候选：当前中心、拦截点、拦截点一半。选命中未来最多、转向最小的角度。
function tDirectAim(s, me, enemy, futures) {
  var m = tMuzzle(s, { x: me.x, y: me.y, angle: me.angle });
  var sp = enemy.speed > 30 ? s.speed : enemy.speed < -30 ? -s.speed : 0;
  var vx = Math.cos(enemy.angle * T_D2R) * sp;
  var vy = Math.sin(enemy.angle * T_D2R) * sp;
  var d = tLen(enemy.x - me.x, enemy.y - me.y);
  var cands = [{ x: enemy.x, y: enemy.y }];
  // 近距离只瞄当前中心：跟踪提前量会让炮口来回摆，反而错过射机。
  if (d > 240) {
    var t = tIntercept(m.x, m.y, enemy.x, enemy.y, vx, vy, s.bs);
    cands.push({ x: enemy.x + vx * t, y: enemy.y + vy * t });
    cands.push({ x: enemy.x + vx * t * 0.5, y: enemy.y + vy * t * 0.5 });
  }
  var best = null;
  var bestVal = -Infinity;
  for (var i = 0; i < cands.length; i++) {
    var ang = tWrap(Math.atan2(cands[i].y - m.y, cands[i].x - m.x) * T_R2D);
    var info = tDirectInfo(s, m.x, m.y, ang, futures);
    var val = info.hits * 10 + (info.currentT < Infinity ? 3 : 0) - Math.abs(tDiff(me.angle, ang)) * 0.03;
    if (info.hits > 0 && val > bestVal) {
      bestVal = val;
      best = ang;
    }
  }
  return best;
}

// 被墙挡住时，搜索 0~2 次反弹的射机；结果短期缓存。
function tFindBank(s, me, enemy, futures, state) {
  var old = state.bank;
  if (
    old &&
    state.tick - old.tick < 30 &&
    old.enemyId === enemy.id &&
    tLen(old.ex - enemy.x, old.ey - enemy.y) < 100
  ) {
    return old;
  }
  // 没找到解时也要记住搜索时间，避免每 tick 重扫一遍。
  if (state.tick - (state.bankAt || -999) < 24) return old || null;
  state.bankAt = state.tick;
  var d = tLen(enemy.x - me.x, enemy.y - me.y);
  if (d > 460) {
    state.bank = null;
    return null;
  }
  var m = tMuzzle(s, { x: me.x, y: me.y, angle: me.angle });
  var base = Math.atan2(enemy.y - m.y, enemy.x - m.x) * T_R2D;
  var best = null;
  var bestVal = 0;
  for (var off = -90; off <= 90; off += 15) {
    var ang = tWrap(base + off);
    var segs = tTrace(s, m.x, m.y, ang, 1, 1.2);
    var info = tShotInfo(segs, futures);
    if (info.score <= 0) continue;
    var selfT = tSelfHitTime(segs, { x: me.x, y: me.y, angle: me.angle }, 0, s);
    if (selfT < info.firstT) continue;
    var val = info.score * 10 - Math.abs(tDiff(me.angle, ang)) * 0.06 - info.firstT * 0.6;
    if (val > bestVal) {
      bestVal = val;
      best = {
        angle: ang, score: info.score, tick: state.tick,
        enemyId: enemy.id, ex: enemy.x, ey: enemy.y,
      };
    }
  }
  state.bank = best;
  return best;
}

/* ---------- 躲避 ---------- */

// 一条弹道在 horizon 内是否会靠近某个点（用于筛掉不构成即时威胁的子弹）。
function tPathNearTime(segs, x, y, canHit0, rr) {
  var best = Infinity;
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i];
    if (seg.bounced === 0 && !canHit0) continue;
    var h = tSegHit(seg, x, y, 0, 0, rr);
    if (h.d2 < rr * rr && h.t < best) best = h.t;
  }
  return best;
}

function tBuildThreats(obs, s, me, enemy) {
  var list = [];
  var bullets = obs.bullets || [];
  // 1.4s 内的来弹都要提前侧移；远处的只保留真正瞄准我们的。
  var reach = s.bs * 1.4 + s.r + s.br + 8;
  var cands = [];
  for (var i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    var dx = b.x - me.x;
    var dy = b.y - me.y;
    var dd = Math.sqrt(dx * dx + dy * dy);
    if (dd > reach) continue;
    // 先用直线最近点预筛：大多数从身边飞过的子弹不需要完整反弹仿真。
    var vv = b.vx * b.vx + b.vy * b.vy;
    var tt = vv > 1e-6 ? -(dx * b.vx + dy * b.vy) / vv : 0;
    tt = tClamp(tt, 0, 1.4);
    var ex = dx + b.vx * tt;
    var ey = dy + b.vy * tt;
    var close = Math.sqrt(ex * ex + ey * ey);
    var ownRisk = b.owner === me.id && dd < 260;
    if (close > 55 && !ownRisk && dd > 160) continue;
    cands.push({ b: b, t: tt, d: close, dd: dd });
  }
  cands.sort(function (a, b) {
    if (a.t !== b.t) return a.t - b.t;
    return a.d - b.d;
  });
  var kept = 0;
  for (var k = 0; k < cands.length && kept < 4; k++) {
    var cb = cands[k].b;
    var allowed = cb.bounces_left === undefined ? s.maxBounces : cb.bounces_left;
    var ang = Math.atan2(cb.vy, cb.vx) * T_R2D;
    var segs = tTrace(s, cb.x, cb.y, ang, Math.min(2, allowed), 1.4);
    var canHit0 = cb.owner !== me.id || allowed < s.maxBounces;
    var nearT = tPathNearTime(segs, me.x, me.y, canHit0, s.r + s.br + 30);
    if (nearT > 1.3) continue;
    kept += 1;
    list.push({ segs: segs, weight: 1, canHit0: canHit0, owner: cb.owner, nearT: nearT });
  }
  // 敌方炮口已对准时，把它“可能马上发射”的直射也当作较轻的威胁。
  if (enemy && enemy.alive && enemy.canFire) {
    var ed = tLen(enemy.x - me.x, enemy.y - me.y);
    var m = tMuzzle(s, { x: enemy.x, y: enemy.y, angle: enemy.angle });
    if (ed < reach + s.nose && !circleHitsWalls(m.x, m.y, s.br)) {
      var segs2 = tTrace(s, m.x, m.y, enemy.angle, 0, 1.4);
      var near = 999;
      for (var j = 0; j < segs2.length; j++) {
        var h = tSegHit(segs2[j], me.x, me.y, 0, 0, 40);
        if (h.d2 < near * near) near = Math.sqrt(h.d2);
      }
      if (near < 40) {
        var nt2 = tPathNearTime(segs2, me.x, me.y, true, s.r + s.br + 30);
        list.push({ segs: segs2, weight: 0.5, canHit0: true, owner: enemy.id, nearT: nt2 });
      }
    }
  }
  return list;
}

function tBulletPosAt(segs, t) {
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i];
    if (t >= seg.t0 && t <= seg.t0 + seg.dt) {
      var dt = t - seg.t0;
      return { x: seg.x0 + seg.vx * dt, y: seg.y0 + seg.vy * dt, bounced: seg.bounced };
    }
  }
  return null;
}

function tActionTrajInto(s, me, drive, steer, horizon, xs, ys, ts) {
  var n = 1;
  var x = me.x;
  var y = me.y;
  var ang = me.angle;
  xs[0] = x;
  ys[0] = y;
  ts[0] = 0;
  var steps = Math.ceil(horizon / T_TICK);
  var stride = horizon > 0.8 ? 3 : 2;
  for (var i = 1; i <= steps; i++) {
    ang = tWrap(ang + steer * s.stepDeg);
    var step = drive * s.stepPx;
    x += Math.cos(ang * T_D2R) * step;
    y += Math.sin(ang * T_D2R) * step;
    if (i % stride === 0 || i === steps) {
      xs[n] = x;
      ys[n] = y;
      ts[n] = i * T_TICK;
      n += 1;
      if (n >= xs.length) break;
    }
  }
  return n;
}

function tThreatCostFlat(threats, xs, ys, ts, n, s) {
  var cost = 0;
  var kill = s.r + s.br;
  for (var i = 0; i < threats.length; i++) {
    var th = threats[i];
    var segs = th.segs;
    var si = 0;
    var minD2 = Infinity;
    var minT = 0;
    for (var j = 0; j < n; j++) {
      var t = ts[j];
      while (si < segs.length - 1 && t > segs[si].t0 + segs[si].dt) si += 1;
      var seg = segs[si];
      if (!seg || t < seg.t0 - 1e-6 || t > seg.t0 + seg.dt + 1e-6) continue;
      if (seg.bounced === 0 && !th.canHit0) continue;
      var dt = t - seg.t0;
      var dx = seg.x0 + seg.vx * dt - xs[j];
      var dy = seg.y0 + seg.vy * dt - ys[j];
      var d2 = dx * dx + dy * dy;
      if (d2 < minD2) {
        minD2 = d2;
        minT = t;
      }
    }
    if (minD2 >= 42 * 42) continue;
    var d = Math.sqrt(minD2);
    if (d < kill) {
      cost += (420 + (1.4 - minT) * 180) * th.weight;
    } else {
      cost += Math.max(0, 42 - d) * 2.2 * th.weight;
    }
  }
  return cost;
}

/* ---------- 目标 / 导航 / 状态 ---------- */

function tPickTarget(obs, me, state, s) {
  var enemies = [];
  var list = obs.tanks || [];
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (!t.alive || t.me || t.id === me.id) continue;
    enemies.push(t);
  }
  if (enemies.length === 0) return null;
  var cur = null;
  for (var k = 0; k < enemies.length; k++) {
    if (enemies[k].id === state.targetId) {
      cur = enemies[k];
      break;
    }
  }
  if (!cur) {
    var best = enemies[0];
    var bd = Infinity;
    for (var j = 0; j < enemies.length; j++) {
      var d = tLen(enemies[j].x - me.x, enemies[j].y - me.y);
      if (d < bd) {
        bd = d;
        best = enemies[j];
      }
    }
    state.targetId = best.id;
    state.targetAt = state.tick;
    state.quiet = 0;
    state.bank = null;
    state.nav = null;
    return best;
  }
  // 混战换目标要保守：只有明显更近、且有射线，且当前目标已跟了一会儿才换。
  var curD = tLen(cur.x - me.x, cur.y - me.y);
  if (state.tick - state.targetAt > 90) {
    for (var q = 0; q < enemies.length; q++) {
      var e = enemies[q];
      if (e.id === cur.id) continue;
      var ed = tLen(e.x - me.x, e.y - me.y);
      if (ed < curD - 140 && tClearLine(s, me.x, me.y, e.x, e.y)) {
        state.targetId = e.id;
        state.targetAt = state.tick;
        state.quiet = 0;
        state.bank = null;
        state.nav = null;
        return e;
      }
    }
  }
  return cur;
}

// 绕墙路径点：缓存约 0.2s，避免每 tick 做 BFS。
function tNavGoal(s, me, enemy, state) {
  var reached = state.nav && tLen(state.nav.x - me.x, state.nav.y - me.y) < 18;
  var need =
    !state.nav ||
    state.nav.eid !== enemy.id ||
    tLen(state.nav.ex - enemy.x, state.nav.ey - enemy.y) > 90 ||
    (reached && state.tick - state.navAt > 3) ||
    (!reached && state.tick - state.navAt > 12);
  if (need) {
    // 宿主 nextWaypoint 会做一次 BFS；尽量少调，减少 GC 尖峰。
    var wp = nextWaypoint(enemy.x, enemy.y, 2);
    if (!wp && state.tick - (state.navTryAt || -999) > 9) {
      state.navTryAt = state.tick;
      wp = nextWaypoint(enemy.x, enemy.y, 1);
    }
    if (wp) {
      state.nav = { x: wp[0], y: wp[1], ex: enemy.x, ey: enemy.y, eid: enemy.id };
    } else {
      state.nav = null;
    }
    state.navAt = state.tick;
  }
  return state.nav;
}

function tFlankPoint(s, me, enemy, state) {
  // 被挡时的兜底：在敌车车头/车尾轴线上选一个近点；选过一侧就坚持一会儿。
  var side = state.flankSide || 0;
  if (state.tick - (state.flankAt || -999) > 90) {
    side = 0;
  }
  var options = [];
  var ux = Math.cos(enemy.angle * T_D2R);
  var uy = Math.sin(enemy.angle * T_D2R);
  var dists = [70, -70];
  for (var i = 0; i < dists.length; i++) {
    var x = enemy.x + ux * dists[i];
    var y = enemy.y + uy * dists[i];
    if (!circleHitsWalls(x, y, s.r + 2)) {
      options.push({ x: x, y: y, side: dists[i] > 0 ? 1 : -1 });
    }
  }
  var px = -uy;
  var py = ux;
  for (var k = 0; k < 2; k++) {
    var sign = k === 0 ? 1 : -1;
    var x2 = enemy.x + px * 90 * sign;
    var y2 = enemy.y + py * 90 * sign;
    if (!circleHitsWalls(x2, y2, s.r + 2)) options.push({ x: x2, y: y2, side: sign });
  }
  if (options.length === 0) return null;
  var pick = options[0];
  var best = Infinity;
  for (var j = 0; j < options.length; j++) {
    var o = options[j];
    var d = tLen(o.x - me.x, o.y - me.y);
    if (side !== 0 && o.side === side) d -= 60;
    if (d < best) {
      best = d;
      pick = o;
    }
  }
  if (side === 0) {
    state.flankSide = pick.side;
    state.flankAt = state.tick;
  }
  return { x: pick.x, y: pick.y };
}

/* ---------- 主决策 ---------- */

function decide(obs, state) {
  if (!obs || obs.phase !== 'playing') {
    return { up: false, down: false, left: false, right: false, fire: false };
  }
  var tanks = obs.tanks || [];
  var me = null;
  for (var i = 0; i < tanks.length; i++) {
    if (tanks[i].me || tanks[i].id === obs.me) {
      me = tanks[i];
      break;
    }
  }
  if (!me || !me.alive) {
    return { up: false, down: false, left: false, right: false, fire: false };
  }
  if (!state.setup) tSetup(obs, state);
  var s = state.s;
  state.tick += 1;

  var enemy = tPickTarget(obs, me, state, s);
  if (!enemy) {
    return { up: false, down: false, left: false, right: false, fire: false };
  }

  // 卡住检测：上一 tick 几乎没有位移。
  if (state.prevX !== null) {
    var moved = tLen(me.x - state.prevX, me.y - state.prevY);
    if (moved < 0.25) state.stuck += 1;
    else state.stuck = 0;
  }
  state.prevX = me.x;
  state.prevY = me.y;
  if (state.stuck > 24 && state.tick >= state.unstickUntil) {
    state.unstickUntil = state.tick + 42;
    state.unstickSide = state.stuck % 2 ? 1 : -1;
    state.stuck = 0;
    if (T_DEBUG) log('unstick', state.unstickSide);
  }

  var d = tLen(enemy.x - me.x, enemy.y - me.y);
  var futures = tFutures(s, enemy);
  var los = tClearLine(s, me.x, me.y, enemy.x, enemy.y);
  // 保持“必中距离”附近：70px 内瞄准当前中心就能命中，开着火贴近比在 150px 对峙更有效。
  var closeGoal = ((s.r + s.br) * s.bs) / s.speed + s.nose;

  // 目标：直射优先；直射没有可行角度时试反弹；再不行就绕墙。
  var aim = tDirectAim(s, me, enemy, futures);
  var aimIsFire = aim !== null;
  var aimIsBank = false;
  if (aim === null) {
    var bank = tFindBank(s, me, enemy, futures, state);
    if (bank) {
      aim = bank.angle;
      aimIsBank = true;
      aimIsFire = true;
    }
  }
  var bearingNow = tWrap(Math.atan2(enemy.y - me.y, enemy.x - me.x) * T_R2D);
  var prefAim = aimIsBank ? aim : bearingNow;
  var prefTol = aimIsBank ? 14 : 32;

  // 移动目标：交战距离 / 绕墙 / 破对峙。
  var goal = null;
  var navMode = false;
  if (state.relocate && state.tick >= state.relocate.until) state.relocate = null;
  if (state.relocate) {
    goal = { x: state.relocate.x, y: state.relocate.y };
    if (tLen(me.x - goal.x, me.y - goal.y) < 24) {
      state.relocate = null;
      goal = null;
    }
  }
  if (!goal) {
    if (los) {
      if (d > closeGoal * 0.9) goal = { x: enemy.x, y: enemy.y };
      else if (d < closeGoal * 0.45) {
        var back = tNorm(me.x - enemy.x, me.y - enemy.y);
        goal = { x: me.x + back.x * 120, y: me.y + back.y * 120 };
      }
    } else {
      navMode = true;
      var nav = tNavGoal(s, me, enemy, state);
      if (nav) {
        goal = { x: nav.x, y: nav.y };
      } else {
        goal = tFlankPoint(s, me, enemy, state);
      }
      if (aim === null && goal) {
        aim = tWrap(Math.atan2(goal.y - me.y, goal.x - me.x) * T_R2D);
      }
    }
  }
  if (aim === null) {
    aim = tWrap(Math.atan2(enemy.y - me.y, enemy.x - me.x) * T_R2D);
  }

  // 开火后的装填前半段斜切：不要沿刚射出的弹道继续前进给对手送固定靶。
  if (state.tick < state.weaveUntil && los && !state.relocate) {
    if (d > closeGoal * 0.8 && d < 430) {
      var wang = state.weaveAngle;
      aim = wang;
      aimIsFire = false;
      aimIsBank = false;
      goal = {
        x: me.x + Math.cos(wang * T_D2R) * 90,
        y: me.y + Math.sin(wang * T_D2R) * 90,
      };
    }
  }

  // 近距有射线却长时间打不出：换态势。
  if (los && d <= 200) {
    state.quiet += 1;
  } else {
    state.quiet = 0;
  }
  if (state.quiet > 78 && !state.relocate) {
    var rp = tFlankPoint(s, me, enemy, state);
    if (rp) {
      state.relocate = { x: rp.x, y: rp.y, until: state.tick + 55 };
      goal = { x: rp.x, y: rp.y };
    }
    state.quiet = 0;
  }

  // 预测敌人本 tick 的移动（只用于软分离和威胁）。
  var others = [];
  for (var oi = 0; oi < tanks.length; oi++) {
    var ot = tanks[oi];
    if (!ot.alive || ot.me || ot.id === me.id) continue;
    var pp = tPredictOther(s, ot);
    others.push({ x: pp.x, y: pp.y });
  }
  var threats = tBuildThreats(obs, s, me, enemy);
  var needDodge = threats.length > 0;
  var dodgeHorizon = 0.55;
  if (needDodge) {
    var maxNear = 0;
    for (var ti = 0; ti < threats.length; ti++) {
      if (threats[ti].nearT > maxNear) maxNear = threats[ti].nearT;
    }
    dodgeHorizon = Math.min(1.4, Math.max(0.55, maxNear + 0.2));
  }

  var ux = Math.cos(me.angle * T_D2R);
  var uy = Math.sin(me.angle * T_D2R);

  // 卡住时强制倒车转向，但仍用动作后的位姿复核开火。
  if (state.tick < state.unstickUntil) {
    var upose = tPredictPose(s, me, -1, state.unstickSide, others, true);
    var ufire = tEvalFire(s, me, enemy, upose, futures, true, false);
    return {
      up: false,
      down: true,
      left: state.unstickSide < 0,
      right: state.unstickSide > 0,
      fire: ufire.ok,
    };
  }

  var bestScore = -Infinity;
  var bestDrive = 0;
  var bestSteer = 0;
  var bestFire = false;
  var errNow = Math.abs(tDiff(me.angle, aim));

  // 同一个转向角下三种油门的炮口位姿只差约 1.8px，开火评估按转向角各做一次即可。
  var fireBySteer = [{ ok: false }, { ok: false }, { ok: false }];
  for (var st = -1; st <= 1; st++) {
    var fpose = tPredictPose(s, me, 0, st, others, false);
    if (aimIsFire && Math.abs(tDiff(fpose.angle, prefAim)) <= prefTol) {
      fireBySteer[st + 1] = tEvalFire(s, me, enemy, fpose, futures, false, aimIsBank);
    }
  }

  for (var drive = -1; drive <= 1; drive++) {
    for (var steer = -1; steer <= 1; steer++) {
      var pose = tPredictPose(s, me, drive, steer, others, false);
      var score = 0;
      var aimErrPost = Math.abs(tDiff(pose.angle, aim));

      var fire = fireBySteer[steer + 1];
      if (fire.ok) {
        score += 62 + fire.info.score * 8;
        if (fire.info.currentT < Infinity) score += 8;
        if (fire.info.firstT < 1.2) score += 5;
      }

      score += (errNow - aimErrPost) * 3.2;
      score -= aimErrPost * 0.035;

      if (goal) {
        var gx = goal.x - me.x;
        var gy = goal.y - me.y;
        var gd = tLen(gx, gy);
        if (gd > 2) {
          var mx = pose.x - me.x;
          var my = pose.y - me.y;
          score += ((mx * gx + my * gy) / gd) * 5.2;
        }
      } else if (drive === 0) {
        score += 1.5; // 有射机且距离合适时，停车更稳
      }

      // 贴着墙/边缘时少往前顶。
      if (drive !== 0) {
        var rx = pose.x + Math.cos(pose.angle * T_D2R) * 16;
        var ry = pose.y + Math.sin(pose.angle * T_D2R) * 16;
        if (circleHitsWalls(rx, ry, s.r)) score -= 2.5;
      }

      if (needDodge) {
        var tn = tActionTrajInto(s, me, drive, steer, dodgeHorizon, state.tx, state.ty, state.tt);
        score -= tThreatCostFlat(threats, state.tx, state.ty, state.tt, tn, s);
      }

      score -= drive !== state.lastDrive ? 1.0 : 0;
      score -= steer !== state.lastSteer ? 0.55 : 0;

      if (score > bestScore) {
        bestScore = score;
        bestDrive = drive;
        bestSteer = steer;
        bestFire = fire.ok;
      }
    }
  }

  // 用选中的动作重新做一次完整开火评估（含自伤检查）。
  var finalPose = tPredictPose(s, me, bestDrive, bestSteer, others, true);
  var finalFire = { ok: false };
  if (aimIsFire && Math.abs(tDiff(finalPose.angle, prefAim)) <= prefTol) {
    finalFire = tEvalFire(s, me, enemy, finalPose, futures, true, aimIsBank);
  }
  var fire = finalFire.ok;
  if (fire) {
    state.firedTick = state.tick;
    state.quiet = 0;
    // 对手还能还击时，装填前半段向侧面斜切，避开它的反击弹道。
    if (los && enemy.canFire && d >= closeGoal * 0.8 && d <= 430) {
      var theta = Math.atan2(enemy.y - me.y, enemy.x - me.x) * T_R2D;
      var side = -(state.weaveSide || 1);
      var off = 42;
      var wa = tWrap(theta + side * off);
      var px = me.x + Math.cos(wa * T_D2R) * 55;
      var py = me.y + Math.sin(wa * T_D2R) * 55;
      if (circleHitsWalls(px, py, s.r)) {
        side = -side;
        wa = tWrap(theta + side * off);
      }
      state.weaveSide = side;
      state.weaveAngle = wa;
      state.weaveUntil = state.tick + 12;
    }
  } else if (bestFire) {
    // 打分时认为能打，但完整检查被自伤否决：宁可不打，也不自杀。
    fire = false;
  }

  state.lastDrive = bestDrive;
  state.lastSteer = bestSteer;

  if (T_DEBUG && state.tick % 120 === 0) {
    log('t', state.tick, 'd', Math.round(d), 'aim', Math.round(aim), 'fire', fire ? 1 : 0);
  }

  return {
    up: bestDrive > 0,
    down: bestDrive < 0,
    left: bestSteer < 0,
    right: bestSteer > 0,
    fire: fire,
  };
}
