/* deepseek 坦克策略
 *
 * 1) 怎样识别一次可命中的直射：
 *    先按本 tick 的「转向 + 前进/倒车」算出开火瞬间的真实炮口位姿（引擎是先移动后开火），
 *    再解一个飞行时间方程：|目标(t) - 炮口| = 弹速 × t。目标速度(≤110)远小于弹速(320)，
 *    这个函数严格单调，二分十几次就能解出“按敌车当前真实速度，子弹正好在 t 时刻到达它”的
 *    那个角度 —— 这就是提前量，不再靠估系数。解出来之后再用解析弹道推演复核一遍，并且要求
 *    弹道与车心的最近距离还留着 5px 余量：贴边擦弹在实战里会被墙角、车体先后顺序吃掉。
 *    敌车的速度不是读 obs.speed（那个字段并不可靠），而是用逐 tick 位置差分估出来的。
 *
 * 2) 近距离对峙怎样打破：
 *    ≤近距且有视线时，只要炮管误差进入命中容差就立刻开火，不数子弹、不等上一颗落地；
 *    炮口已经压在射机上时不再前后移动（移动会让开火瞬间的炮口偏出，等于自己把射机拖没）；
 *    连续约 0.25s 压着射机却打不出确认弹道，就逐步放宽命中余量强行开火，避免原地僵持；
 *    若连续 2.5s 近距有视线却没有任何有效射击，则绕向敌车侧后方强制换角度/换位。
 *
 * 3) 没有射机时怎样换位：
 *    直射被墙挡住时，对每一面可能用得上的墙解析求“一次反弹的提前量”：把敌车未来位置镜像过
 *    反射面，连线的交点就是反弹点，光程对飞行时间再做一次二分，所以反弹射机同样带提前量，
 *    而不是盲扫角度。有解就转到反射角打；没有就用 nextWaypoint 沿导航网格接近，导航点过期
 *    或返回 null 时退回直接朝敌车方向行驶；来弹按实际反弹轨迹推演 1.1s，选出代价最小的动作
 *    后再用该动作的炮口位姿复核开火；位置长时间不动就倒车并朝开阔侧转向脱困。
 *
 * 另外：墙是 8px 厚的矩形，子弹是半径 4 的圆。子弹贴着墙“端角”掠过时引擎会判撞角，
 * 纯点弹道会误判成畅通，所以推演里对墙端点做了 8.6px 的擦角剔除 —— 这是之前大量
 * “看着对准却打空”的真正原因。
 */

var D2R = Math.PI / 180;
// 开火所需的命中余量（px）。长时间压着射机却打不出确认弹道时会自动放宽，
// 避免“对准了却一直不开火”的对峙僵局。
var NEED = 5;
var R2D = 180 / Math.PI;

function init(info) {
  // 每回合 state 由引擎重置；这里不依赖任何跨回合数据
}

function decide(obs, state) {
  var idle = { up: false, down: false, left: false, right: false, fire: false };
  if (!obs || obs.phase !== 'playing' || !state) return idle;
  var list = obs.tanks;
  if (!list || !list.length) return idle;
  var me = null;
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (t && (t.me || t.id === obs.me)) { me = t; break; }
  }
  if (!me || !me.alive) return idle;
  try {
    return think(obs, state, me);
  } catch (err) {
    log('err', err && err.message ? err.message : String(err));
    return idle;
  }
}

/* ===================== 主流程 ===================== */

function think(obs, state, me) {
  var C = prep(obs);
  state.tick = (state.tick || 0) + 1;
  if (!state.ev) state.ev = {};

  var arr = obs.tanks;
  var enemies = [];
  for (var i = 0; i < arr.length; i++) {
    var e = arr[i];
    if (!e || !e.alive) continue;
    if (e.me || e.id === obs.me) continue;
    var a = e.angle * D2R;
    e.hx = Math.cos(a);
    e.hy = Math.sin(a);
    // obs 里的 speed 并不总是真实速度，直接用位置差分估：
    // 每 tick 位移 × 60 得到 px/s，再做个 0.5 的平滑，避免单帧抖动带着炮管乱摆。
    var last = state.pp && state.pp[e.id];
    var mvx = 0, mvy = 0;
    if (last) {
      mvx = (e.x - last[0]) * 60;
      mvy = (e.y - last[1]) * 60;
      if (mvx * mvx + mvy * mvy > 320 * 320) { mvx = last[2] || 0; mvy = last[3] || 0; }
    }
    if (!state.pp) state.pp = {};
    state.pp[e.id] = [e.x, e.y, mvx, mvy];
    e.wvx = last && last[2] !== undefined ? last[2] * 0.5 + mvx * 0.5 : mvx;
    e.wvy = last && last[3] !== undefined ? last[3] * 0.5 + mvy * 0.5 : mvy;
    e.sv = e.wvx * e.hx + e.wvy * e.hy;
    enemies.push(e);
  }
  if (!enemies.length) return { up: false, down: false, left: false, right: false, fire: false };

  // 目标选择（带粘滞）
  var target = pickTarget(C, state, me, enemies);

  // 瞄准信息：炮口位置、距离、直射视线、提前量点
  var aim = aimInfo(C, state, me, target);
  // 炮口贴墙时短暂强制换位，避免“转过去就打墙 -> 转回来又能瞄”的来回抽搐
  if (aim.mz) state.navHold = state.tick + 16;
  if (state.tick < (state.navHold || 0)) aim.los = false;

  NEED = (state.holdT || 0) > 15 ? 2 : 5;

  // 射击解算：每 3 tick 或目标明显移动时重算，避免每帧抖动
  var solAge = state.tick - (state.solTick || -99);
  var solMove = state.solX === undefined ||
    len(target.x - state.solX, target.y - state.solY) > 18;
  if (solAge >= 3 || solMove || !state.sol) {
    state.sol = solveShot(C, state, me, enemies, target);
    state.solTick = state.tick;
    state.solX = target.x;
    state.solY = target.y;
  }

  // 场上子弹未来 1.1s 的反弹轨迹
  var paths = buildBulletPaths(C, obs.bullets, 1.1);
  var threat = scanThreat(C, paths, me);

  // 近距离对峙计时：有视线且很近，却长时间没有有效射击，就要换角度
  if (aim.los && aim.d < 240) state.closeT = (state.closeT || 0) + 1;
  else state.closeT = 0;

  // 选择动作
  var act = chooseAction(C, state, me, target, aim, enemies, paths, threat, obs);

  // 用该动作执行完后的炮口位姿决定是否开火
  var pose = postPose(C, me, act);
  var fire = fireDecision(C, state, pose, target, enemies);

  // 记“压着射机却没打出去”的时长：超过 0.25s 就把命中余量放宽
  var aimedNow = aim.los && aim.d < 210 && Math.abs(diffDeg(me.angle, bear(me.x, me.y, target.x, target.y))) < 14;
  if (!fire && aimedNow) state.holdT = (state.holdT || 0) + 1;
  else state.holdT = 0;

  if (fire) {
    state.lastFireTick = state.tick;
    state.holdFwd = state.tick + 21;
    state.fireStreak = (state.fireStreak || 0) + 1;
  } else {
    state.fireStreak = 0;
  }

  return {
    up: act.thr > 0,
    down: act.thr < 0,
    left: act.turn < 0,
    right: act.turn > 0,
    fire: fire
  };
}

