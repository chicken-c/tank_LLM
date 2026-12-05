/*
 * GLM 坦克策略（单文件、纯 JavaScript、无依赖）
 *
 * 【怎样识别一次可命中的直射】
 *  每个 tick 先按引擎顺序（转向 → 移动 → 分离）推算本 tick 动作执行后的炮口位姿，再从炮口出发，
 *  按引擎的 3px 子步 + 墙面反弹精确模拟这一发子弹（最长 2.5s），对照敌车的 5 条假设轨迹：
 *  静止 / 保持当前油门与转向 / 反向 / （静止时）起步前进、倒车。以下任一成立即扣扳机：
 *  所有可行假设都被命中；距离 ≤70px 且打当前中心必中；敌车被墙顶住无法位移；
 *  敌车炮口偏离我 >60° 来不及还击；敌车已稳定行驶 ≥0.2s 且提前量点被命中；200px 内打静止中心。
 *  不数子弹、不等固定间隔，冷却交给引擎；只有炮口在墙里、或反弹弹会先打回自己时才放弃这一枪。
 *  躲避动作选定后，仍用该动作执行后的位姿复核一次开火，不会因为在躲就整 tick 关火。
 *
 * 【近距离对峙怎样打破】
 *  炮口已基本对准、200px 内有射线、冷却就绪却连续 1.2s 没开火（读秒阶段剩 20s 时为 0.6s；单纯没对准不算），进入 2.5s「绕轴」模式：
 *  目标点选在敌车车尾轴线约 60px 处（车尾不可达则车头），持续 0.4s 才更新一次、不逐 tick 换边，
 *  期间照样逐 tick 复核开火。交战时倾向贴近到 70~110px 的必中区：敌车冷却中或炮口没对准我时压近，
 *  敌车就绪且对准我时保持 130px 并离开其炮线。
 *
 * 【没有射机时怎样换位】
 *  被掩体挡住时沿 nextWaypoint 寻路（每 0.1s 刷新一次；返回 null 时按自由射线最长的一侧绕行并锁定 0.7s）；
 *  每 6 tick 做一次镜像反射角 + 全向扫描的反弹瞄准（≤2 次反弹且不会先打回自己才采用，锁定的角度最多追 1.5s）；
 *  16 tick 内净位移过小就倒车 + 转向脱困；同一目标长时间无射机就换绕行方向。
 *
 * 【运动决策】
 *  枚举 21 种「油门 × 持续转向时长」的开环计划，各按引擎物理推演（有来弹时推到最后一颗来弹消失、最长 1.5s；无来弹时 0.4s），按
 *  来弹命中（逐颗按真实反弹轨迹模拟，含自己的反弹弹）≫ 敌方炮线 > 开火机会 > 战术推进（寻路/控距/绕后）> 贴墙/贴脸/抖动
 *  打分，取最优计划的首 tick 动作；全部计划都会被来弹打死时，开火机会决定动作。
 *  有必中级射机时对准权重最大（炮口差 ≤12° 且 140px 内直接强制转向瞄准），不被贴墙/滞回项带偏。
 *  混战中在飞子弹多于 8 颗时只模拟离我最近的 8 颗；卡住判定看 16 tick 窗口内的净位移（顶着墙左右抖动也算卡住）。
 */

var G_H = 90;    // 来弹推演长度（tick，1.5s）
var G_EH = 150;  // 敌车假设轨迹长度（tick，2.5s）
var G_MAXE = 8;  // 最多同时跟踪的敌车数
var G_MAXB = 8;  // 最多模拟的在飞子弹数
var G_DEG = Math.PI / 180;
var G_R2D = 180 / Math.PI;
// 开环计划：[油门(1 前进 / 0 停 / -1 倒车), 持续转向 tick 数（负 = 左转）]
var G_PLANS = [
  1, 0, 1, -12, 1, 12, 1, -30, 1, 30, 1, -90, 1, 90,
  0, 0, 0, -12, 0, 12, 0, -30, 0, 30, 0, -90, 0, 90,
  -1, 0, -1, -12, -1, 12, -1, -30, -1, 30, -1, -90, -1, 90,
];

function init(info) {
  // 每回合 state 重置，缓存在首次 decide 时按 obs 构建
}

function gNoop() {
  return { up: false, down: false, left: false, right: false, fire: false };
}

function decide(obs, state) {
  try {
    return gDecide(obs, state);
  } catch (err) {
    if (typeof log === 'function') log('err', String((err && err.message) || err));
    return gNoop();
  }
}

// ---------- 地图缓存：40px 网格 + 精确点到线段距离 ----------

function gBuildMap(S, walls, aw, ah) {
  var n = walls.length, i;
  var W = {
    n: n,
    x0: new Float64Array(n), y0: new Float64Array(n),
    x1: new Float64Array(n), y1: new Float64Array(n),
    vert: new Uint8Array(n), cs: 40,
  };
  var CS = 40;
  var gw = Math.max(1, Math.ceil(aw / CS)), gh = Math.max(1, Math.ceil(ah / CS));
  var cnt = new Int32Array(gw * gh + 1);
  var cx0 = new Int32Array(n), cx1 = new Int32Array(n), cy0 = new Int32Array(n), cy1 = new Int32Array(n);
  for (i = 0; i < n; i++) {
    var w = walls[i];
    var x0 = w[0] < w[2] ? w[0] : w[2], x1 = w[0] < w[2] ? w[2] : w[0];
    var y0 = w[1] < w[3] ? w[1] : w[3], y1 = w[1] < w[3] ? w[3] : w[1];
    W.x0[i] = x0; W.y0[i] = y0; W.x1[i] = x1; W.y1[i] = y1;
    W.vert[i] = x0 === x1 ? 1 : 0;
    cx0[i] = Math.max(0, Math.floor((x0 - 24) / CS));
    cx1[i] = Math.min(gw - 1, Math.floor((x1 + 24) / CS));
    cy0[i] = Math.max(0, Math.floor((y0 - 24) / CS));
    cy1[i] = Math.min(gh - 1, Math.floor((y1 + 24) / CS));
    for (var cy = cy0[i]; cy <= cy1[i]; cy++) {
      for (var cx = cx0[i]; cx <= cx1[i]; cx++) cnt[cy * gw + cx + 1]++;
    }
  }
  for (i = 0; i < gw * gh; i++) cnt[i + 1] += cnt[i];
  W.start = cnt;
  W.items = new Int32Array(cnt[gw * gh]);
  var fill = new Int32Array(gw * gh);
  for (i = 0; i < n; i++) {
    for (var cy2 = cy0[i]; cy2 <= cy1[i]; cy2++) {
      for (var cx2 = cx0[i]; cx2 <= cx1[i]; cx2++) {
        var c = cy2 * gw + cx2;
        W.items[cnt[c] + fill[c]] = i;
        fill[c]++;
      }
    }
  }
  W.gw = gw; W.gh = gh;
  S.W = W;
}

