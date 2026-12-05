/*
 坦克策略（整体思路）

 一、怎样识别一次可命中的直射
   每个 tick 枚举 9 种候选动作（前进/停/倒车 × 左转/不转/右转）。对每个动作先推演本 tick 结束时的
   位姿（先转向、再移动，与引擎顺序一致），再从该位姿的炮口出发逐子步模拟这一发子弹（含墙面反弹）：
   - 敌车用「平滑净速度」提前量轨迹判断命中（前后抖动的敌车净速度≈0，所以不会追着瞬时速度翻转）；
     同时要求「敌车原地不动」假设也命中（敌车持续单向运动时只看提前量）；
   - 炮口不能在墙里；反弹后若会先打回自己，才放弃这一枪；
   - 不数场上子弹、不设固定间隔，冷却完全交给引擎。
   选定动作后，fire 就是该动作位姿下的开火判断——躲避动作也同样复核，不会因为在躲就关火。
   来弹按每颗子弹的真实反弹轨迹模拟 1.5 秒，来弹躲不掉时所有动作同罚，开火加分决定动作（先开火）。

 二、近距离对峙怎样打破
   默认交战：炮管对准提前量并靠近到必中距离（约 75px）。若 210px 内有射线却连续约 1.6 秒没有开火，
   进入「对峙」模式：选定敌车车尾（或车头）轴线上的点作为目标并持续 2.5 秒，不每 tick 换边，
   沿途仍逐 tick 复核开火。读秒阶段（剩 20 秒内）更早进入该模式。

 三、没有射机（被掩体挡住）时怎样换位
   看不到目标时沿引擎 nav 网格的 nextWaypoint 行驶（返回 null 时用自带的探路绕行并锁定 1 秒方向）；
   每隔十余 tick 做一次 0–3 次反弹的角度扫描，找到能打中目标的反弹角度就转过去开火；
   位置长时间不变就倒车+转向脱困，且几秒内没有射机、活动范围很小时也会强制换位。

 四、相对 claude-sonnet 原版的修订
   1) 反弹扫描与开火复核共用同一模拟上限（_SHOTMAX）。原版扫描 260 子步、复核只有 200 子步：弹道长于
      约 530px 的反弹角度「扫得到却打不出」，而扫描结果又会不断给 bounce 模式续期，车会停在原地
      既不开火也不寻路（实测对静止目标整局 0 发）。
   2) bounce 模式加保险：已转到位、当前及相邻两个可到达朝向都过不了开火复核时，立刻放弃并拉黑该角度
      2 秒，冷却一段时间（连续失败则逐次加长）再试下一次反弹；单个角度从选定起最多停留 1.5 秒。
   3) 寻路时「原地不走也不转」超过 0.8 秒即视为卡住直接脱困。原版只统计「踩着油门却没动」，而被挡住时
      评分更偏向停车，这个快检测几乎不会触发，只能等 4 秒的活动范围检测。
*/

var _TURN = 2.5, _STEP = 110 / 60, _BL = 320 / 120; // 每 tick 转角、每 tick 位移、子弹子步长(px)
var _SHOTMAX = 200; // 一发子弹最多模拟的子步数（=100 tick，与敌车预测轨迹等长）；反弹扫描与开火复核共用
var _ACTS = [];
(function () { for (var th = 1; th >= -1; th--) for (var tn = -1; tn <= 1; tn++) _ACTS.push([th, tn]); })();

function _noop() { return { up: false, down: false, left: false, right: false, fire: false }; }