/* ===================== 常量与地图 ===================== */

function prep(obs) {
  var c = obs.constants || {};
  var tk = c.TANK || {};
  var bl = c.BULLET || {};
  var ar = obs.arena || c.ARENA || {};
  var C = {
    W: ar.width || 1280,
    H: ar.height || 800,
    R: tk.radius || 14,
    SPD: tk.speed || 110,
    TURN: tk.turnSpeed || 150,
    CD: tk.fireCooldown || 0.5,
    NOSE: tk.muzzleOffset || 20,
    BS: bl.speed || 320,
    BR: bl.radius || 4,
    MAXB: bl.maxBounces || 5,
    WH: (c.WALL_THICKNESS || 8) / 2,
    DT: 1 / 60,
    SANG: (tk.turnSpeed || 150) / 60,
    SPX: (tk.speed || 110) / 60,
    HIT: (tk.radius || 14) + (bl.radius || 4),
    vw: [],
    hw: [],
    ow: [],
    faces: []
  };
  var ws = obs.walls || [];
  for (var i = 0; i < ws.length; i++) {
    var w = ws[i];
    if (!w || w.length < 4) continue;
    var x1 = w[0], y1 = w[1], x2 = w[2], y2 = w[3];
    if (x1 === x2) C.vw.push([x1, y1 < y2 ? y1 : y2, y1 < y2 ? y2 : y1]);
    else if (y1 === y2) C.hw.push([y1, x1 < x2 ? x1 : x2, x1 < x2 ? x2 : x1]);
    else C.ow.push([x1, y1, x2, y2]);
  }
  // 子弹是“弹心”在离墙心 8px 处反弹（墙半厚 4 + 弹半径 4），
  // 所以可用的反射面是墙心两侧各偏移 8px 的那两个平面。
  C.ep = [];
  for (var e1 = 0; e1 < ws.length; e1++) {
    var ww = ws[e1];
    if (!ww || ww.length < 4) continue;
    C.ep.push([ww[0], ww[1]], [ww[0], ww[2]], [ww[2], ww[1]], [ww[2], ww[2]]);
  }
  var off = C.WH + C.BR;
  for (var k = 0; k < C.vw.length; k++) {
    var wv = C.vw[k], lo = wv[1], hi = wv[2];
    C.faces.push({ v: 1, c: wv[0] - off, wc: wv[0], lo: lo, hi: hi });
    C.faces.push({ v: 1, c: wv[0] + off, wc: wv[0], lo: lo, hi: hi });
  }
  for (var m = 0; m < C.hw.length; m++) {
    var hw = C.hw[m], a0 = hw[1], a1 = hw[2];
    C.faces.push({ v: 0, c: hw[0] - off, wc: hw[0], lo: a0, hi: a1 });
    C.faces.push({ v: 0, c: hw[0] + off, wc: hw[0], lo: a0, hi: a1 });
  }
  return C;
}

function circleHits(C, x, y, r) {
  var lim = r + C.WH;
  var lim2 = lim * lim;
  var i, w, dx, dy;
  for (i = 0; i < C.vw.length; i++) {
    w = C.vw[i];
    dx = x - w[0];
    if (dx > lim || dx < -lim) continue;
    if (y >= w[1] && y <= w[2]) {
      if (dx < lim && dx > -lim) return true;
      continue;
    }
    dy = y < w[1] ? w[1] - y : y - w[2];
    if (dx * dx + dy * dy < lim2) return true;
  }
  for (i = 0; i < C.hw.length; i++) {
    w = C.hw[i];
    dy = y - w[0];
    if (dy > lim || dy < -lim) continue;
    if (x >= w[1] && x <= w[2]) {
      if (dy < lim && dy > -lim) return true;
      continue;
    }
    dx = x < w[1] ? w[1] - x : x - w[2];
    if (dx * dx + dy * dy < lim2) return true;
  }
  for (i = 0; i < C.ow.length; i++) {
    w = C.ow[i];
    if (segDist2(x, y, w[0], w[1], w[2], w[3]) < lim2) return true;
  }
  return false;
}

function segDist2(px, py, x1, y1, x2, y2) {
  var dx = x2 - x1, dy = y2 - y1;
  var len2 = dx * dx + dy * dy;
  var t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  var ax = px - (x1 + dx * t), ay = py - (y1 + dy * t);
  return ax * ax + ay * ay;
}

/* 坦克移动：与引擎一致，按 ≤4px 子步、x/y 分轴贴墙滑 */
function moveTank(C, x, y, angRad, dist) {
  if (!dist) return [x, y];
  var steps = Math.ceil(Math.abs(dist) / 4);
  if (steps < 1) steps = 1;
  var sd = dist / steps;
  var ux = Math.cos(angRad), uy = Math.sin(angRad);
  for (var i = 0; i < steps; i++) {
    var nx = x + ux * sd;
    if (!circleHits(C, nx, y, C.R)) x = nx;
    var ny = y + uy * sd;
    if (!circleHits(C, x, ny, C.R)) y = ny;
  }
  return [x, y];
}