function gWallD2(W, i, x, y) {
  var dx, dy;
  if (W.vert[i]) {
    dx = x - W.x0[i];
    dy = y < W.y0[i] ? W.y0[i] - y : (y > W.y1[i] ? y - W.y1[i] : 0);
  } else {
    dy = y - W.y0[i];
    dx = x < W.x0[i] ? W.x0[i] - x : (x > W.x1[i] ? x - W.x1[i] : 0);
  }
  return dx * dx + dy * dy;
}

// 点 (x,y) 是否落在离某墙中心线 sqrt(r2) 以内；返回 0 / 1 竖墙 / 2 横墙 / 3 两者
function gHitMask(S, x, y, r2) {
  var W = S.W, cx = Math.floor(x / W.cs), cy = Math.floor(y / W.cs);
  if (cx < 0) cx = 0; else if (cx >= W.gw) cx = W.gw - 1;
  if (cy < 0) cy = 0; else if (cy >= W.gh) cy = W.gh - 1;
  var c = cy * W.gw + cx, s = W.start[c], e = W.start[c + 1], mask = 0;
  for (var k = s; k < e; k++) {
    var i = W.items[k];
    if (gWallD2(W, i, x, y) < r2) {
      mask |= W.vert[i] ? 1 : 2;
      if (mask === 3) break;
    }
  }
  return mask;
}

function gBlocked(S, x, y) {
  return gHitMask(S, x, y, S.tankR2) !== 0;
}