function _buildWalls(walls, aw, ah) {
  var n = walls.length, W = { n: n, x0: new Float64Array(n), y0: new Float64Array(n), x1: new Float64Array(n), y1: new Float64Array(n) };
  var CS = 40, gw = Math.ceil(aw / CS), gh = Math.ceil(ah / CS), cells = [], i, c;
  for (c = 0; c < gw * gh; c++) cells.push([]);
  for (i = 0; i < n; i++) {
    var w = walls[i];
    W.x0[i] = Math.min(w[0], w[2]); W.x1[i] = Math.max(w[0], w[2]);
    W.y0[i] = Math.min(w[1], w[3]); W.y1[i] = Math.max(w[1], w[3]);
    var cx0 = Math.max(0, Math.floor((W.x0[i] - 19) / CS)), cx1 = Math.min(gw - 1, Math.floor((W.x1[i] + 19) / CS));
    var cy0 = Math.max(0, Math.floor((W.y0[i] - 19) / CS)), cy1 = Math.min(gh - 1, Math.floor((W.y1[i] + 19) / CS));
    for (var cy = cy0; cy <= cy1; cy++) for (var cx = cx0; cx <= cx1; cx++) cells[cy * gw + cx].push(i);
  }
  W.cs = CS; W.gw = gw; W.gh = gh; W.cells = cells;
  return W;
}
// 点 (x,y) 是否落在「墙段外扩 e」的矩形里（e = 墙半厚4 + 物体半径，e ≤ 18）；返回墙编号或 -1
function _hitWall(W, x, y, e) {
  var cx = Math.floor(x / W.cs), cy = Math.floor(y / W.cs);
  if (cx < 0) cx = 0; else if (cx >= W.gw) cx = W.gw - 1;
  if (cy < 0) cy = 0; else if (cy >= W.gh) cy = W.gh - 1;
  var l = W.cells[cy * W.gw + cx];
  for (var k = 0; k < l.length; k++) {
    var i = l[k];
    if (x > W.x0[i] - e && x < W.x1[i] + e && y > W.y0[i] - e && y < W.y1[i] + e) return i;
  }
  return -1;
}
function _blockedT(S, x, y) {
  if (x < 14 || y < 14 || x > S.aw - 14 || y > S.ah - 14) return true;
  return _hitWall(S.W, x, y, 18) >= 0;
}

// 子弹推进一个子步；碰墙反弹；超过 5 次反弹后再碰墙则消失（返回 false）
function _adv(S, b) {
  var W = S.W, nx = b.x + b.dx * _BL, ny = b.y + b.dy * _BL;
  var i = _hitWall(W, nx, ny, 8);
  if (i >= 0) {
    if (b.n >= 5) return false;
    b.n++;
    var ox = !(b.x > W.x0[i] - 8 && b.x < W.x1[i] + 8), oy = !(b.y > W.y0[i] - 8 && b.y < W.y1[i] + 8);
    if (ox && !oy) b.dx = -b.dx;
    else if (oy && !ox) b.dy = -b.dy;
    else {
      var pX = Math.min(nx - (W.x0[i] - 8), W.x1[i] + 8 - nx), pY = Math.min(ny - (W.y0[i] - 8), W.y1[i] + 8 - ny);
      if (pX < pY) b.dx = -b.dx; else if (pY < pX) b.dy = -b.dy; else { b.dx = -b.dx; b.dy = -b.dy; }
    }
    return true;
  }
  b.x = nx; b.y = ny;
  if (b.x < 4) { if (b.n >= 5) return false; b.n++; b.x = 4; b.dx = Math.abs(b.dx); }
  else if (b.x > S.aw - 4) { if (b.n >= 5) return false; b.n++; b.x = S.aw - 4; b.dx = -Math.abs(b.dx); }
  if (b.y < 4) { if (b.n >= 5) return false; b.n++; b.y = 4; b.dy = Math.abs(b.dy); }
  else if (b.y > S.ah - 4) { if (b.n >= 5) return false; b.n++; b.y = S.ah - 4; b.dy = -Math.abs(b.dy); }
  return true;
}

// 一颗在飞子弹未来 H 个 tick（每 tick 2 个子步）的轨迹
function _bulletPath(S, ob, H, meId) {
  var sp = Math.hypot(ob.vx, ob.vy) || 320;
  var b = { x: ob.x, y: ob.y, dx: ob.vx / sp, dy: ob.vy / sp, n: 5 - (ob.bounces_left | 0) };
  var N = 2 * H, xs = new Float64Array(N), ys = new Float64Array(N), ok = new Uint8Array(N), len = 0;
  var own = (ob.owner === meId);
  for (var s = 0; s < N; s++) {
    if (!_adv(S, b)) break;
    xs[s] = b.x; ys[s] = b.y; ok[s] = (!own || b.n >= 1) ? 1 : 0; len = s + 1;
  }
  return { xs: xs, ys: ys, ok: ok, len: len };
}