/* 射线与墙（轴对齐线段）最近交点，返回时间（秒） */
function rayWall(C, x, y, vx, vy, maxT) {
  // 引擎在“弹心离墙 8px（墙半厚 4 + 弹半径 4）”处反弹，这里同样按偏移面求交，
  // 否则每次反弹都多飞 8px，多段跳弹的预测会整体跑偏。
  var best = maxT, axis = 0, off = C.BR + 4;
  var i, w, t, c, plane;
  if (vx > 1e-6 || vx < -1e-6) {
    for (i = 0; i < C.vw.length; i++) {
      w = C.vw[i];
      plane = vx > 0 ? w[0] - off : w[0] + off;
      t = (plane - x) / vx;
      if (t <= 1e-5 || t >= best) continue;
      c = y + vy * t;
      if (c < w[1] - off || c > w[2] + off) continue;
      best = t;
      axis = 1;
    }
  }
  if (vy > 1e-6 || vy < -1e-6) {
    for (i = 0; i < C.hw.length; i++) {
      w = C.hw[i];
      plane = vy > 0 ? w[0] - off : w[0] + off;
      t = (plane - y) / vy;
      if (t <= 1e-5 || t >= best) continue;
      c = x + vx * t;
      if (c < w[1] - off || c > w[2] + off) continue;
      best = t;
      axis = 2;
    }
  }
  return axis ? { t: best, axis: axis } : null;
}

/* ===================== 目标与瞄准 ===================== */

function pickTarget(C, state, me, enemies) {
  var mx = me.x + Math.cos(me.angle * D2R) * C.NOSE;
  var my = me.y + Math.sin(me.angle * D2R) * C.NOSE;
  var best = null, bestScore = -1e9;
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i];
    var d = len(e.x - mx, e.y - my);
    var los = !lineBlocked(mx, my, e.x, e.y, 3.5);
    var s = -d;
    if (los) s += 260;
    if (los && d < 230) s += 90;
    if (!e.canFire && los) s += 40;
    if (state.tgtId === e.id) s += 90;
    if (s > bestScore) { bestScore = s; best = e; }
  }
  if (!best) best = enemies[0];
  if (best.id !== state.tgtId) {
    state.tgtId = best.id;
    state.tgtSince = state.tick;
  }
  return best;
}

function aimInfo(C, state, me, e) {
  var a = me.angle * D2R;
  var mx = me.x + Math.cos(a) * C.NOSE;
  var my = me.y + Math.sin(a) * C.NOSE;
  var d = len(e.x - mx, e.y - my);
  var los = !lineBlocked(mx, my, e.x, e.y, 3.5);
  // 炮口已经埋进墙里：这一枪要么立刻反弹，要么根本出不去，按“没有视线”处理
  var mz = circleHits(C, mx, my, C.BR + 1);
  if (mz) los = false;
  var ax = e.x, ay = e.y;
  // 提前量只取“垂直于视线”的速度分量：正对/背对的移动不改变炮管角度，
  // 这样敌车前后抖动时炮管不会来回翻，交叉通过时又能提前压到落点。
  var spd2 = (e.wvx || 0) * (e.wvx || 0) + (e.wvy || 0) * (e.wvy || 0);
  if (d > 80 && spd2 > 900) {
    var ux = (e.x - mx) / d, uy = (e.y - my) / d;
    var lvx = e.wvx || 0, lvy = e.wvy || 0;
    var along = lvx * ux + lvy * uy;
    var pvx = lvx - along * ux, pvy = lvy - along * uy;
    var t = d / C.BS;
    ax = e.x + pvx * t * 0.9;
    ay = e.y + pvy * t * 0.9;
    var lx = ax - e.x, ly = ay - e.y;
    var ld = len(lx, ly);
    if (ld > 50) {
      ax = e.x + lx / ld * 50;
      ay = e.y + ly / ld * 50;
    }
  }
  return {
    mx: mx, my: my, d: d, los: los, mz: mz, ax: ax, ay: ay,
    ang: Math.atan2(ay - my, ax - mx) * R2D
  };
}

/* 一次反弹瞄准：把敌车按墙面镜像，检查镜面直线是否合法 */
function bounceAim(C, state, me, e) {
  var cache = state.bc;
  if (cache && cache.id === e.id && state.tick - cache.tick < 8 &&
      Math.abs(cache.ex - e.x) < 16 && Math.abs(cache.ey - e.y) < 16) {
    return cache.ang === null ? null : cache;
  }
  var a = me.angle * D2R;
  var mx = me.x + Math.cos(a) * C.NOSE;
  var my = me.y + Math.sin(a) * C.NOSE;
  var mxAng = me.angle;
  var cands = [];
  var i, w, rx, ry, t, iy, ix, ang;

  for (i = 0; i < C.vw.length; i++) {
    w = C.vw[i];
    rx = 2 * w[0] - e.x;
    ry = e.y;
    if (Math.abs(rx - mx) < 1e-3) continue;
    t = (w[0] - mx) / (rx - mx);
    if (t <= 0.06 || t >= 0.94) continue;
    iy = my + (ry - my) * t;
    if (iy < w[1] + 3 || iy > w[2] - 3) continue;
    ang = Math.atan2(ry - my, rx - mx) * R2D;
    cands.push({ ang: ang, ix: w[0], iy: iy, err: Math.abs(diffDeg(mxAng, ang)) });
  }
  for (i = 0; i < C.hw.length; i++) {
    w = C.hw[i];
    rx = e.x;
    ry = 2 * w[0] - e.y;
    if (Math.abs(ry - my) < 1e-3) continue;
    t = (w[0] - my) / (ry - my);
    if (t <= 0.06 || t >= 0.94) continue;
    ix = mx + (rx - mx) * t;
    if (ix < w[1] + 3 || ix > w[2] - 3) continue;
    ang = Math.atan2(ry - my, rx - mx) * R2D;
    cands.push({ ang: ang, ix: ix, iy: w[0], err: Math.abs(diffDeg(mxAng, ang)) });
  }
  cands.sort(function (p, q) { return p.err - q.err; });

  var best = null;
  var check = cands.length < 6 ? cands.length : 6;
  for (var j = 0; j < check; j++) {
    var c = cands[j];
    if (c.err > 78) break;
    if (lineBlocked(mx, my, c.ix, c.iy, 3.2)) continue;
    if (lineBlocked(c.ix, c.iy, e.x, e.y, 3.2)) continue;
    var r = trace(C, mx, my, c.ang, [e], me.x, me.y, 2.0, 2);
    var h = r.hits[e.id];
    if (h && h.cnt > 0 && !r.selfHit) { best = c; break; }
  }
  state.bc = {
    id: e.id, ex: e.x, ey: e.y, tick: state.tick,
    ang: best ? best.ang : null,
    ix: best ? best.ix : 0, iy: best ? best.iy : 0
  };
  return best;
}