// 到最近墙中心线的距离（只看当前格）
function gWallDist(S, x, y) {
  var W = S.W, cx = Math.floor(x / W.cs), cy = Math.floor(y / W.cs);
  if (cx < 0) cx = 0; else if (cx >= W.gw) cx = W.gw - 1;
  if (cy < 0) cy = 0; else if (cy >= W.gh) cy = W.gh - 1;
  var c = cy * W.gw + cx, s = W.start[c], e = W.start[c + 1], best = 1e9;
  for (var k = s; k < e; k++) {
    var d2 = gWallD2(W, W.items[k], x, y);
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

// 两点连线（墙按 margin 外扩）是否通畅
function gClearLine(S, x1, y1, x2, y2, m) {
  var W = S.W, dx = x2 - x1, dy = y2 - y1;
  var invx = dx !== 0 ? 1 / dx : 1e12, invy = dy !== 0 ? 1 / dy : 1e12;
  for (var i = 0; i < W.n; i++) {
    var tx1 = (W.x0[i] - m - x1) * invx, tx2 = (W.x1[i] + m - x1) * invx;
    var ty1 = (W.y0[i] - m - y1) * invy, ty2 = (W.y1[i] + m - y1) * invy;
    var tmin = tx1 < tx2 ? tx1 : tx2, tmax = tx1 < tx2 ? tx2 : tx1;
    var tymin = ty1 < ty2 ? ty1 : ty2, tymax = ty1 < ty2 ? ty2 : ty1;
    var te = tmin > tymin ? tmin : tymin, tx = tmax < tymax ? tmax : tymax;
    if (te <= tx && tx > 0.02 && te <= 1) return false;
  }
  return true;
}

// 沿 angDeg 方向、坦克中心能走多远（每 12px 探测一次）
function gFreeRay(S, x, y, angDeg, maxL) {
  var r = angDeg * G_DEG, c = Math.cos(r), s = Math.sin(r), l;
  for (l = 12; l <= maxL; l += 12) {
    if (gBlocked(S, x + c * l, y + s * l)) return l - 12;
  }
  return maxL;
}

// ---------- 每回合初始化 ----------

function gSetup(S, obs, C) {
  var TC = C.TANK || {}, BC = C.BULLET || {};
  S.aw = obs.arena.width; S.ah = obs.arena.height;
  S.speed = TC.speed || 110;
  S.turnStep = (TC.turnSpeed || 150) / 60;
  S.step = S.speed / 60;
  S.bspd = (BC.speed || 320) / 60;
  S.maxB = BC.maxBounces !== undefined ? BC.maxBounces : 5;
  S.muzzle = TC.muzzleOffset || 20;
  S.tankR2 = ((TC.radius || 14) + (C.WALL_THICKNESS || 8) / 2) ** 2;
  gBuildMap(S, obs.walls || [], S.aw, S.ah);
  S.tick = 0; S.tr = {};
  S.lastThr = null; S.lastTurn = null; S.prevX = null; S.prevY = null; S.mode = '';
  S.tgtId = -1; S.tgtT = -9; S.quiet = -1; S.lastFire = -9;
  S.stuck = 0; S.idle = 0; S.unstUntil = -1; S.unstStart = 0; S.unstSide = 1;
  S.nav = null; S.navAt = -99; S.det = null;
  S.bank = null; S.bankAt = -99; S.scanIdx = 0;
  S.so = null; S.area = [];
  S.px = new Float32Array(G_H + 1); S.py = new Float32Array(G_H + 1);
  S.bx = new Float32Array(G_MAXB * G_H); S.by = new Float32Array(G_MAXB * G_H);
  S.bx2 = new Float32Array(G_MAXB * G_H); S.by2 = new Float32Array(G_MAXB * G_H);
  S.bk = new Uint8Array(G_MAXB * G_H); S.bl = new Int32Array(G_MAXB); S.nb = 0;
  S.ehx = new Float32Array(G_MAXE * 5 * (G_EH + 1));
  S.ehy = new Float32Array(G_MAXE * 5 * (G_EH + 1));
  S.fh = new Int16Array(G_MAXE * 5); S.fb = new Int16Array(G_MAXE * 5);
  S.fireOK = [false, false, false]; S.fireTier = [0, 0, 0];
  S.shotTier = 0; S.shotK = 0; S.shotEi = -1; S.shotSelf = 0; S.shotB = 0;
  S.aimTier = 0; S.aimAng = 0; S.aimAt = -9; S.aimTgt = -1;
  S.ready = true;
}

// ---------- 子弹轨迹（与引擎同步：每 tick 5.33px，≤3px 子步，碰墙位置不动只翻分量） ----------

function gBulletPath(S, b, slot, ticks) {
  var sp = Math.hypot(b.vx, b.vy) || S.bspd * 60;
  var ux = b.vx / sp, uy = b.vy / sp;
  var x = b.x, y = b.y;
  var n = S.maxB - ((b.bounces_left | 0) >>> 0);
  if (n < 0) n = 0;
  var own = b.owner === S.meId;
  var X = S.bx, Y = S.by, X2 = S.bx2, Y2 = S.by2, K = S.bk;
  var st = slot * ticks, t;
  for (t = 0; t < ticks; t++) {
    var rem = S.bspd, guard = 0, sub = 0, dead = false;
    while (rem > 1e-6 && guard++ < 8) {
      var step = rem > 3 ? 3 : rem;
      var nx = x + ux * step, ny = y + uy * step;
      var mask = gHitMask(S, nx, ny, 64);
      if (mask) {
        n++;
        if (n > S.maxB) { dead = true; break; }
        if (mask & 1) ux = -ux;
        if (mask & 2) uy = -uy;
        rem -= step;
        continue;
      }
      x = nx; y = ny; rem -= step;
      if (sub === 0) { X2[st + t] = x; Y2[st + t] = y; }
      sub++;
    }
    X[st + t] = x; Y[st + t] = y;
    K[st + t] = dead ? 0 : ((!own || n >= 1) ? 1 : 0);
    if (dead) return t + 1;
  }
  return ticks;
}

// ---------- 敌车假设轨迹 ----------

function gEnemyPaths(S, ens) {
  var EH = G_EH, stride = EH + 1;
  for (var ei = 0; ei < ens.length; ei++) {
    var e = ens[ei], t = e.t;
    var td = t.turn === 'left' ? -1 : (t.turn === 'right' ? 1 : 0);
    var base = ei * 5 * stride;
    for (var h = 0; h < 5; h++) {
      var x = e.x, y = e.y, a = t.angle, th, rem;
      if (h === 0) { th = 0; rem = 0; }
      else if (h === 1) { th = e.thr; rem = td !== 0 ? 12 : 0; }
      else if (h === 2) { th = -e.thr; rem = 0; }
      else if (h === 3) { th = 1; rem = 0; }
      else { th = -1; rem = 0; }
      var off = base + h * stride;
      S.ehx[off] = x; S.ehy[off] = y;
      for (var k = 1; k <= EH; k++) {
        if (rem > 0) { a += td * S.turnStep; rem--; }
        if (th !== 0) {
          var r = a * G_DEG;
          var nx = x + Math.cos(r) * S.step * th, ny = y + Math.sin(r) * S.step * th;
          if (!gBlocked(S, nx, ny)) { x = nx; y = ny; }
          else {
            if (!gBlocked(S, nx, y)) x = nx;
            if (!gBlocked(S, x, ny)) y = ny;
          }
        }
        S.ehx[off + k] = x; S.ehy[off + k] = y;
      }
    }
    // 被墙顶住：保持 / 反向 / 起步各假设在 1s 内几乎不位移
    var lim = 4, bl = true;
    for (var h2 = 1; h2 < 5; h2++) {
      if (h2 >= 3 && e.thr !== 0) break;
      var o2 = base + h2 * stride + 60;
      var ddx = S.ehx[o2] - e.x, ddy = S.ehy[o2] - e.y;
      if (ddx * ddx + ddy * ddy > lim * lim) { bl = false; break; }
    }
    e.blocked = bl;
  }
}

// 命中等级：100 必中 … 45 可打；0 不开火
function gTier(S, e, fh, f) {
  var s0 = fh[f] > 0, s1 = fh[f + 1] > 0, s2 = fh[f + 2] > 0;
  var stopped = e.thr === 0;
  var d = e.d;
  if (s0 && s1 && s2 && (!stopped || (fh[f + 3] > 0 && fh[f + 4] > 0))) return 100;
  if (d <= 70 && s0) return 100;
  if (s0 && s1) return 90;
  if (s0 && e.blocked) return 90;
  if (s0 && e.gunOff > 60 && d <= 280 && (stopped || d <= 130)) return 80;
  if (s1 && e.steady && d <= 280) return 70;
  if (s0 && stopped && d <= 240) return 55;
  if (s0 && d <= (stopped ? 200 : 130)) return 45; // 行驶中的敌车超过 130px 只打在轴线上或提前量稳定的射机
  return 0;
}

// 从位姿 (x,y,ang) 开火：模拟子弹，统计各敌车各假设的首次命中 tick；结果写入 S.shot*
function gShot(S, x, y, ang, ens) {
  S.shotTier = 0; S.shotK = 0; S.shotEi = -1; S.shotSelf = 0; S.shotB = 0;
  var r = ang * G_DEG, ux = Math.cos(r), uy = Math.sin(r);
  var bx = x + ux * S.muzzle, by = y + uy * S.muzzle;
  if (bx < 3 || by < 3 || bx > S.aw - 3 || by > S.ah - 3 || gHitMask(S, bx, by, 36)) return 0; // 炮口在墙里
  var fh = S.fh, fb = S.fb, NE = ens.length, i;
  for (i = 0; i < NE * 5; i++) { fh[i] = 0; fb[i] = 0; }
  var n = 0, t, rem, guard, step, nx, ny, mask, ei, k, off, ddx, ddy;
  var selfK = 0, EH = G_EH, stride = EH + 1, left = NE * 5;
  var ex = S.ehx, ey = S.ehy;
  for (t = 1; t <= EH; t++) {
    rem = S.bspd; guard = 0;
    while (rem > 1e-6 && guard++ < 8) {
      step = rem > 3 ? 3 : rem;
      nx = bx + ux * step; ny = by + uy * step;
      mask = gHitMask(S, nx, ny, 64);
      if (mask) {
        n++;
        if (n > S.maxB) { t = EH + 1; break; }
        if (mask & 1) ux = -ux;
        if (mask & 2) uy = -uy;
        rem -= step;
        continue;
      }
      bx = nx; by = ny; rem -= step;
    }
    if (t > EH) break;
    if (n >= 1 && !selfK) {
      ddx = bx - x; ddy = by - y;
      if (ddx * ddx + ddy * ddy < 26 * 26) selfK = t;
    }
    if (left > 0) {
      for (ei = 0; ei < NE; ei++) {
        off = ei * 5 * stride + t;
        var f = ei * 5;
        if (!fh[f]) { ddx = bx - ex[off] - 0; ddy = by - ey[off]; if (ddx * ddx + ddy * ddy < 306) { fh[f] = t; fb[f] = n; left--; } }
        if (!fh[f + 1]) { ddx = bx - ex[off + stride]; ddy = by - ey[off + stride]; if (ddx * ddx + ddy * ddy < 306) { fh[f + 1] = t; fb[f + 1] = n; left--; } }
        if (!fh[f + 2]) { ddx = bx - ex[off + 2 * stride]; ddy = by - ey[off + 2 * stride]; if (ddx * ddx + ddy * ddy < 306) { fh[f + 2] = t; fb[f + 2] = n; left--; } }
        if (!fh[f + 3]) { ddx = bx - ex[off + 3 * stride]; ddy = by - ey[off + 3 * stride]; if (ddx * ddx + ddy * ddy < 306) { fh[f + 3] = t; fb[f + 3] = n; left--; } }
        if (!fh[f + 4]) { ddx = bx - ex[off + 4 * stride]; ddy = by - ey[off + 4 * stride]; if (ddx * ddx + ddy * ddy < 306) { fh[f + 4] = t; fb[f + 4] = n; left--; } }
      }
    }
    if (selfK && left === 0) break;
  }
  var bestTier = 0, bestK = 0, bestEi = -1, bestB = 0;
  for (ei = 0; ei < NE; ei++) {
    var f2 = ei * 5;
    if (!fh[f2] && !fh[f2 + 1] && !fh[f2 + 2] && !fh[f2 + 3] && !fh[f2 + 4]) continue;
    var tier = gTier(S, ens[ei], fh, f2);
    if (tier > bestTier) {
      bestTier = tier;
      var k1 = fh[f2] || fh[f2 + 1] || fh[f2 + 2] || fh[f2 + 3] || fh[f2 + 4];
      bestK = k1; bestEi = ei;
      bestB = fh[f2] ? fb[f2] : (fh[f2 + 1] ? fb[f2 + 1] : (fh[f2 + 2] ? fb[f2 + 2] : (fh[f2 + 3] ? fb[f2 + 3] : fb[f2 + 4])));
    }
  }
  S.shotTier = bestTier; S.shotK = bestK; S.shotEi = bestEi;
  S.shotSelf = selfK; S.shotB = bestB;
  return bestTier;
}

function gCanFire(S) {
  return S.shotTier >= 45 && !(S.shotSelf && S.shotSelf <= S.shotK);
}

// 直射候选角：当前中心 / 保持假设的提前量点 / 两者中点；取命中等级最高、转向最小者
function gPickAim(S, me, ens) {
  var bestTier = 0, bestAng = S.aimAng, bestScore = -1e18;
  var mx = me.x, my = me.y, stride = G_EH + 1;
  for (var ei = 0; ei < ens.length && ei < 3; ei++) {
    var e = ens[ei];
    if (e.d > 500 || !e.los || (ei > 0 && e.d > 260)) continue;
    var flight = Math.min(G_EH, Math.max(1, Math.round((e.d - S.muzzle) / S.bspd)));
    var base = ei * 5 * stride + flight;
    var lx = S.ehx[base + stride], ly = S.ehy[base + stride];
    for (var i = 0; i < 3; i++) {
      var tx = i === 0 ? e.x : (i === 1 ? lx : (e.x + lx) * 0.5);
      var ty = i === 0 ? e.y : (i === 1 ? ly : (e.y + ly) * 0.5);
      var ang = normDeg(Math.atan2(ty - my, tx - mx) * G_R2D);
      var tier = gShot(S, mx, my, ang, ens);
      if (!gCanFire(S)) continue;
      var sc = tier * 100 - Math.abs(angleDiff(me.angle, ang)) * 0.5 - S.shotB * 20;
      if (sc > bestScore) { bestScore = sc; bestTier = tier; bestAng = ang; }
    }
  }
  S.aimTier = bestTier;
  S.aimAng = bestAng;
}

// 反弹瞄准：各墙的镜像反射角 + 全向扫描（每 6 tick 扫 12 个角，0.6s 一圈）
function gBankScan(S, me, tgt, ens, T) {
  var W = S.W, i, ang, best = null, bestCost = 1e9;
  var mx = me.x, my = me.y;
  for (i = 0; i < W.n; i++) {
    if (W.vert[i]) {
      if ((mx - W.x0[i]) * (tgt.x - W.x0[i]) >= 0) continue;
      ang = Math.atan2(tgt.y - my, 2 * W.x0[i] - tgt.x - mx);
    } else {
      if ((my - W.y0[i]) * (tgt.y - W.y0[i]) >= 0) continue;
      ang = Math.atan2(2 * W.y0[i] - tgt.y - my, tgt.x - mx);
    }
    ang = normDeg(ang * G_R2D);
    gShot(S, mx, my, ang, ens);
    if (gCanFire(S) && S.shotB >= 1 && S.shotB <= 2 && S.shotEi >= 0 && ens[S.shotEi].id === tgt.id) {
      var cost = Math.abs(angleDiff(me.angle, ang)) + S.shotB * 15 + S.shotK * 0.05;
      if (cost < bestCost) { bestCost = cost; best = ang; }
    }
  }
  if (best !== null) S.bank = { ang: best, until: T + 0.5, born: T };
  else if (!S.bank || T >= S.bank.until) S.bank = null;
}

// ---------- 主决策 ----------

function gDecide(obs, S) {
  var tanks = obs.tanks;
  if (!tanks) return gNoop();
  var me = null, i, k;
  for (i = 0; i < tanks.length; i++) {
    var t0 = tanks[i];
    if (t0 && (t0.me || t0.id === obs.me)) { me = t0; break; }
  }
  if (!me || !me.alive || obs.phase !== 'playing') return gNoop();
  if (!obs.arena || !obs.arena.width) return gNoop();

  var C = obs.constants || {};
  var walls = obs.walls || [];
  var key = obs.round + '|' + walls.length + '|' + obs.arena.width + 'x' + obs.arena.height;
  if (!S.ready || S.mapKey !== key) { gSetup(S, obs, C); S.mapKey = key; }
  S.meId = obs.me;
  S.tick++;
  if (S.dbg) S.dbg = [];

  var T = obs.time, timeLeft = obs.time_left !== undefined ? obs.time_left : 60;
  var mx = me.x, my = me.y, ang = me.angle;
  var DEG = G_DEG, turnStep = S.turnStep, step = S.step;
  var late = timeLeft < 20;

  // ---- 敌车列表与跟踪（油门/转向最近一次改变的时间 → 是否稳定行驶）----
  var ens = [];
  for (i = 0; i < tanks.length; i++) {
    var t = tanks[i];
    if (!t || !t.alive || t.me || t.id === obs.me) continue;
    var tr = S.tr[t.id];
    if (!tr) { tr = S.tr[t.id] = { thr: t.throttle, trn: t.turn, thrT: T, trnT: T }; }
    else {
      if (tr.thr !== t.throttle) { tr.thr = t.throttle; tr.thrT = T; }
      if (tr.trn !== t.turn) { tr.trn = t.turn; tr.trnT = T; }
    }
    var edx = t.x - mx, edy = t.y - my;
    var e = {
      t: t, id: t.id, x: t.x, y: t.y, d: Math.sqrt(edx * edx + edy * edy),
      thr: t.throttle === 'forward' ? 1 : (t.throttle === 'backward' ? -1 : 0),
      steady: (T - tr.thrT) >= 0.2 && (T - tr.trnT) >= 0.2,
      los: false, gunOff: 0, blocked: false,
    };
    // 按距离插入排序（最近的在前）
    var pos = ens.length;
    while (pos > 0 && ens[pos - 1].d > e.d) pos--;
    if (pos < G_MAXE) {
      ens.splice(pos, 0, e);
      if (ens.length > G_MAXE) ens.length = G_MAXE;
    }
  }
  if (!ens.length) return gNoop();
  for (i = 0; i < ens.length; i++) {
    var e2 = ens[i];
    e2.los = gClearLine(S, mx, my, e2.x, e2.y, 4);
    e2.gunOff = Math.abs(angleDiff(e2.t.angle, Math.atan2(my - e2.y, mx - e2.x) * G_R2D));
  }
  gEnemyPaths(S, ens);

  // ---- 来弹轨迹（含自己的反弹弹）----
  // 混战时在飞子弹可能多于 G_MAXB：先按「到我中心的距离」排序，优先模拟最近的几颗
  var nb = 0, bullets = obs.bullets || [];
  var reach = S.bspd * G_H + 60, cand = S.cand || (S.cand = []);
  cand.length = 0;
  for (i = 0; i < bullets.length; i++) {
    var b = bullets[i];
    if (!b) continue;
    var bdx = b.x - mx, bdy = b.y - my, bd2 = bdx * bdx + bdy * bdy;
    if (bd2 > reach * reach) continue;
    cand.push(Math.round(bd2) * 1000 + i);
  }
  if (cand.length > G_MAXB) cand.sort(function (q, w) { return q - w; });
  for (i = 0; i < cand.length && nb < G_MAXB; i++) {
    var bi = cand[i] % 1000;
    var b2 = bullets[bi];
    if (!b2) continue;
    S.bl[nb] = gBulletPath(S, b2, nb, G_H);
    nb++;
  }
  S.nb = nb;

  // ---- 卡住检测 ----
  // 卡住检测看 16 tick 窗口内的净位移：顶着墙左右抖动时逐 tick 位移并不小，但净位移接近 0
  if (!S.hist) { S.hist = new Float32Array(64); S.histN = 0; }
  var hm = S.histN % 16;
  S.hist[hm * 4] = mx; S.hist[hm * 4 + 1] = my; S.hist[hm * 4 + 2] = S.lastThr === null ? 0 : (S.lastThr !== 0 ? 1 : 0); S.hist[hm * 4 + 3] = 0;
  S.histN++;
  if (S.histN > 16) {
    var om = S.histN % 16, ox = S.hist[om * 4], oy = S.hist[om * 4 + 1], thn = 0;
    for (i = 0; i < 16; i++) thn += S.hist[i * 4 + 2];
    S.stuck = (thn >= 10 && Math.hypot(mx - ox, my - oy) < 8) ? 15 : 0;
  }
  S.prevX = mx; S.prevY = my;
  if (T >= S.unstUntil && (S.stuck >= 15 || S.idle >= 45)) {
    S.stuck = 0; S.idle = 0;
    S.unstStart = T; S.unstUntil = T + 0.7;
    var fl = gFreeRay(S, mx, my, normDeg(ang - 50), 60), fr = gFreeRay(S, mx, my, normDeg(ang + 50), 60);
    S.unstSide = fl > fr ? -1 : (fr > fl ? 1 : (S.unstSide > 0 ? -1 : 1));
    S.det = null;
  }
  var unstick = T < S.unstUntil;

  // ---- 目标选择（带粘性）----
  var tgt = null, cur = null, bestS = 1e9;
  for (i = 0; i < ens.length; i++) {
    var e3 = ens[i];
    var sc3 = e3.d + (e3.los ? 0 : 220) + (e3.t.canFire ? 0 : -30);
    if (e3.id === S.tgtId) cur = e3;
    if (sc3 < bestS) { bestS = sc3; tgt = e3; }
  }
  if (cur && (T - S.tgtT < 1.5 || cur.d < bestS * 1.4 + 60)) tgt = cur;
  if (tgt.id !== S.tgtId) { S.tgtId = tgt.id; S.tgtT = T; S.nav = null; S.bank = null; S.so = null; S.det = null; }

  // ---- 对峙计时：200px 内有射线、冷却就绪却没开火 ----
  var td = tgt.t, tdx = tgt.x, tdy = tgt.y, d0 = tgt.d;
  // 炮口尚未对准（>15°）时不开火是对准问题，不算对峙
  if (tgt.los && d0 <= 220 && me.canFire && (S.aimTier <= 0 || Math.abs(angleDiff(ang, S.aimAng)) < 15)) { if (S.quiet < 0) S.quiet = T; }
  else S.quiet = -1;
  var inSO = S.so && T < S.so.until;
  if (!inSO && S.quiet >= 0 && T - S.quiet > (late ? 0.6 : 1.2)) {
    S.so = { until: T + 2.5, side: 0, pt: null, upd: -9 };
    S.quiet = T; inSO = true;
  }

  // ---- 模式与移动目标 ----
  var mode, gx = tdx, gy = tdy, hasGoal = false;
  // 期望距离：默认压到必中区；敌车就绪且炮口大致朝我（50° 内，0.33s 即可对准）时保持 130；
  // 我方冷却未好、对方随时能打时退到 150，避免在对方必中区里空仓
  var eAimed = tgt.gunOff < 50;
  var dd = 70;
  if (td.canFire && eAimed) dd = 130;
  if (!me.canFire && td.canFire && tgt.gunOff < 60) dd = 150;
  if (late) dd = 60;
  if (unstick) mode = 'unstick';
  else if (!tgt.los) {
    mode = 'seek';
    var reached = S.nav && Math.hypot(S.nav.x - mx, S.nav.y - my) < 22;
    if (reached) S.nav = null;
    if (!S.nav || T - S.navAt > 0.1) {
      S.navAt = T;
      var wp = null;
      try { wp = nextWaypoint(tdx, tdy, 3); } catch (err2) { wp = null; }
      if (wp && isFinite(wp[0]) && isFinite(wp[1])) S.nav = { x: wp[0], y: wp[1] };
      else if (!S.nav) S.nav = null;
    }
    if (S.nav) { gx = S.nav.x; gy = S.nav.y; hasGoal = true; }
    else {
      var bear = normDeg(Math.atan2(tdy - my, tdx - mx) * G_R2D);
      if (!S.det || T >= S.det.until) {
        var free0 = gFreeRay(S, mx, my, bear, 90);
        if (free0 >= 90) S.det = { a: bear, until: T + 0.5, side: 0 };
        else {
          var offs = [30, -30, 60, -60, 90, -90, 135, -135, 180], bestA = bear, bs = -1e9, bside = 0;
          for (k = 0; k < offs.length; k++) {
            var fa = normDeg(bear + offs[k]);
            var fs = gFreeRay(S, mx, my, fa, 240) - Math.abs(offs[k]) * 0.6;
            if (S.det && offs[k] !== 0 && S.det.side === (offs[k] > 0 ? 1 : -1)) fs += 25;
            if (fs > bs) { bs = fs; bestA = fa; bside = offs[k] > 0 ? 1 : -1; }
          }
          S.det = { a: bestA, until: T + 0.7, side: bside };
        }
      }
      gx = mx + Math.cos(S.det.a * DEG) * 90; gy = my + Math.sin(S.det.a * DEG) * 90; hasGoal = true;
    }
  } else {
    S.nav = null;
    if (inSO) {
      mode = 'flank';
      if (T - S.so.upd > 0.4) {
        var ta = td.angle * DEG, tcx = Math.cos(ta), tcy = Math.sin(ta);
        var tail = [tdx - tcx * 60, tdy - tcy * 60], nose = [tdx + tcx * 60, tdy + tcy * 60];
        var okT = tail[0] > 20 && tail[0] < S.aw - 20 && tail[1] > 20 && tail[1] < S.ah - 20 && !gBlocked(S, tail[0], tail[1]) && gClearLine(S, mx, my, tail[0], tail[1], 14);
        var okN = nose[0] > 20 && nose[0] < S.aw - 20 && nose[1] > 20 && nose[1] < S.ah - 20 && !gBlocked(S, nose[0], nose[1]) && gClearLine(S, mx, my, nose[0], nose[1], 14);
        var side = S.so.side;
        if (side === 0) side = okT ? 1 : (okN ? -1 : (Math.hypot(tail[0] - mx, tail[1] - my) < Math.hypot(nose[0] - mx, nose[1] - my) ? 1 : -1));
        S.so.side = side; S.so.upd = T;
        S.so.pt = side === 1 ? tail : nose;
      }
      if (S.so.pt) { gx = S.so.pt[0]; gy = S.so.pt[1]; hasGoal = true; }
    } else mode = 'engage';
  }

  // ---- 瞄准：直射候选；不行则反弹瞄准 ----
  S.aimAng = normDeg(Math.atan2(tdy - my, tdx - mx) * G_R2D);
  if (mode !== 'seek' || tgt.los) {
    if (!S.aimAt || T - S.aimAt > 0.045 || S.tgtId !== S.aimTgt) { gPickAim(S, me, ens); S.aimAt = T; S.aimTgt = S.tgtId; }
  }
  if (S.aimTier <= 0 && d0 <= 650 && S.tick % 6 === 0) gBankScan(S, me, tgt, ens, T);
  if (S.aimTier > 0) S.bank = null;
  if (S.bank && T - S.bank.born > 1.5) S.bank = null;

  var goalAng = Math.atan2(gy - my, gx - mx) * G_R2D;
  var aimAng = S.aimAng, aimW;
  // 有射机会时以对准为先：必中级方案权重大，避免被炮线/位移项带得来回摆
  if (S.aimTier >= 100) aimW = 5.0;
  else if (S.aimTier >= 90) aimW = 3.5;
  else if (S.aimTier > 0) aimW = 2.0;
  else if (S.bank && T < S.bank.until) { aimAng = S.bank.ang; aimW = 0.6; }
  else if (mode === 'seek' || mode === 'flank') { aimAng = goalAng; aimW = 0.3; }
  else aimW = 0.4;

  // ---- 开火可行性按转向方向缓存（停车位姿，位差 ≤1.8px，最终再精确复核）----
  var fireOK = S.fireOK, fireTier = S.fireTier;
  if (me.canFire) {
    for (var s3 = -1; s3 <= 1; s3++) {
      var tier3 = gShot(S, mx, my, normDeg(ang + s3 * turnStep), ens);
      var ok3 = gCanFire(S);
      fireOK[s3 + 1] = ok3; fireTier[s3 + 1] = tier3;
    }
  } else { fireOK[0] = fireOK[1] = fireOK[2] = false; }

  // ---- 枚举开环计划并打分 ----
  // 计划只需推演到「最后一颗来弹消失」为止；没有来弹时只看 24 tick（战术项用到 p6/p20/p24）
  var H = 24, px = S.px, py = S.py, NE = ens.length;
  var bx = S.bx, by = S.by, bx2 = S.bx2, by2 = S.by2, bk = S.bk, bl = S.bl;
  for (k = 0; k < nb; k++) { if (bl[k] > H) H = bl[k]; }
  var ux0 = d0 > 1 ? (tdx - mx) / d0 : 1, uy0 = d0 > 1 ? (tdy - my) / d0 : 0;
  var th0 = tgt.gunOff;
  var bestSc = -1e18, bestThr = 0, bestTd = 0, bestX1 = mx, bestY1 = my, bestA1 = ang;
  var p, thr, tt, tdir, rem, x, y, a, r, nx, ny, k2, dx, dy, d2;

  for (p = 0; p < G_PLANS.length; p += 2) {
    thr = G_PLANS[p]; tt = G_PLANS[p + 1];
    tdir = tt < 0 ? -1 : (tt > 0 ? 1 : 0);
    rem = tt < 0 ? -tt : tt;
    x = mx; y = my; a = ang;
    px[0] = x; py[0] = y;
    var x1 = x, y1 = y, a1 = ang, moved1 = 0;
    for (k = 1; k <= H; k++) {
      if (rem > 0) { a += tdir * turnStep; rem--; }
      if (thr !== 0) {
        r = a * DEG;
        nx = x + Math.cos(r) * step * thr; ny = y + Math.sin(r) * step * thr;
        if (k === 1 || gBlocked(S, nx, ny)) {
          if (!gBlocked(S, nx, y)) x = nx;
          if (!gBlocked(S, x, ny)) y = ny;
        } else { x = nx; y = ny; }
      }
      px[k] = x; py[k] = y;
      if (k === 1) { x1 = x; y1 = y; a1 = a; moved1 = Math.abs(x - mx) + Math.abs(y - my); }
    }

    var sc = 0, b, hit, near, e4, len;
    // (1) 来弹：逐颗按真实反弹轨迹比对
    for (b = 0; b < nb; b++) {
      var st = b * G_H; len = bl[b]; hit = 0; near = 999;
      for (k = 1; k <= len; k++) {
        if (!bk[st + k - 1]) continue;
        dx = bx[st + k - 1] - px[k]; dy = by[st + k - 1] - py[k]; d2 = dx * dx + dy * dy;
        if (d2 < 361) { hit = k; break; }
        dx = bx2[st + k - 1] - px[k]; dy = by2[st + k - 1] - py[k]; d2 = dx * dx + dy * dy;
        if (d2 < 361) { hit = k; break; }
        if (k <= 50 && d2 < near * near) near = Math.sqrt(d2);
      }
      if (hit) sc -= 1e6 - hit * 1500;
      else if (near < 38) sc -= (38 - near) * 1.2;
    }
    // (2) 敌方炮线（敌车可能马上打出的直线弹）
    for (var ei = 0; ei < NE; ei++) {
      e4 = ens[ei];
      if (e4.d > 620) continue;
      var rdy = (e4.t.canFire ? 1 : 0.25) * (S.aimTier > 0 ? 0.4 : 1);
      var prox = 1 - e4.d / 620; if (prox < 0.15) prox = 0.15;
      dx = px[24] - e4.x; dy = py[24] - e4.y;
      var off = Math.abs(angleDiff(e4.t.angle, Math.atan2(dy, dx) * G_R2D));
      if (off < 30 && gClearLine(S, e4.x, e4.y, px[24], py[24], 2)) sc -= (30 - off) * 14 * rdy * prox;
      dx = px[6] - e4.x; dy = py[6] - e4.y;
      off = Math.abs(angleDiff(e4.t.angle, Math.atan2(dy, dx) * G_R2D));
      if (off < 15 && gClearLine(S, e4.x, e4.y, px[6], py[6], 2)) sc -= (15 - off) * 10 * rdy * prox;
      var dd2 = Math.hypot(px[24] - e4.x, py[24] - e4.y);
      if (dd2 < 46) sc -= (46 - dd2) * 2;
    }
    // (3) 开火机会
    if (fireOK[tdir + 1]) sc += 700 + fireTier[tdir + 1] * 2;
    // (4) 战术
    if (mode === 'unstick') {
      var first = (T - S.unstStart) < (S.unstUntil - S.unstStart) * 0.55;
      if ((first && thr === -1) || (!first && thr === 1)) sc += 60;
      if (tdir === S.unstSide) sc += 25;
    } else {
      var dispX = px[20] - mx, dispY = py[20] - my;
      var turnErr = Math.abs(angleDiff(a1, aimAng));
      sc -= turnErr * aimW;
      if (hasGoal) {
        var gdx = gx - mx, gdy = gy - my, gd = Math.hypot(gdx, gdy);
        if (gd > 1) sc += (dispX * gdx + dispY * gdy) / gd * 3.0;
        sc -= Math.abs(angleDiff(a1, goalAng)) * 0.25;
        if (Math.abs(angleDiff(ang, goalAng)) > 100) {
          if (thr === 0) sc += 20;
          else if (gBlocked(S, mx + Math.cos(ang * DEG) * 30, my + Math.sin(ang * DEG) * 30)) sc -= 20;
        }
      } else {
        var want = (d0 - dd) * 0.5;
        if (want > 30) want = 30; else if (want < -30) want = -30;
        sc += (dispX * ux0 + dispY * uy0) / 36.7 * want;
        // 绕到敌车车尾方向：我相对它炮口的偏角（120° 以上已算侧面/后方，不再奖励）
        var th20 = Math.abs(angleDiff(td.angle, Math.atan2(py[20] - tdy, px[20] - tdx) * G_R2D));
        if (th20 > 120) th20 = 120;
        if (th0 > 120) th0 = 120;
        if (S.aimTier <= 0) sc += (th20 - th0) * 2.0;
      }
      if (thr !== 0) { sc += 4; if (moved1 < 0.5) sc -= 45; }
      var wd = gWallDist(S, px[20], py[20]);
      if (wd < 24) sc -= (24 - wd) * 2.5;
    }
    if (S.dbg) S.dbg.push([thr, tt, Math.round(sc)]);
    if (tdir === S.lastTurn) sc += 3;
    if (thr === S.lastThr && tdir === S.lastTurn) sc += 6;
    if (sc > bestSc) { bestSc = sc; bestThr = thr; bestTd = tdir; bestX1 = x1; bestY1 = y1; bestA1 = a1; }
  }

  // ---- 用选中动作执行后的位姿（含近似分离）最终复核开火 ----
  // 近距必中机会：炮口只差 ≤12° 就强制转向瞄准（避免被贴墙/滞回项带走错失开火）
  if (S.aimTier >= 90 && tgt.los && d0 <= 140 && me.canFire && bestSc > -1e5) {
    var ad = angleDiff(ang, S.aimAng);
    if (Math.abs(ad) <= 12) { bestTd = ad > 0 ? 1 : (ad < 0 ? -1 : bestTd); bestA1 = normDeg(ang + bestTd * turnStep); }
  }
  var fx = bestX1, fy = bestY1;
  for (i = 0; i < NE; i++) {
    var e5 = ens[i], sdx = fx - e5.x, sdy = fy - e5.y, sd = Math.hypot(sdx, sdy);
    if (sd < 30 && sd > 1e-6) {
      var push = (28 - sd) * 0.5;
      var qx = fx + (sdx / sd) * push, qy = fy + (sdy / sd) * push;
      if (!gBlocked(S, qx, qy)) { fx = qx; fy = qy; }
    }
  }
  var fire = false;
  if (me.canFire) {
    gShot(S, fx, fy, normDeg(bestA1), ens);
    fire = gCanFire(S);
  }
  if (fire) {
    S.lastFire = T; S.quiet = -1;
    if (S.so) S.so.until = Math.min(S.so.until, T + 0.4);
  }
  S.idle = (bestThr === 0 && bestTd === 0 && mode === 'seek') ? S.idle + 1 : 0;
  S.lastThr = bestThr; S.lastTurn = bestTd; S.mode = mode;
  if (S.dbg && typeof log === 'function') {
    var dbgTop = S.dbg.slice().sort(function (q, w) { return w[2] - q[2]; }).slice(0, 8);
    log('dbg', mode, 'aim', Math.round(S.aimAng), S.aimTier, 'd', Math.round(d0), 'fireOK', fireOK.join(''), dbgTop.map(function (r) { return (r[0] === 1 ? '+' : r[0] === -1 ? '-' : '0') + (r[1] < 0 ? 'L' + (-r[1]) : r[1] > 0 ? 'R' + r[1] : '=') + ':' + r[2]; }).join(' '));
  }

  return { up: bestThr === 1, down: bestThr === -1, left: bestTd === -1, right: bestTd === 1, fire: fire };
}