// 自己在固定动作下的位姿轨迹：前 hold 个 tick 保持转向，之后只直行
function _myTraj(S, me, th, tn, H, hold, mx, my) {
  var x = me.x, y = me.y, a = me.angle;
  mx[0] = x; my[0] = y;
  for (var k = 1; k <= H; k++) {
    if (k <= hold) a += tn * _TURN;
    if (th !== 0) {
      var r = a * Math.PI / 180, nx = x + Math.cos(r) * th * _STEP, ny = y + Math.sin(r) * th * _STEP;
      if (!_blockedT(S, nx, ny)) { x = nx; y = ny; }
    }
    mx[k] = x; my[k] = y;
  }
}

function _hitTick(bps, mx, my) {
  var best = 1e9;
  for (var j = 0; j < bps.length; j++) {
    var p = bps[j];
    for (var s = 0; s < p.len; s++) {
      if (!p.ok[s]) continue;
      var k = (s >> 1) + 1;
      if (k >= best) break;
      var dx = p.xs[s] - mx[k], dy = p.ys[s] - my[k];
      if (dx * dx + dy * dy < 361) { best = k; break; }
    }
  }
  return best;
}

// 敌车未来 100 个 tick 的位置预测：控制量持续不变（含转向）时按运动学外推，否则按平滑净速度直线外推
function _ePath(S, e) {
  var px = new Float64Array(101), py = new Float64Array(101);
  var x = e.x, y = e.y, a = e.angle;
  px[0] = x; py[0] = y;
  for (var k = 1; k <= 100; k++) {
    var nx, ny;
    if (e.kin) {
      a += e.tn * _TURN; var r = a * Math.PI / 180;
      nx = x + Math.cos(r) * e.sp / 60; ny = y + Math.sin(r) * e.sp / 60;
    } else { nx = x + e.vx / 60; ny = y + e.vy / 60; }
    if (!_blockedT(S, nx, ny)) { x = nx; y = ny; }
    px[k] = x; py[k] = y;
  }
  e.px = px; e.py = py;
}

// 在位姿 (px,py,ang) 开火，这一枪能否命中任一敌车且不会先打回自己
function _shotCheck(S, px, py, ang, ens) {
  if (!ens.length) return false;
  var r = ang * Math.PI / 180, dx = Math.cos(r), dy = Math.sin(r);
  var mxp = px + dx * 20, myp = py + dy * 20;
  if (mxp < 6 || myp < 6 || mxp > S.aw - 6 || myp > S.ah - 6) return false;
  if (_hitWall(S.W, mxp, myp, 8) >= 0) return false; // 炮口在墙里
  var b = { x: mxp, y: myp, dx: dx, dy: dy, n: 0 };
  var i, e;
  for (i = 0; i < ens.length; i++) { ens[i].p = false; ens[i].s = false; }
  for (var s = 0; s < _SHOTMAX; s++) {
    var kk = (s >> 1) + 1; if (kk > 100) kk = 100;
    for (i = 0; i < ens.length; i++) {
      e = ens[i];
      var ex = b.x - e.px[kk], ey = b.y - e.py[kk];
      if (ex * ex + ey * ey < 324) e.p = true;
      ex = b.x - e.x; ey = b.y - e.y;
      if (ex * ex + ey * ey < 324) e.s = true;
      if (e.p && (e.s || e.cons)) return true;
    }
    if (b.n >= 1) {
      var sx = b.x - px, sy = b.y - py;
      if (sx * sx + sy * sy < 361) return false; // 反弹后先打回自己
    }
    if (!_adv(S, b)) return false;
  }
  return false;
}