function getWaypoint(C, state, x, y) {
  var w = state.wp;
  if (w && state.tick - w.t < 8 && Math.abs(w.tx - x) < 14 && Math.abs(w.ty - y) < 14) {
    return w.p;
  }
  var p = null;
  try { p = nextWaypoint(x, y, 3); } catch (err) { p = null; }
  if (!p || p.length < 2 || !isFinite(p[0]) || !isFinite(p[1])) p = null;
  state.wp = { tx: x, ty: y, t: state.tick, p: p };
  return p;
}

/* ===================== 动作 ===================== */

function pickTurn(C, curAng, desired) {
  var e0 = Math.abs(diffDeg(curAng, desired));
  if (e0 <= C.SANG * 0.55) return 0;
  var eL = Math.abs(diffDeg(curAng - C.SANG, desired));
  var eR = Math.abs(diffDeg(curAng + C.SANG, desired));
  if (eL < eR - 1e-6) return -1;
  if (eR < eL - 1e-6) return 1;
  // 正好 180° 时两向一样远：固定选一边，避免原地不动
  return 1;
}

function postPose(C, me, act) {
  var rad = (me.angle + act.turn * C.SANG) * D2R;
  var x = me.x, y = me.y;
  if (act.thr) {
    var p = moveTank(C, x, y, rad, act.thr > 0 ? C.SPX : -C.SPX);
    x = p[0];
    y = p[1];
  }
  return {
    x: x, y: y,
    ang: norm360(me.angle + act.turn * C.SANG),
    mx: x + Math.cos(rad) * C.NOSE,
    my: y + Math.sin(rad) * C.NOSE
  };
}

function baseAction(C, state, me, e, aim, obs) {
  var desired = aim.ang;
  var nav = false;
  var thr = 0;
  var lowTime = obs.time_left !== undefined && obs.time_left !== null && obs.time_left < 12;

  var preAim = false;
  var sol = state.sol;
  if (sol) {
    // 已经解出一条能命中的弹道：先把炮口摆过去，别去绕路
    desired = sol.ang;
  } else if (!aim.los) {
    var holdNav = state.tick < (state.navHold || 0);
    var bc = (aim.mz || holdNav) ? null : bounceAim(C, state, me, e);
    if (bc) {
      desired = bc.ang;
    } else {
      // 近距但没有视线：八成是隔着一道墙/门口。先把炮口压到敌人方位再探头，
      // 否则露头的瞬间车身侧对敌人，等于把先手白送。
      var canPre = aim.d < 430 && !aim.mz && !holdNav && state.tick > (state.preCool || 0);
      state.preT = canPre ? (state.preT || 0) + 1 : 0;
      if (canPre && state.preT < 100) {
        desired = bear(me.x, me.y, aim.ax, aim.ay);
        preAim = true;
      } else {
        if (state.preT >= 100) { state.preCool = state.tick + 70; state.preT = 0; }
        var wp = getWaypoint(C, state, e.x, e.y);
        if (wp) desired = bear(me.x, me.y, wp[0], wp[1]);
        else desired = bear(me.x, me.y, e.x, e.y);
        nav = true;
      }
    }
  }

  // 对峙换位：绕到敌车侧后方
  if (state.flankUntil && state.tick < state.flankUntil) {
    var fg = state.flankGoal;
    if (fg) {
      var wp2 = getWaypoint(C, state, fg.x, fg.y);
      if (wp2) desired = bear(me.x, me.y, wp2[0], wp2[1]);
      nav = true;
    }
  }

  if (nav) desired = avoidDir(C, me, desired);
  var err = diffDeg(me.angle, desired);
  var turn = pickTurn(C, me.angle, desired);

  if (nav) {
    thr = 1;
    if (Math.abs(err) > 125) thr = 0;
  } else if (sol) {
    var sd = aim.d;
    if (Math.abs(err) > 20) thr = 0;
    else if (Math.abs(err) < 8 && sd < 150) thr = 0;
    else if (sd > 130) thr = 1;
    else if (sd < 65) thr = -1;
    else thr = e.canFire ? 0 : 1;
    if (thr > 0 && circleHits(C, me.x + Math.cos(me.angle * D2R) * 30,
        me.y + Math.sin(me.angle * D2R) * 30, C.BR + 1)) thr = 0;
  } else if (preAim) {
    // 预瞄：车头对着敌人方位，只有在正前方没墙时才往前蹭
    var noseX = me.x + Math.cos(me.angle * D2R) * 32;
    var noseY = me.y + Math.sin(me.angle * D2R) * 32;
    var clearAhead = !circleHits(C, noseX, noseY, C.BR + 1);
    thr = clearAhead && Math.abs(err) < 20 ? 1 : 0;
    if (Math.abs(err) > 100) thr = 0;
  } else if (!aim.los) {
    thr = 1;
    if (Math.abs(err) > 105) thr = 0;
  } else {
    var d = len(e.x - me.x, e.y - me.y);
    var maxD = lowTime ? 110 : 135;
    var minD = lowTime ? 50 : 65;
    if (d > maxD) thr = 1;
    else if (d < minD) thr = -1;
    else thr = e.canFire ? 0 : 1;
    if (Math.abs(err) > 110) thr = thr > 0 ? 0 : thr;
    // 对准了却很久没打出有效射击：不要站着耗，往前压一点换位
    if (thr === 0 && state.tick - (state.lastFireTick || 0) > 50) thr = 1;
  }

  return { turn: turn, thr: thr };
}

function chooseAction(C, state, me, target, aim, enemies, paths, threat, obs) {
  var act = baseAction(C, state, me, target, aim, obs);
  // 刚开过火：0.35s 内不再沿炮口方向往前压，否则等于自己开进这颗子弹的返程里
  if (state.tick < (state.holdFwd || 0) && act.thr > 0) act = { turn: act.turn, thr: 0 };

  // 卡住检测
  if (state.px !== undefined) {
    var moved = len(me.x - state.px, me.y - state.py);
    if (act.thr !== 0 && moved < 0.4) state.still = (state.still || 0) + 1;
    else state.still = 0;
  }
  state.px = me.x;
  state.py = me.y;
  if ((state.still || 0) > 26) {
    state.still = 0;
    state.unstick = 24;
    state.unstickTurn = openTurn(C, me);
  }

  // 对峙：近距有视线却长时间打不出有效射击 → 换位
  var sinceFire = state.tick - (state.lastFireTick || 0);
  if ((state.closeT || 0) > 150 && sinceFire > 150 &&
      state.tick - (state.lastFlank || -999) > 240) {
    var fx = target.x - target.hx * 120;
    var fy = target.y - target.hy * 120;
    fx = clamp(fx, 40, C.W - 40);
    fy = clamp(fy, 40, C.H - 40);
    state.flankUntil = state.tick + 80;
    state.flankGoal = { x: fx, y: fy };
    state.lastFlank = state.tick;
  }

  // 无来弹威胁时直接采用基础动作（省算力，也避免无谓抖动）
  if (threat.eta > 1.05) {
    if (state.unstick > 0) {
      state.unstick--;
      return { turn: state.unstickTurn, thr: -1 };
    }
    return act;
  }

  // 这一发能赶在来弹命中之前打死对手，就别躲了，先手更值（同归于尽也比被打死好）
  var nowPose = postPose(C, me, act);
  var nowShot = shotInfo(C, nowPose, target, enemies);
  if (nowShot && nowShot.t <= threat.eta + 0.06) return act;
  // 来弹已经近到躲不开（<0.38s 只能移动约 40px），继续原来的动作，把开火权交给射机判定
  if (threat.eta < 0.38) return act;

  var ev = evadeAction(C, state, me, threat, paths);
  if (state.unstick > 0) {
    state.unstick--;
    return { turn: state.unstickTurn, thr: -1 };
  }
  if (!ev) return act;
  state.dodgeTurn = ev.turn;
  state.dodgeTick = state.tick;
  return ev;
}

function openTurn(C, me) {
  var a = me.angle * D2R;
  var lx = me.x + Math.cos(a - 1.2) * 30;
  var ly = me.y + Math.sin(a - 1.2) * 30;
  var rx = me.x + Math.cos(a + 1.2) * 30;
  var ry = me.y + Math.sin(a + 1.2) * 30;
  var lo = circleHits(C, lx, ly, C.R + 2);
  var ro = circleHits(C, rx, ry, C.R + 2);
  if (lo && !ro) return 1;
  if (ro && !lo) return -1;
  return 1;
}

/* 某一动作在未来 0.6s 内的来弹危险分 */
function dangerScore(C, me, act, paths, horizon) {
  var x = me.x, y = me.y, ang = me.angle;
  var risk = 0, minD = 1e9;
  for (var k = 1; k <= 57; k++) {
    var t = k * C.DT;
    if (t > horizon) break;
    ang = norm360(ang + act.turn * C.SANG);
    var rad = ang * D2R;
    if (act.thr) {
      var p = moveTank(C, x, y, rad, act.thr > 0 ? C.SPX : -C.SPX);
      x = p[0];
      y = p[1];
    }
    for (var i = 0; i < paths.length; i++) {
      var bp = pathPos(paths[i].segs, t);
      if (!bp) continue;
      var dx = x - bp[0], dy = y - bp[1];
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < minD) minD = d;
      if (d < 26) risk += (26 - d) * (1.15 - t);
    }
  }
  return { risk: risk, minD: minD };
}

/* 沿 angDeg 前进 42px 是否放得下整辆车 */
function pathClear(C, x, y, angDeg, r) {
  var rad = angDeg * D2R;
  var ux = Math.cos(rad), uy = Math.sin(rad);
  for (var d = 6; d <= 42; d += 6) {
    if (circleHits(C, x + ux * d, y + uy * d, r)) return false;
  }
  return true;
}

/* 导航时贴墙绕行：正前方不可走就左右找最近的可走方向 */
function avoidDir(C, me, desired) {
  var r = C.R + 4;
  if (pathClear(C, me.x, me.y, desired, r)) return desired;
  for (var k = 1; k <= 5; k++) {
    var off = k * 20;
    var a = desired - off, b = desired + off;
    var ca = pathClear(C, me.x, me.y, a, r);
    var cb = pathClear(C, me.x, me.y, b, r);
    if (ca && !cb) return a;
    if (cb && !ca) return b;
    if (ca && cb) {
      return Math.abs(diffDeg(me.angle, a)) <= Math.abs(diffDeg(me.angle, b)) ? a : b;
    }
  }
  return desired;
}

/* ===================== 子弹轨迹 ===================== */

function buildBulletPaths(C, list, horizon) {
  var out = [];
  if (!list || !list.length) return out;
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    if (!b) continue;
    var vx = b.vx, vy = b.vy;
    var sp = Math.sqrt(vx * vx + vy * vy);
    if (sp < 1) continue;
    var x = b.x, y = b.y, t = 0;
    var left = b.bounces_left === undefined ? C.MAXB : b.bounces_left;
    var segs = [];
    for (var g = 0; g < 10; g++) {
      if (t >= horizon - 1e-4) break;
      var w = rayWall(C, x, y, vx, vy, horizon - t);
      var seg = w ? w.t : horizon - t;
      if (seg > 1e-6) segs.push({ t0: t, x0: x, y0: y, vx: vx, vy: vy, t1: t + seg });
      if (!w) break;
      t += seg;
      x += vx * seg;
      y += vy * seg;
      if (left <= 0) break;
      left--;
      if (w.axis === 1) vx = -vx;
      else if (w.axis === 2) vy = -vy;
      else { vx = -vx; vy = -vy; }
    }
    if (segs.length) out.push({ segs: segs, owner: b.owner });
  }
  return out;
}