// 反弹扫描：从 (px,py) 以角度 ang 发射，静止目标 e 是否会在 ≤3 次反弹内被命中
// （模拟上限必须与 _shotCheck 相同，否则会出现「扫得到却打不出」的角度）
function _traceTo(S, px, py, ang, e) {
  var r = ang * Math.PI / 180, dx = Math.cos(r), dy = Math.sin(r);
  var b = { x: px + dx * 20, y: py + dy * 20, dx: dx, dy: dy, n: 0 };
  if (_hitWall(S.W, b.x, b.y, 8) >= 0) return false;
  for (var s = 0; s < _SHOTMAX; s++) {
    var ex = b.x - e.x, ey = b.y - e.y;
    if (ex * ex + ey * ey < 324) return true;
    if (b.n >= 1) { var sx = b.x - px, sy = b.y - py; if (sx * sx + sy * sy < 400) return false; }
    if (b.n > 3) return false;
    if (!_adv(S, b)) return false;
  }
  return false;
}
// 增量反弹扫描：每次调用扫 12 个角度（共 72 个），扫满一圈后给出「转角最小」的可命中角度
function _scanStep(S, me, e, T) {
  var sc = S.sc;
  if (!sc || sc.tgt !== e.id) sc = S.sc = { i: 0, best: null, bd: 1e9, tgt: e.id, res: null };
  for (var n = 0; n < 12; n++) {
    var a = sc.i * 5;
    var dd = Math.abs(angleDiff(me.angle, a));
    // 刚才「转到了却打不出」的角度在拉黑期内跳过
    if (!(S.badA === a && T < S.badUntil) && dd <= 120 && dd < sc.bd && _traceTo(S, me.x, me.y, a, e)) { sc.bd = dd; sc.best = a; }
    sc.i++;
    if (sc.i >= 72) { sc.res = sc.best; sc.i = 0; sc.best = null; sc.bd = 1e9; return true; }
  }
  return false;
}

function _freeRay(S, x, y, ang, maxL) {
  var r = ang * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  for (var l = 10; l <= maxL; l += 10) if (_blockedT(S, x + c * l, y + s * l)) return l - 10;
  return maxL;
}
function _detour(S, me, bear, T) {
  if (S.det && T < S.det.until) return S.det.a;
  if (_freeRay(S, me.x, me.y, bear, 90) >= 90) return bear;
  var offs = [30, -30, 60, -60, 90, -90, 135, -135, 180], best = bear, bs = -1e9;
  for (var i = 0; i < offs.length; i++) {
    var a = bear + offs[i];
    var sc = _freeRay(S, me.x, me.y, a, 200) - Math.abs(offs[i]) * 0.8;
    if (S.det && S.det.side === (offs[i] > 0 ? 1 : -1)) sc += 15;
    if (sc > bs) { bs = sc; best = a; S.det = { a: a, until: T + 1.0, side: offs[i] > 0 ? 1 : -1 }; }
  }
  return best;
}

function _lead(S, me, e) {
  var k = 0, tx = e.x, ty = e.y;
  for (var i = 0; i < 3; i++) {
    var d = Math.hypot(tx - me.x, ty - me.y);
    k = Math.min(100, Math.round(Math.max(0, d - 20) / 320 * 60));
    tx = e.px[k]; ty = e.py[k];
  }
  tx = Math.max(14, Math.min(S.aw - 14, tx)); ty = Math.max(14, Math.min(S.ah - 14, ty));
  if (_blockedT(S, tx, ty)) { tx = e.x; ty = e.y; }
  return { x: tx, y: ty, ang: Math.atan2(ty - me.y, tx - me.x) * 180 / Math.PI };
}

function init(info) { /* 状态全部放在 decide 的 state 里，每回合重置 */ }

function decide(obs, state) {
  try { return _decide(obs, state); }
  catch (err) { if (typeof log === 'function') log('err', String(err && err.message)); return _noop(); }
}