function pathPos(segs, t) {
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (t <= s.t1) {
      var dt = t - s.t0;
      if (dt < 0) dt = 0;
      return [s.x0 + s.vx * dt, s.y0 + s.vy * dt];
    }
  }
  var last = segs[segs.length - 1];
  return [last.x0 + last.vx * (last.t1 - last.t0), last.y0 + last.vy * (last.t1 - last.t0)];
}

function scanThreat(C, paths, me) {
  var eta = 9, minD = 1e9, vx = 1, vy = 0;
  if (!paths.length) return { eta: 9, minD: 1e9, horizon: 1.1, vx: 1, vy: 0 };
  for (var i = 0; i < paths.length; i++) {
    var segs = paths[i].segs;
    for (var t = 0; t <= 1.0; t += C.DT) {
      var p = pathAt(segs, t);
      if (!p) continue;
      var dx = p[0] - me.x, dy = p[1] - me.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < minD) minD = d;
      if (d < 20.5 && t > 0.04 && t < eta) { eta = t; vx = p[2]; vy = p[3]; }
    }
  }
  return { eta: eta, minD: minD, horizon: 1.1, vx: vx, vy: vy };
}

function pathAt(segs, t) {
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (t <= s.t1) {
      var dt = t - s.t0;
      if (dt < 0) dt = 0;
      return [s.x0 + s.vx * dt, s.y0 + s.vy * dt, s.vx, s.vy];
    }
  }
  var last = segs[segs.length - 1];
  if (!last) return null;
  return [last.x0 + last.vx * (last.t1 - last.t0),
    last.y0 + last.vy * (last.t1 - last.t0), last.vx, last.vy];
}

/* 躲弹：子弹比车快得多，唯一有效的是“垂直于弹道”的横移。
 * 在两个垂直方向里挑一个前方不堵、且推演风险更低的；带粘滞避免左右摇摆。
 * 一来弹太近（<0.25s）就躲不掉了，这时不动也不亏，交给开火判定去拼。
 */
function evadeAction(C, state, me, threat, paths) {
  if (threat.eta > 1.05) return null;
  var bAng = Math.atan2(threat.vy, threat.vx) * R2D;
  var opts = [norm360(bAng + 90), norm360(bAng - 90)];
  var hor = threat.eta + 0.45;
  if (hor > 1.2) hor = 1.2;
  var best = null, bestSc = 1e9;
  for (var i = 0; i < 2; i++) {
    var turn = pickTurn(me.angle, opts[i]);
    var a = { turn: turn, thr: 1 };
    var dg = dangerScore(C, me, a, paths, hor);
    var sc = dg.risk;
    var head = norm360(me.angle + turn * C.SANG);
    var px = me.x + Math.cos(head * D2R) * 30;
    var py = me.y + Math.sin(head * D2R) * 30;
    if (circleHits(C, px, py, C.BR + 1)) sc += 400;
    if (state.dodgeTurn === turn && state.tick - (state.dodgeTick || 0) < 34) sc -= 90;
    if (sc < bestSc) { bestSc = sc; best = a; }
  }
  return best;
}

/* ===================== 弹道推演 ===================== */

/* 从 (sx,sy) 沿 angDeg 打一发，含反弹；敌车 5 种未来位置、时间对齐判定 */
function trace(C, sx, sy, angDeg, enemies, selfX, selfY, maxT, maxB, maxHitT) {
  var hitCap = maxHitT === undefined ? maxT : maxHitT;
  var ux = Math.cos(angDeg * D2R), uy = Math.sin(angDeg * D2R);
  var vx = ux * C.BS, vy = uy * C.BS;
  var x = sx, y = sy, t = 0, bounces = 0;
  var hits = {};
  var selfT = 1e9;
  var enemyT = 1e9;
  for (var g = 0; g < 12; g++) {
    if (t >= maxT - 1e-4) break;
    var w = rayWall(C, x, y, vx, vy, maxT - t);
    var seg = w ? w.t : maxT - t;
    // 子弹半径 4 的圆掠过墙端角时引擎会判撞，点弹道推演会误判为畅通，
    // 这里按 8.6px 的余量把这种“擦角弹道”整段作废。
    var ex1 = x, ey1 = y, ex2 = x + vx * seg, ey2 = y + vy * seg;
    var nearCorner = false;
    for (var ci = 0; ci < C.ep.length; ci++) {
      if (segP2(ex1, ey1, ex2, ey2, C.ep[ci][0], C.ep[ci][1]) < 74) { nearCorner = true; break; }
    }
    if (nearCorner) break;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      var h = hits[e.id];
      if (!h) { h = hits[e.id] = { cnt: 0, t: 1e9, best: 1e9, stat: 0, statT: 1e9, act: 0, actT: 1e9, bestAct: 1e9, bestStat: 1e9, bn: 9 }; }
      for (var k = 0; k < 6; k++) {
        var fvx, fvy;
        if (k === 5) { fvx = e.wvx || 0; fvy = e.wvy || 0; }
        else { var f = (k - 2) * 0.5; fvx = e.hx * C.SPD * f; fvy = e.hy * C.SPD * f; }
        var rx = e.x - x - fvx * t, ry = e.y - y - fvy * t;
        var rvx = fvx - vx, rvy = fvy - vy;
        var vv = rvx * rvx + rvy * rvy;
        var s = vv > 1e-9 ? -(rx * rvx + ry * rvy) / vv : 0;
        if (s < 0) s = 0; else if (s > seg) s = seg;
        var px = x + vx * s, py = y + vy * s;
        var ex = e.x + fvx * (t + s), ey = e.y + fvy * (t + s);
        var ddx = px - ex, ddy = py - ey;
        var d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d < C.HIT - 0.4 && t + s <= hitCap) {
          h.cnt++;
          if (t + s < h.t) h.t = t + s;
          if (t + s < enemyT) enemyT = t + s;
          if (k === 2) { h.stat++; if (t + s < h.statT) h.statT = t + s; }
          if (k === 5) { h.act++; if (t + s < h.actT) h.actT = t + s; }
          if (bounces < h.bn) h.bn = bounces;
        }
        if (d < h.best) h.best = d;
        if (k === 5 && d < h.bestAct) h.bestAct = d;
        if (k === 2 && d < h.bestStat) h.bestStat = d;
      }
    }
    if (bounces > 0) {
      var srx = selfX - x, sry = selfY - y;
      var ss = (srx * vx + sry * vy) / (C.BS * C.BS);
      if (ss < 0) ss = 0; else if (ss > seg) ss = seg;
      var sdx = x + vx * ss - selfX, sdy = y + vy * ss - selfY;
      if (sdx * sdx + sdy * sdy < (C.HIT - 1) * (C.HIT - 1) && t + ss < selfT) {
        selfT = t + ss;
      }
    }
    if (!w) break;
    t += seg;
    x += vx * seg;
    y += vy * seg;
    if (w.axis === 1) vx = -vx;
    else if (w.axis === 2) vy = -vy;
    else { vx = -vx; vy = -vy; }
    bounces++;
    if (bounces > maxB) break;
  }
  return { hits: hits, selfHit: selfT < enemyT, selfT: selfT };
}

/* 角度求解：在这一 tick 能转到的候选角里，找一条真能命中的弹道。
 * 候选 = 直射角 + 附近墙面的镜像角 + 全向粗扫（相位轮转，几 tick 铺满一周）。
 * 评分：先保证命中，再偏好“飞行短、跳弹少、转角小”的角度。
 */
/* 命中判定统一入口：敌车在动的时候，只认“打中按当前真实速度走到那里的它”；
 * 打中“它现在站的地方”没有意义 —— 子弹飞过去要 0.2~0.5s，它早就走了。
 * 只有它几乎不动时，静止假设才算有效命中。
 */
function hitTime(C, h, en) {
  var v2 = (en.wvx || 0) * (en.wvx || 0) + (en.wvy || 0) * (en.wvy || 0);
  if (!h) return 99;
  // 贴边命中（最近距离几乎等于命中半径）在实战里会被墙角、车体先后顺序吃掉，
  // 所以只接受“弹道离车心还留着 5px 余量”的射机：宁可多转几度打正中间。
  var need = C.HIT - NEED;
  if (v2 > 625) return (h.act > 0 && h.bestAct <= need) ? h.actT : 99;
  if (h.stat > 0 && h.bestStat <= need) return h.statT;
  return (h.act > 0 && h.bestAct <= need) ? h.actT : 99;
}

/* 直射提前解：解出“飞行时间 t 恰好等于目标按当前速度到达点”的那个射击角。
 * g(t) = |目标(t) - 炮口| - 弹速*t，因为目标速度(≤110)远小于弹速(320)，
 * g 严格递减，二分 18 次即可拿到 0.1px 量级的解 —— 这是提前量精度的来源。
 */
function leadSolve(C, px, py, q, tMax) {
  if (!q) return null;
  var vx = q.wvx || 0, vy = q.wvy || 0;
  var lo = 0, hi = tMax, i, t, g;
  function gAt(tt) {
    var dx = q.x + vx * tt - px, dy = q.y + vy * tt - py;
    return Math.sqrt(dx * dx + dy * dy) - C.BS * tt;
  }
  if (gAt(0) <= 0) return null;
  if (gAt(tMax) >= 0) return null;
  for (i = 0; i < 18; i++) {
    t = (lo + hi) / 2;
    if (gAt(t) > 0) lo = t; else hi = t;
  }
  t = (lo + hi) / 2;
  return { ang: bear(px, py, q.x + vx * t, q.y + vy * t), t: t, bn: 0 };
}

/* 一次反弹的提前解：把目标未来点镜像过反射面后连一条直线，
 * 这条直线与反射面的交点就是反弹点，长度就是真实光程。
 * 同样对飞行时间做二分，因此“反弹射机”第一次带上了提前量。
 */
function bnkT(C, px, py, q, f, tMax) {
  var vx = q.wvx || 0, vy = q.wvy || 0;
  var c = f.c, i, t, lo, hi;
  function gAt(tt) {
    var qx = q.x + vx * tt, qy = q.y + vy * tt;
    var mx = f.v ? 2 * c - qx : qx;
    var my = f.v ? qy : 2 * c - qy;
    var ax = mx - px, ay = my - py;
    return Math.sqrt(ax * ax + ay * ay) - C.BS * tt;
  }
  if (gAt(0) <= 0 || gAt(tMax) >= 0) return null;
  lo = 0; hi = tMax;
  for (i = 0; i < 16; i++) {
    t = (lo + hi) / 2;
    if (gAt(t) > 0) lo = t; else hi = t;
  }
  t = (lo + hi) / 2;
  var qx2 = q.x + vx * t, qy2 = q.y + vy * t;
  var rx = f.v ? 2 * c - qx2 : qx2;
  var ry = f.v ? qy2 : 2 * c - qy2;
  var s = f.v ? (c - px) / (rx - px) : (c - py) / (ry - py);
  if (!(s > 0.03 && s < 0.97)) return null;
  var bx = px + s * (rx - px), by = py + s * (ry - py);
  var coord = f.v ? by : bx;
  if (coord < f.lo + 3 || coord > f.hi - 3) return null;
  return { ang: bear(px, py, bx, by), t: t, bn: 1, b: [bx, by], f: f };
}

function bankSolve(C, px, py, q, tMax, maxN) {
  var out = [], fs = C.faces || [];
  for (var i = 0; i < fs.length; i++) {
    var f = fs[i];
    // 目标必须在反射面这一侧的墙体外面，否则这条路径要穿墙
    if ((f.v ? q.x - f.wc : q.y - f.wc) * (f.c - f.wc) < 0) continue;
    var midx = f.v ? f.c : (f.lo + f.hi) / 2;
    var midy = f.v ? (f.lo + f.hi) / 2 : f.c;
    if (len(px - midx, py - midy) + len(q.x - midx, q.y - midy) > 470) continue;
    var r = bnkT(C, px, py, q, f, tMax);
    if (r) out.push(r);
  }
  out.sort(function (a, b) { return a.t - b.t; });
  return out.length > maxN ? out.slice(0, maxN) : out;
}