function _decide(obs, S) {
  var i, j, me = null, T = obs.time;
  for (i = 0; i < obs.tanks.length; i++) if (obs.tanks[i].me) { me = obs.tanks[i]; break; }
  if (!me || !me.alive || obs.phase !== 'playing') return _noop();
  if (!S.W) {
    S.aw = obs.arena.width; S.ah = obs.arena.height; S.W = _buildWalls(obs.walls || [], S.aw, S.ah);
    S.ev = {}; S.tick = 0; S.tgt = -1; S.tgtT = -9; S.quiet = -1; S.lastFire = -9; S.last = [0, 0];
    S.so = null; S.uUntil = 0; S.uStart = 0; S.uTurn = 1; S.hist = []; S.mv = 0; S.det = null; S.bAim = null; S.area = [];
    S.idle = 0; S.badA = null; S.badUntil = -9; S.bCdown = 0; S.bFail = 0;
  }
  S.tick++;
  var late = obs.time_left !== undefined && obs.time_left < 20;

  // ---- 敌车跟踪：平滑净速度（前后抖动时≈0）----
  var ens = [];
  for (i = 0; i < obs.tanks.length; i++) {
    var t = obs.tanks[i];
    if (t.me || !t.alive) continue;
    var tr = S.ev[t.id], ar = t.angle * Math.PI / 180, iv = t.speed || 0;
    var ivx = Math.cos(ar) * iv, ivy = Math.sin(ar) * iv;
    if (!tr) tr = S.ev[t.id] = { vx: 0, vy: 0, thr: t.throttle, thrT: T, trn: t.turn, trnT: T };
    else {
      tr.vx += 0.07 * (ivx - tr.vx); tr.vy += 0.07 * (ivy - tr.vy);
      if (tr.thr !== t.throttle) { tr.thr = t.throttle; tr.thrT = T; }
      if (tr.trn !== t.turn) { tr.trn = t.turn; tr.trnT = T; }
    }
    var d = Math.hypot(t.x - me.x, t.y - me.y);
    var moving = t.throttle !== 'stop' || t.turn !== 'none';
    var steady = moving && (T - Math.max(tr.thrT, tr.trnT)) > 0.3;
    var en0 = {
      id: t.id, x: t.x, y: t.y, angle: t.angle, vx: tr.vx, vy: tr.vy, d: d,
      los: !lineBlocked(me.x, me.y, t.x, t.y, 8),
      kin: steady, sp: iv, tn: t.turn === 'right' ? 1 : (t.turn === 'left' ? -1 : 0),
      cons: steady
    };
    _ePath(S, en0);
    ens.push(en0);
  }
  if (!ens.length) return _noop();

  // ---- 目标选择（带粘性，不每帧换）----
  var tgt = null, bestS = 1e9, cur = null;
  for (i = 0; i < ens.length; i++) {
    var en = ens[i]; en.sc = en.d + (en.los ? 0 : 350);
    if (en.id === S.tgt) cur = en;
    if (en.sc < bestS) { bestS = en.sc; tgt = en; }
  }
  if (cur && (T - S.tgtT < 2.0 || cur.sc <= bestS * 1.5 + 40)) tgt = cur;
  if (tgt.id !== S.tgt) { S.tgt = tgt.id; S.tgtT = T; }

  // ---- 射击候选敌车（最近 3 个）----
  var sens = [];
  var sorted = ens.slice().sort(function (a, b) { return a.d - b.d; });
  for (i = 0; i < sorted.length && sens.length < 3; i++) {
    if (sorted[i].d <= 700) sens.push({ x: sorted[i].x, y: sorted[i].y, px: sorted[i].px, py: sorted[i].py, cons: sorted[i].cons, p: false, s: false });
  }

  // ---- 卡住 / 原地兜圈检测 ----
  if (S.last[0] !== 0) S.mv++; else S.mv = 0;
  if (T >= S.uUntil) {
    if (S.tick % 5 === 0) { S.hist.push([me.x, me.y]); if (S.hist.length > 40) S.hist.shift(); }
    if (S.mv >= 50 && S.hist.length >= 10) {
      var h = S.hist[S.hist.length - 10];
      if (Math.hypot(me.x - h[0], me.y - h[1]) < 8) { S.uUntil = T + 0.9; S.uStart = T; S.uTurn = -S.uTurn; S.mv = 0; S.hist = []; S.det = null; }
    }
    if (S.tick % 30 === 0) {
      S.area.push([me.x, me.y]); if (S.area.length > 8) S.area.shift();
      if (S.area.length === 8 && !tgt.los && T - S.lastFire > 4) {
        var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        for (j = 0; j < 8; j++) { x0 = Math.min(x0, S.area[j][0]); x1 = Math.max(x1, S.area[j][0]); y0 = Math.min(y0, S.area[j][1]); y1 = Math.max(y1, S.area[j][1]); }
        if (Math.hypot(x1 - x0, y1 - y0) < 50) { S.uUntil = T + 1.2; S.uStart = T; S.uTurn = -S.uTurn; S.area = []; S.det = null; }
      }
    }
  }
  var unstick = T < S.uUntil;

  // ---- 模式与目标朝向 ----
  var mode, G = null, Hd = null, dmin = late ? 50 : 75;
  var lead = _lead(S, me, tgt);
  if (unstick) mode = 'unstick';
  else if (tgt.los) {
    S.bFail = 0; // 看得到目标：反弹失败计数清零
    var quietD = tgt.d <= 210;
    if (quietD) { if (S.quiet < 0) S.quiet = T; } else S.quiet = -1;
    var inSO = S.so && T < S.so.until;
    if (!inSO && quietD && S.quiet >= 0 && T - S.quiet > (late ? 0.8 : 1.6)) {
      S.so = { until: T + 2.5, side: 0, upd: -9, pt: null }; S.quiet = T; inSO = true;
    }
    if (inSO) {
      if (T - S.so.upd > 0.4) {
        var ar2 = tgt.angle * Math.PI / 180, cx = Math.cos(ar2), cy = Math.sin(ar2);
        var tail = [tgt.x - cx * 55, tgt.y - cy * 55], nose = [tgt.x + cx * 55, tgt.y + cy * 55];
        var okT = tail[0] > 20 && tail[0] < S.aw - 20 && tail[1] > 20 && tail[1] < S.ah - 20 && !lineBlocked(me.x, me.y, tail[0], tail[1], 10);
        var okN = nose[0] > 20 && nose[0] < S.aw - 20 && nose[1] > 20 && nose[1] < S.ah - 20 && !lineBlocked(me.x, me.y, nose[0], nose[1], 10);
        var dT = Math.hypot(tail[0] - me.x, tail[1] - me.y), dN = Math.hypot(nose[0] - me.x, nose[1] - me.y);
        var side = S.so.side;
        if (side === 0) side = (okT && (!okN || dN > dT * 0.6)) ? 1 : (okN ? -1 : 0);
        S.so.side = side; S.so.upd = T;
        S.so.pt = side === 1 ? tail : (side === -1 ? nose : null);
      }
      if (S.so.pt && Math.hypot(S.so.pt[0] - me.x, S.so.pt[1] - me.y) > 30) {
        mode = 'standoff'; G = S.so.pt; Hd = Math.atan2(G[1] - me.y, G[0] - me.x) * 180 / Math.PI;
      } else { mode = 'engage'; dmin = 45; Hd = lead.ang; }
    } else { mode = 'engage'; Hd = lead.ang; }
  } else {
    S.quiet = -1;
    // 反弹扫描（分摊到多个 tick）
    if (tgt.d <= 700) {
      var aimed = S.bAim && T < S.bAim.until && Math.abs(angleDiff(me.angle, S.bAim.a)) < 2.5;
      if (aimed) {
        // 已转到位：当前及相邻两个可到达朝向里有一个能打，就原地等冷却；都打不了说明这个角度无效，立刻放弃
        if (_shotCheck(S, me.x, me.y, me.angle, sens) || _shotCheck(S, me.x, me.y, me.angle - _TURN, sens) || _shotCheck(S, me.x, me.y, me.angle + _TURN, sens)) {
          if (S.tick % 6 === 0 && T - S.bAim.born < 3.0) S.bAim.until = T + 0.5;
        } else {
          S.badA = S.bAim.a; S.badUntil = T + 2.0; S.bFail++; S.bCdown = T + 1.5 * Math.min(4, S.bFail); S.bAim = null;
        }
      } else if (S.bAim && T < S.bAim.until) {
        // 还没转到位才按几何续期；单个角度从选定起最多停留 1.5 秒
        if (S.tick % 6 === 0 && T - S.bAim.born < 1.5 && _traceTo(S, me.x, me.y, S.bAim.a, tgt)) S.bAim.until = T + 0.5;
      }
      if (_scanStep(S, me, tgt, T)) {
        if (S.sc.res !== null && !(S.bAim && T < S.bAim.until) && T >= S.bCdown) S.bAim = { a: S.sc.res, until: T + 0.6, born: T };
        else if (S.sc.res === null && S.bAim && T >= S.bAim.until) S.bAim = null;
      }
    }
    if (S.bAim && T < S.bAim.until) { mode = 'bounce'; Hd = S.bAim.a; }
    else {
      mode = 'seek';
      var wp = null;
      try { wp = nextWaypoint(tgt.x, tgt.y, 3); } catch (e2) { wp = null; }
      if (wp && isFinite(wp[0]) && isFinite(wp[1])) { G = wp; Hd = Math.atan2(wp[1] - me.y, wp[0] - me.x) * 180 / Math.PI; }
      else {
        var bear = Math.atan2(tgt.y - me.y, tgt.x - me.x) * 180 / Math.PI;
        Hd = _detour(S, me, bear, T);
        var rr = Hd * Math.PI / 180; G = [me.x + Math.cos(rr) * 120, me.y + Math.sin(rr) * 120];
      }
    }
  }
  if (S.so && mode !== 'standoff' && mode !== 'engage') S.so = null;

  // ---- 寻路时原地发呆（不走也不转）超过 0.8 秒：视为被卡住，直接脱困 ----
  S.idle = (mode === 'seek' && S.last[0] === 0 && S.last[1] === 0) ? S.idle + 1 : 0;
  if (S.idle >= 50 && T >= S.uUntil) {
    S.uUntil = T + 0.9; S.uStart = T; S.uTurn = -S.uTurn; S.idle = 0; S.hist = []; S.det = null; mode = 'unstick';
  }

  // ---- 来弹（含自己的反弹弹）逐颗按真实轨迹模拟 1.5s ----
  var HZ = 90, bl = [];
  for (i = 0; i < obs.bullets.length; i++) {
    var ob = obs.bullets[i], bd2 = Math.hypot(ob.x - me.x, ob.y - me.y);
    if (bd2 < 1000) bl.push([bd2, ob]);
  }
  bl.sort(function (a, b) { return a[0] - b[0]; });
  var bps = [];
  for (i = 0; i < bl.length && i < 6; i++) bps.push(_bulletPath(S, bl[i][1], HZ, obs.me));

  // ---- 评估 9 个动作：安全 → 开火复核 → 朝向/推进 ----
  var K = 6, mx = new Float64Array(HZ + 1), my = new Float64Array(HZ + 1);
  var best = null, bestSc = -1e18, bestPose = null, shotCache = {};
  for (i = 0; i < _ACTS.length; i++) {
    var th = _ACTS[i][0], tn = _ACTS[i][1];
    _myTraj(S, me, th, tn, HZ, 40, mx, my);
    var a1 = me.angle + tn * _TURN, aK = me.angle + tn * _TURN * K;
    var hit = _hitTick(bps, mx, my), sc = 0;
    if (hit < 1e9) sc -= hit <= 60 ? 1000 + (60 - hit) * 3 : 350;
    if (me.canFire) {
      // 同一转向下前进/倒车只差 1.8px，射击复核按转向分组（停车位姿）算一次，最终动作再精确复核
      var sk = shotCache[tn];
      if (sk === undefined) {
        sk = shotCache[tn] = _shotCheck(S, me.x, me.y, a1, sens);
      }
      if (sk) sc += 300;
    }
    if (mode === 'unstick') {
      var ph1 = (T - S.uStart) < (S.uUntil - S.uStart) * 0.5;
      if ((ph1 && th === -1) || (!ph1 && th === 1)) sc += 40;
      if (tn === S.uTurn) sc += 10;
    } else {
      var e1 = Math.abs(angleDiff(a1, Hd)), eK = Math.abs(angleDiff(aK, Hd));
      sc -= 3 * e1 + eK;
      if (th !== 0 && e1 > 70) sc -= 15;
      if (mode === 'engage') {
        var d0 = Math.max(tgt.d, dmin), dK = Math.max(Math.hypot(mx[K] - tgt.x, my[K] - tgt.y), dmin);
        sc += 2 * (d0 - dK);
      } else if (mode === 'bounce') {
        if (th === 0) sc += 6;
      } else if (G) {
        sc += 2 * (Math.hypot(me.x - G[0], me.y - G[1]) - Math.hypot(mx[K] - G[0], my[K] - G[1]));
      }
    }
    if (th !== 0) { sc += 2; if (mx[1] === me.x && my[1] === me.y) sc -= 8; }
    if (th === S.last[0] && tn === S.last[1]) sc += 4;
    if (sc > bestSc) { bestSc = sc; best = _ACTS[i]; bestPose = [mx[1], my[1], a1]; }
  }

  var fire = !!(me.canFire && _shotCheck(S, bestPose[0], bestPose[1], bestPose[2], sens));
  if (fire) {
    S.lastFire = T; S.quiet = -1;
    if (S.so) S.so.until = Math.min(S.so.until, T + 0.3);
    if (mode === 'bounce') S.bFail = 0;
  }
  S.last = [best[0], best[1]];
  return { up: best[0] === 1, down: best[0] === -1, left: best[1] === -1, right: best[1] === 1, fire: fire };
}