function solveShot(C, state, me, enemies, primary) {
  if (!enemies.length || !primary) return null;
  var cands = [], i, j, k;
  function push(a) {
    a = norm360(a);
    for (var q2 = 0; q2 < cands.length; q2++) {
      if (Math.abs(diffDeg(cands[q2], a)) < 1.6) return;
    }
    cands.push(a);
  }

  // 1) 直射：从车心解一次，再用解出来的炮口位置复解一次（炮口前伸 20px 会带来几度偏差）
  var dl = leadSolve(C, me.x, me.y, primary, 1.3);
  for (k = 0; k < 2 && dl; k++) {
    var ox = me.x + Math.cos(dl.ang * D2R) * C.NOSE;
    var oy = me.y + Math.sin(dl.ang * D2R) * C.NOSE;
    var dl2 = leadSolve(C, ox, oy, primary, 1.3);
    if (!dl2) break;
    dl = dl2;
  }
  if (dl) push(dl.ang);

  // 2) 一次反弹：每一面可能用得上的墙都给一个解析解，取最快的 8 个
  var bk = bankSolve(C, me.x, me.y, primary, 1.25, 8);
  for (i = 0; i < bk.length && i < 5; i++) {
    var bx0 = me.x + Math.cos(bk[i].ang * D2R) * C.NOSE;
    var by0 = me.y + Math.sin(bk[i].ang * D2R) * C.NOSE;
    var rb = bnkT(C, bx0, by0, primary, bk[i].f, 1.25);
    push((rb || bk[i]).ang);
  }

  // 3) 兜底粗扫：两次以上反弹的射机只能靠这一步覆盖，降到每 4 个 tick 扫一次
  if ((state.tick & 3) === 0) {
    var phase = (state.tick & 7) * 3;
    for (var a = phase; a < 360; a += 24) push(a);
  }

  var best = null;
  for (i = 0; i < cands.length; i++) {
    var ang = cands[i];
    var mx = me.x + Math.cos(ang * D2R) * C.NOSE;
    var my = me.y + Math.sin(ang * D2R) * C.NOSE;
    if (circleHits(C, mx, my, C.BR + 1)) continue;
    var r = trace(C, mx, my, ang, enemies, me.x, me.y, 1.2, 2, 1.0);
    for (j = 0; j < enemies.length; j++) {
      var en = enemies[j], h = r.hits[en.id];
      if (!h) continue;
      var ht = hitTime(C, h, en);
      if (ht > 1.0) continue;
      if (r.selfT <= ht + 0.06) continue;
      var turnCost = Math.abs(diffDeg(me.angle, ang));
      var sc = 1000 - ht * 130 - h.bn * 130 - turnCost * 2.8;
      sc += (C.HIT - 6 - (h.bestAct < 1e8 ? h.bestAct : h.best)) * 3.2;
      if (en.id === primary.id) sc += 55;
      var align = Math.abs(Math.cos((bear(mx, my, en.x, en.y) - me.angle) * D2R));
      if (align > 0.86) sc += 120;
      if (!best || sc > best.sc) best = { sc: sc, ang: ang, t: ht, bn: h.bn };
    }
  }
  return best;
}

/* 开火判定：
 * a) 直射：炮口到提前点无遮挡，角度误差在 14px 命中容差内，且这一枪的自伤时间晚于命中时间；
 * b) 反弹：只有当前正瞄着的反弹角（bounceAim 选定）才允许，且弹道确认能命中、不自伤。
 * 两种都要求“先打中敌人、再考虑会不会打回自己”。
 */
function shotInfo(C, pose, target, enemies) {
  var mx = pose.mx, my = pose.my;
  // 炮口离墙不足 9px（弹半径 4 + 墙半厚 4 + 余量）时，子弹出生就在反弹区里，
  // 引擎会在第一步把它原路弹回来 —— 这是自杀的主要来源，直接不开火。
  if (circleHits(C, mx, my, C.BR + 5)) return null;
  var r = trace(C, mx, my, pose.ang, enemies, pose.x, pose.y, 1.3, 2, 1.05);
  var best = null;
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i], h = r.hits[e.id];
    if (!h) continue;
    // 只认“按它真实速度走到那里”的命中；打它现在站的地方等于打空气
    var ht = hitTime(C, h, e);
    if (ht > 1.05) continue;
    if (r.selfT <= ht + 0.06) continue;
    // 跳弹只打“短平快”的：飞行超过 0.8s 的跳弹，命中后子弹还会继续飞一段，
    // 打偏就变成绕场乱窜的回旋弹，收益远小于风险
    if (h.bn > 0 && ht > 0.8) continue;
    var sc = 1000 - ht * 150 - h.bn * 110 + (e.id === target.id ? 50 : 0);
    if (!best || sc > best.sc) best = { sc: sc, t: ht, id: e.id };
  }
  return best;
}

function fireDecision(C, state, pose, target, enemies) {
  return shotInfo(C, pose, target, enemies) !== null;
}


function evalShot(C, pose, enemies, selfX, selfY) {
  var r = trace(C, pose.mx, pose.my, pose.ang, enemies, selfX, selfY, 2.1, 3);
  var best = null;
  for (var id in r.hits) {
    if (!Object.prototype.hasOwnProperty.call(r.hits, id)) continue;
    var h = r.hits[id];
    if (h.cnt <= 0) continue;
    var score = h.cnt * 100 - h.t * 12;
    if (!best || score > best.score) {
      best = { id: id, cnt: h.cnt, t: h.t, score: score };
    }
  }
  if (!best) return null;
  if (r.selfHit && r.selfT < best.t) return null;
  return best;
}

/* ===================== 小工具 ===================== */

/* 线段 (x1,y1)-(x2,y2) 到点 (qx,qy) 的最近距离平方 */
function segP2(x1, y1, x2, y2, qx, qy) {
  var dx = x2 - x1, dy = y2 - y1;
  var L = dx * dx + dy * dy;
  var t = L > 1e-9 ? ((qx - x1) * dx + (qy - y1) * dy) / L : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  var px = x1 + dx * t - qx, py = y1 + dy * t - qy;
  return px * px + py * py;
}

function len(x, y) { return Math.sqrt(x * x + y * y); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function norm360(a) { a = a % 360; return a < 0 ? a + 360 : a; }
function diffDeg(from, to) { return ((to - from + 540) % 360) - 180; }
function bear(x1, y1, x2, y2) { return Math.atan2(y2 - y1, x2 - x1) * R2D; }
