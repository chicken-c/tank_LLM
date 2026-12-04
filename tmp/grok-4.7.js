/*
 * grok-4.7 — 开阔掩体混战
 *
 * 直射优先：用对手当前油门和转向预测落点，射线擦进碰撞圆就开火，
 * 不因“已有自己的子弹”、反弹搜索或寻路提前 return 而放过。
 * 躲和打分开：先选能离开来弹/枪线的动作，再看这个动作下能否同时开火。
 * 看得见但没对准时停转瞄准，不来回切换进退把炮管扫过目标。
 * 隔墙不盲射；连续数秒没有射机且在原地打转，就锁一个掩体端点绕出去。
 * 平局不算赢，所以会追；同归于尽也不算赢，近距离对枪先离开射界。
 */

const STOP = { up: false, down: false, left: false, right: false, fire: false };
const BULLET_SPEED = 320;
const WALL_R = 8;
const KILL_R = 17.6;
const TURN_STEP = 2.5;

function init(info) {
  if (info && info.state) resetState(info.state);
}

function resetState(s) {
  s.tick = 0;
  s.wallReady = false;
  s.direct = null;
  s.bank = null;
  s.sweepBest = null;
  s.sweepCursor = 0;
  s.stuck = 0;
  s.unstuck = 0;
  s.lastX = 0;
  s.lastY = 0;
  s.strafeSign = 1;
  s.strafeUntil = 0;
  s.strafeBlock = 0;
  s.flankSign = 1;
  s.flankUntil = 0;
  s.flankX = null;
  s.flankY = null;
  s.dry = 0;
  s.sinceFire = 0;
  s.holdId = null;
  s.holdUntil = 0;
  s.sawFresh = false;
  s.evadeUntil = 0;
  s.evadeSign = 1;
  s.W = 1280;
  s.H = 800;
  s.hist = [];
}

function decide(obs, state) {
  try {
    return think(obs, state);
  } catch (err) {
    return STOP;
  }
}

function think(obs, state) {
  if (!state || !obs) return STOP;
  if (!state.tick && state.tick !== 0) resetState(state);
  const me = findMe(obs);
  if (!me || !me.alive || obs.phase !== 'playing') return STOP;
  if (!isFinite(me.x) || !isFinite(me.y)) return STOP;

  if (!state.wallReady && obs.walls && obs.walls.length) {
    buildIndex(state, obs.walls, (obs.arena && obs.arena.width) || 1280, (obs.arena && obs.arena.height) || 800);
  }
  state.W = (obs.arena && obs.arena.width) || state.W || 1280;
  state.H = (obs.arena && obs.arena.height) || state.H || 800;
  state.tick = (state.tick || 0) + 1;

  const enemies = [];
  const tanks = obs.tanks || [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (t && !t.me && t.alive && isFinite(t.x) && isFinite(t.y)) {
      t._p = [];
      enemies.push(t);
    }
  }
  if (enemies.length === 0) return STOP;

  updateMotion(enemies);
  const bullets = obs.bullets || [];
  const threats = collectThreats(state, bullets, me);
  const incoming = threats.length ? threats[0] : null;
  const hard = incoming && incoming.t < 0.62;
  const urgent = incoming && incoming.t < 0.22;
  const exposed = findExposure(me, enemies);
  const timeLeft = obs.time_left == null ? 60 : obs.time_left;
  state.timeLeft = timeLeft;

  solveDirect(state, me, enemies);
  const haveDirect = state.direct && !state.direct.soft;
  if (!haveDirect && state.tick % 8 === 1) solveBank(state, me, enemies);
  else if (!haveDirect && state.tick % 3 === 0) sweepSlice(state, me, enemies);
  if (state.sweepBest && state.tick - state.sweepBest.tick > 18) state.sweepBest = null;
  if (state.bank && state.tick - state.bank.tick > 12) state.bank = null;

  const shot = pickShot(state, exposed, timeLeft);
  const engage = holdTarget(state, enemies, shot, exposed);
  noteDry(state, me, shot, engage);
  noteEnemyShot(state, bullets, enemies, me);
  noteLoop(state, me);

  const aimedAtUs = exposed && exposed.los && exposed.aimErr < 12;
  const hot = Boolean(aimedAtUs && exposed.enemy && exposed.enemy.canFire && exposed.dist < 130);
  const punishWindow = Boolean(
    (exposed && exposed.enemy && exposed.enemy.canFire === false) || state.sawFresh,
  );

  let move = chooseMove(state, me, {
    incoming: incoming,
    hard: hard,
    shot: shot,
    exposed: exposed,
    engage: engage,
    timeLeft: timeLeft,
    hot: hot,
    aimedAtUs: aimedAtUs,
    punishWindow: punishWindow,
  });

  let turn = move.turn;
  let throttle = move.throttle;
  const locked = move.locked;

  if (!locked) {
    const safe = avoidWall(state, me, turn, throttle);
    turn = safe.turn;
    throttle = safe.throttle;
  }
  noteStuck(state, me, throttle);

  let fire = false;
  if (me.canFire) {
    const picked = bestFire(state, me, enemies, turn, throttle, shot, locked, urgent, incoming, timeLeft);
    if (picked) {
      fire = true;
      turn = picked.turn;
      throttle = picked.throttle;
      state.sinceFire = 0;
      state.jukeSide = openSide(me, picked.hit.ang);
      state.strafeSign = state.jukeSide;
      if (exposed && exposed.los && !locked) state.strafeUntil = state.tick + 1;
    }
  }
  if (!fire) state.sinceFire = (state.sinceFire || 0) + 1;

  if (state.tick % 30 === 0) {
    log(
      't', state.tick,
      'd', engage ? Math.round(engage.distance) : -1,
      'err', exposed ? Math.round(exposed.aimErr) : -1,
      'dry', state.dry || 0,
      'shot', shot && !shot.soft ? 1 : 0,
      'fire', fire ? 1 : 0,
    );
  }

  return pack(turn, throttle, fire);
}

function pack(turn, throttle, fire) {
  return {
    up: throttle === 'forward',
    down: throttle === 'backward',
    left: turn === 'left',
    right: turn === 'right',
    fire: Boolean(fire),
  };
}

function chooseMove(state, me, ctx) {
  const shot = ctx.shot;
  const exposed = ctx.exposed;
  const engage = ctx.engage;
  const shotErr = shot ? angleAbs(me.angle, shot.ang) : 180;
  const dist = (exposed && exposed.dist) || (engage && engage.distance) || 400;
  const tol = hitTolerance(shot && shot.dist ? shot.dist : dist);
  const wantAim = shot && isFinite(shot.ang) && (shot.bounced || 0) === 0 && (!shot.soft || (exposed && exposed.los));

  if (ctx.hard && ctx.incoming) {
    const esc = escapePlan(state, me, ctx.incoming);
    return lock(esc);
  }
  if (state.evadeUntil > state.tick && ctx.incoming && ctx.incoming.t < 1.05) {
    const canSnap = meCanSnap(me, shot, shotErr, tol);
    if (!canSnap) return lock(commitMove(me, state.evadeAng));
  }
  if (ctx.hot && exposed && exposed.enemy) {
    return lock(strafeFrom(state, me, exposed.enemy, ctx.timeLeft < 16 ? 8 : -6));
  }

  if (me.canFire && wantAim && !ctx.hot) {
    const mustLeave = ctx.aimedAtUs && !ctx.punishWindow && dist < 320 && shotErr > 30 && (state.sinceFire || 0) < 48 && ctx.timeLeft >= 14;
    if (mustLeave && exposed && exposed.enemy) {
      return strafeFrom(state, me, exposed.enemy, 0);
    }
    if (shotErr <= tol) {
      return { turn: shotErr <= 1.2 ? 'none' : aimTurn(me, shot.ang, 0.6), throttle: 'stop', locked: false };
    }
    if (shotErr > 30 && exposed && exposed.enemy) {
      return commitMove(me, shot.ang);
    }
    return { turn: aimTurn(me, shot.ang, 1), throttle: 'stop', locked: false };
  }

  if (!me.canFire && exposed && exposed.los && exposed.enemy && dist < 720) {
    const inward = ctx.timeLeft < 18 ? 28 : 12;
    return strafeFrom(state, me, exposed.enemy, inward);
  }

  if (shot && (shot.bounced || 0) > 0 && me.canFire && !ctx.hot && (state.dry || 0) < 48) {
    return { turn: aimTurn(me, shot.ang, 1.4), throttle: 'stop', locked: false };
  }

  const flank = serviceFlank(state, me, engage, exposed && exposed.los, Boolean(state.direct && !state.direct.soft));
  if (flank) return lock(flank);

  if (state.unstuck > 0 && !shot) {
    state.unstuck -= 1;
    return lock(recoverToward(me, engage));
  }

  if (engage) return navigate(state, me, engage, ctx.timeLeft);
  return { turn: 'none', throttle: 'stop', locked: false };
}

function meCanSnap(me, shot, shotErr, tol) {
  return Boolean(me.canFire && shot && !shot.soft && (shot.bounced || 0) === 0 && shotErr <= tol);
}

function lock(m) {
  return { turn: m.turn, throttle: m.throttle, locked: true };
}

function blend(me, enemy, shotAng, towardShot) {
  const face = rad(shotAng);
  const to = Math.atan2(enemy.y - me.y, enemy.x - me.x);
  const ang = Math.atan2(
    Math.sin(face) * towardShot + Math.sin(to) * (1 - towardShot),
    Math.cos(face) * towardShot + Math.cos(to) * (1 - towardShot),
  );
  return normDeg(deg(ang));
}

function hitTolerance(dist) {
  const d = Math.max(36, dist || 200);
  return Math.max(1.7, Math.min(12, deg(Math.atan(17.4 / d))));
}

function aimTurn(me, targetDeg, dead) {
  const d = angleDiff(me.angle, normDeg(targetDeg));
  const z = dead == null ? 1.2 : dead;
  if (Math.abs(d) <= z) return 'none';
  const step = d > 0 ? TURN_STEP : -TURN_STEP;
  const after = Math.abs(angleDiff(normDeg(me.angle + step), normDeg(targetDeg)));
  if (after > Math.abs(d) && Math.abs(d) < TURN_STEP + 0.3) return 'none';
  return d > 0 ? 'right' : 'left';
}

function bestFire(state, me, enemies, turn, throttle, shot, locked, urgent, incoming, timeLeft) {
  const tries = [{ turn: turn, throttle: throttle }];
  if (!locked && !urgent && shot && isFinite(shot.ang)) {
    const toward = aimTurn(me, shot.ang, 0.4);
    tries.push({ turn: toward, throttle: 'stop' });
    tries.push({ turn: 'none', throttle: 'stop' });
    if (toward !== turn) tries.push({ turn: toward, throttle: throttle });
  }
  const seen = {};
  let best = null;
  for (let i = 0; i < tries.length; i++) {
    const c = tries[i];
    const key = c.turn + '/' + c.throttle;
    if (seen[key]) continue;
    seen[key] = 1;
    const hit = confirmFire(state, me, enemies, c.turn, c.throttle, timeLeft);
    if (!hit) continue;
    if (incoming && hit.t > incoming.t - 0.05 && hit.bounced > 0) continue;
    if (incoming && hit.t > incoming.t + 0.02 && hit.bounced === 0 && urgent) continue;
    const keepMove = c.turn === turn && c.throttle === throttle;
    if (!best || (keepMove && hit.bounced === 0) || hit.bounced < best.hit.bounced || (hit.bounced === best.hit.bounced && hit.miss < best.hit.miss)) {
      best = { hit: hit, turn: c.turn, throttle: c.throttle };
      if (keepMove && hit.bounced === 0) break;
    }
  }
  return best;
}

function confirmFire(state, me, enemies, turn, throttle, timeLeft) {
  const pose = poseOf(me, turn, throttle);
  if (circleHitsWalls(pose.mx, pose.my, 4.2)) return null;
  const direct = geometricDirect(pose.x, pose.y, pose.ang, enemies, 2.8);
  if (direct) {
    direct.ang = pose.ang;
    return direct;
  }
  const own = countOwnBullets(state, me);
  if (own >= 2 && timeLeft > 8) return null;
  const hit = evalShot(state, { x: pose.x, y: pose.y, id: me.id }, pose.ang, enemies, 2, 3.5, 760, KILL_R);
  if (!hit || hit.bounced < 1) return null;
  const bounceCap = timeLeft < 10 ? 1.35 : 0.95;
  if (hit.t > bounceCap) return null;
  hit.ang = pose.ang;
  hit.miss = 0;
  return hit;
}

function countOwnBullets(state, me) {
  return state._own || 0;
}

function findMe(obs) {
  const tanks = obs && obs.tanks ? obs.tanks : [];
  for (let i = 0; i < tanks.length; i++) {
    if (tanks[i] && tanks[i].me) return tanks[i];
  }
  return null;
}

function findId(enemies, id) {
  for (let i = 0; i < enemies.length; i++) {
    if (enemies[i].id === id) return enemies[i];
  }
  return null;
}

function nearest(enemies) {
  let best = enemies[0];
  for (let i = 1; i < enemies.length; i++) {
    if (enemies[i].distance < best.distance) best = enemies[i];
  }
  return best;
}

function holdTarget(state, enemies, shot, exposed) {
  if (shot && shot.id != null) {
    const s = findId(enemies, shot.id);
    if (s) {
      state.holdId = s.id;
      state.holdUntil = state.tick + 40;
      return s;
    }
  }
  if (exposed && exposed.enemy && exposed.aimErr < 18) {
    state.holdId = exposed.enemy.id;
    state.holdUntil = state.tick + 40;
    return exposed.enemy;
  }
  if (state.holdUntil > state.tick) {
    const h = findId(enemies, state.holdId);
    if (h) return h;
  }
  const pick = nearest(enemies);
  state.holdId = pick.id;
  state.holdUntil = state.tick + 40;
  return pick;
}

function updateMotion(enemies) {
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const sp = isFinite(e.speed) ? e.speed : 0;
    const a = rad(e.angle || 0);
    e.vx = Math.cos(a) * sp;
    e.vy = Math.sin(a) * sp;
    e._p = [];
  }
}

function predictEnemy(e, t) {
  const bucket = Math.max(0, Math.min(32, Math.round(Math.max(0, t) * 10)));
  if (!e._p) e._p = [];
  if (e._p[bucket]) return e._p[bucket];
  const turnDir = e.turn === 'right' ? 1 : e.turn === 'left' ? -1 : 0;
  let sp = Number(e.speed);
  if (!isFinite(sp)) sp = 0;
  let x = e.x;
  let y = e.y;
  let ang = e.angle || 0;
  const steps = bucket * 2;
  const dt = 0.05;
  for (let s = 0; s < steps; s++) {
    ang = normDeg(ang + turnDir * 150 * dt);
    const a = rad(ang);
    const c = Math.cos(a);
    const si = Math.sin(a);
    const nx = x + c * sp * dt;
    const ny = y + si * sp * dt;
    if (!circleHitsWalls(nx, y, 14)) x = nx;
    if (!circleHitsWalls(x, ny, 14)) y = ny;
  }
  if (x < 22) x = 22;
  if (y < 22) y = 22;
  if (x > 1258) x = 1258;
  if (y > 778) y = 778;
  const p = { x: x, y: y };
  e._p[bucket] = p;
  return p;
}

function leadAngle(me, e) {
  let t = Math.max(0.04, (e.distance || Math.hypot(e.x - me.x, e.y - me.y)) / BULLET_SPEED);
  let ang = Math.atan2(e.y - me.y, e.x - me.x);
  for (let i = 0; i < 4; i++) {
    const p = predictEnemy(e, t);
    const mx = me.x + Math.cos(ang) * 20;
    const my = me.y + Math.sin(ang) * 20;
    ang = Math.atan2(p.y - my, p.x - mx);
    t = Math.max(0.04, Math.hypot(p.x - mx, p.y - my) / BULLET_SPEED);
  }
  return { deg: normDeg(deg(ang)), t: t };
}

function rayClear(x1, y1, x2, y2) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  if (d < 8) return !circleHitsWalls(x2, y2, 4);
  const steps = Math.max(2, Math.ceil(d / 8));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (circleHitsWalls(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 4)) return false;
  }
  return true;
}

function geometricDirect(ox, oy, angDeg, enemies, maxT) {
  const a = rad(angDeg);
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const mx = ox + dx * 20;
  const my = oy + dy * 20;
  if (circleHitsWalls(mx, my, 4.2)) return null;
  let best = null;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    let t = Math.hypot(e.x - mx, e.y - my) / BULLET_SPEED;
    let miss = 99;
    let along = 0;
    for (let k = 0; k < 3; k++) {
      const p = predictEnemy(e, Math.max(0.02, t));
      along = (p.x - mx) * dx + (p.y - my) * dy;
      t = along / BULLET_SPEED;
      miss = Math.hypot(p.x - (mx + dx * along), p.y - (my + dy * along));
    }
    if (t < 0.03 || t > maxT || along < 12) continue;
    if (miss > 17.8) continue;
    const hx = mx + dx * along;
    const hy = my + dy * along;
    if (!rayClear(mx, my, hx, hy)) continue;
    const score = 2200 - t * 80 - miss * 6 - (e.distance || 0) * 0.02;
    if (!best || score > best.score) {
      best = {
        ang: normDeg(angDeg),
        t: t,
        bounced: 0,
        id: e.id,
        dist: e.distance,
        score: score,
        miss: miss,
        soft: false,
      };
    }
  }
  return best;
}

function solveDirect(state, me, enemies) {
  let best = null;
  let soft = null;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.distance > 980) continue;
    const aim = leadAngle(me, e);
    const los = !lineBlocked(me.x, me.y, e.x, e.y, 4);
    const offsets = e.distance < 260 ? [0, -1.6, 1.6, -3.2, 3.2] : [0, -1.1, 1.1];
    for (let k = 0; k < offsets.length; k++) {
      const hit = geometricDirect(me.x, me.y, normDeg(aim.deg + offsets[k]), [e], 2.7);
      if (hit && (!best || hit.score > best.score)) best = hit;
    }
    if (los && e.distance < 900) {
      const cand = {
        ang: aim.deg,
        t: aim.t,
        bounced: 0,
        id: e.id,
        dist: e.distance,
        score: 800 - e.distance * 0.08,
        miss: 20,
        soft: true,
      };
      if (!soft || cand.score > soft.score) soft = cand;
    }
  }
  state.direct = best || soft;
}

function pickShot(state, exposed, timeLeft) {
  const direct = state.direct;
  if (direct && !direct.soft) {
    const bank = state.bank;
    if (exposed && exposed.los && exposed.aimErr < 14 && direct.t > 0.7 && bank && bank.t + 0.2 < direct.t && bank.t < 0.7) {
      return bank;
    }
    return direct;
  }
  if (direct && direct.soft && exposed && exposed.los && timeLeft > 6) {
    const bank = state.bank;
    if (bank && !bank.soft && bank.t < 0.62) return bank;
    return direct;
  }
  let shot = null;
  if (state.bank && (!shot || state.bank.score > shot.score)) shot = state.bank;
  if (state.sweepBest && (!shot || state.sweepBest.score > shot.score + 20)) shot = state.sweepBest;
  if (!shot && direct) shot = direct;
  return shot;
}

function noteDry(state, me, shot, enemy) {
  if (state.direct && !state.direct.soft) {
    state.dry = 0;
    state.dryX = me.x;
    state.dryY = me.y;
    return;
  }
  state.dry = (state.dry || 0) + 1;
  if (state.dry === 1) {
    state.dryX = me.x;
    state.dryY = me.y;
  }
}

function noteLoop(state, me) {
  if (!state.hist) state.hist = [];
  state.hist.push(me.x, me.y);
  if (state.hist.length > 90) state.hist.splice(0, 2);
  state.looping = false;
  if (state.hist.length >= 60) {
    const net = Math.hypot(me.x - state.hist[0], me.y - state.hist[1]);
    if (net < 20) state.looping = true;
  }
}

function noteEnemyShot(state, bullets, enemies, me) {
  let fresh = false;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (!b || b.owner === me.id) continue;
    if ((b.bounces_left || 0) < 5) continue;
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      if (e.id === b.owner && Math.hypot(b.x - e.x, b.y - e.y) < 52) fresh = true;
    }
  }
  state._own = 0;
  for (let i = 0; i < bullets.length; i++) {
    if (bullets[i] && bullets[i].owner === me.id) state._own += 1;
  }
  if (fresh && !state.sawFresh) {
    const next = -(state.strafeSign || 1);
    state.strafeSign = next;
    state.strafeUntil = state.tick + 26;
    state.sawFresh = true;
  } else if (!fresh) {
    state.sawFresh = false;
  }
}

function strafeFrom(state, me, enemy, inwardDeg) {
  const dx = enemy.x - me.x;
  const dy = enemy.y - me.y;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len;
  const py = dx / len;
  let sign = state.strafeSign || 1;
  if (!(state.strafeUntil > state.tick)) {
    const openP = !blockedDir(me, normDeg(deg(Math.atan2(py, px))), 46);
    const openN = !blockedDir(me, normDeg(deg(Math.atan2(-py, -px))), 46);
    if (openP && !openN) sign = 1;
    else if (openN && !openP) sign = -1;
    state.strafeSign = sign;
    state.strafeUntil = state.tick + 32;
  }
  let ang = headingMix(px * sign, py * sign, dx / len, dy / len, inwardDeg || 0);
  if (blockedDir(me, ang, 32)) {
    state.strafeBlock = (state.strafeBlock || 0) + 1;
    if (state.strafeBlock >= 8) {
      sign = -sign;
      state.strafeSign = sign;
      state.strafeUntil = state.tick + 28;
      state.strafeBlock = 0;
      ang = headingMix(px * sign, py * sign, dx / len, dy / len, inwardDeg || 0);
    }
  } else {
    state.strafeBlock = 0;
  }
  return commitMove(me, ang);
}

function headingMix(px, py, tx, ty, inwardDeg) {
  const inward = (inwardDeg || 0) * Math.PI / 180;
  const c = Math.cos(inward);
  const s = Math.sin(inward);
  const hx = px * c + tx * s;
  const hy = py * c + ty * s;
  return normDeg(deg(Math.atan2(hy, hx)));
}

function serviceFlank(state, me, enemy, los, confirmed) {
  if (!enemy) return null;
  if (confirmed || los) {
    state.flankUntil = 0;
    return null;
  }
  const need = state.timeLeft < 15 ? 40 : state.looping ? 70 : 120;
  if (!(state.flankUntil > state.tick) && (state.dry || 0) >= need) {
    const pt = computeFlank(state, me, enemy);
    if (pt) {
      state.flankX = pt.x;
      state.flankY = pt.y;
      state.flankUntil = state.tick + 150;
      state.flankDist = Math.hypot(me.x - pt.x, me.y - pt.y);
      state.flankStall = 0;
    }
  }
  if (!(state.flankUntil > state.tick) || state.flankX == null) return null;
  const d = Math.hypot(me.x - state.flankX, me.y - state.flankY);
  if (d < 30) {
    state.flankSign = -(state.flankSign || 1);
    state.flankUntil = 0;
    state.dry = Math.max(40, (state.dry || 0) - 30);
    return null;
  }
  if (d > (state.flankDist || d) - 0.35) state.flankStall = (state.flankStall || 0) + 1;
  else state.flankStall = 0;
  state.flankDist = Math.min(state.flankDist || d, d);
  if ((state.flankStall || 0) > 26) {
    state.flankSign = -(state.flankSign || 1);
    state.flankUntil = 0;
    return null;
  }
  return moveToPoint(me, state.flankX, state.flankY);
}

function computeFlank(state, me, enemy) {
  const cands = [];
  const wall = blockingWall(state, me, enemy);
  if (wall) {
    const a = peekEnd(state, me, wall, 0);
    const b = peekEnd(state, me, wall, 1);
    if (a) cands.push(a);
    if (b) cands.push(b);
  }
  const side = sidePoint(state, me, enemy, state.flankSign || 1);
  const other = sidePoint(state, me, enemy, -(state.flankSign || 1));
  if (side) cands.push(side);
  if (other) cands.push(other);
  let best = null;
  let bestScore = 1e9;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (circleHitsWalls(c.x, c.y, 16)) continue;
    const clear = !lineBlocked(c.x, c.y, enemy.x, enemy.y, 6);
    const score = (clear ? 0 : 500) + Math.hypot(me.x - c.x, me.y - c.y);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function blockingWall(state, me, enemy) {
  if (!state.wallReady) return null;
  const steps = 14;
  let best = null;
  let bestD = 1e9;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = me.x + (enemy.x - me.x) * t;
    const y = me.y + (enemy.y - me.y) * t;
    const idxs = wallsNear(state, x, y);
    for (let k = 0; k < idxs.length; k++) {
      const w = state.wallList[idxs[k]];
      if (isBorder(w, state.W, state.H)) continue;
      const d = distToWall(x, y, w);
      if (d < 16 && d < bestD) {
        bestD = d;
        best = w;
      }
    }
  }
  return best;
}

function isBorder(w, W, H) {
  if (w.v && (Math.abs(w.x) < 3 || Math.abs(w.x - W) < 3)) return true;
  if (w.h && (Math.abs(w.y) < 3 || Math.abs(w.y - H) < 3)) return true;
  return false;
}

function peekEnd(state, me, w, which) {
  let ex;
  let ey;
  let ox;
  let oy;
  if (w.v) {
    ex = w.x;
    ey = which === 0 ? w.y1 : w.y2;
    ox = me.x < w.x ? -44 : 44;
    oy = (which === 0 ? -1 : 1) * 48;
  } else {
    ey = w.y;
    ex = which === 0 ? w.x1 : w.x2;
    oy = me.y < w.y ? -44 : 44;
    ox = (which === 0 ? -1 : 1) * 48;
  }
  return {
    x: clamp(ex + ox, 42, (state.W || 1280) - 42),
    y: clamp(ey + oy, 42, (state.H || 800) - 42),
  };
}

function sidePoint(state, me, enemy, sign) {
  const dx = enemy.x - me.x;
  const dy = enemy.y - me.y;
  const len = Math.hypot(dx, dy) || 1;
  const x = clamp(me.x + (-dy / len) * sign * 170, 48, (state.W || 1280) - 48);
  const y = clamp(me.y + (dx / len) * sign * 170, 48, (state.H || 800) - 48);
  if (circleHitsWalls(x, y, 16)) return null;
  return { x: x, y: y };
}

function moveToPoint(me, x, y) {
  const wp = nextWaypoint(x, y, 2);
  const gx = wp && wp.length >= 2 && isFinite(wp[0]) ? wp[0] : x;
  const gy = wp && wp.length >= 2 && isFinite(wp[1]) ? wp[1] : y;
  const ang = normDeg(deg(Math.atan2(gy - me.y, gx - me.x)));
  return commitMove(me, ang);
}

function navigate(state, me, enemy, timeLeft) {
  let gx = enemy.x;
  let gy = enemy.y;
  if (lineBlocked(me.x, me.y, enemy.x, enemy.y, 5)) {
    const side = sidePoint(state, me, enemy, state.flankSign || 1);
    if (side) {
      gx = side.x;
      gy = side.y;
    }
  } else {
    const off = sidePoint(state, me, enemy, state.strafeSign || 1);
    if (off && enemy.distance > 260) {
      gx = enemy.x * 0.45 + off.x * 0.55;
      gy = enemy.y * 0.45 + off.y * 0.55;
    }
  }
  const wp = nextWaypoint(gx, gy, timeLeft < 16 ? 2 : 3);
  if (!wp || wp.length < 2 || !isFinite(wp[0]) || !isFinite(wp[1])) {
    return commitMove(me, openHeading(me));
  }
  const ang = normDeg(deg(Math.atan2(wp[1] - me.y, wp[0] - me.x)));
  if (blockedDir(me, ang, 28) && Math.abs(angleDiff(me.angle, ang)) < 30) {
    return recoverToward(me, enemy);
  }
  return commitMove(me, ang);
}

function recoverToward(me, enemy) {
  const goal = enemy ? { x: enemy.x, y: enemy.y } : { x: me.x + 40, y: me.y };
  const wp = nextWaypoint(goal.x, goal.y, 2);
  const gx = wp && wp.length >= 2 ? wp[0] : goal.x;
  const gy = wp && wp.length >= 2 ? wp[1] : goal.y;
  let ang = normDeg(deg(Math.atan2(gy - me.y, gx - me.x)));
  if (blockedDir(me, ang, 32)) {
    let best = ang;
    let bestScore = 1e9;
    for (let d = 0; d < 360; d += 24) {
      if (blockedDir(me, d, 40)) continue;
      const nx = me.x + Math.cos(rad(d)) * 60;
      const ny = me.y + Math.sin(rad(d)) * 60;
      const score = Math.hypot(nx - gx, ny - gy);
      if (score < bestScore) {
        bestScore = score;
        best = d;
      }
    }
    ang = best;
  }
  return commitMove(me, ang);
}

function openHeading(me) {
  for (let delta = 0; delta <= 180; delta += 20) {
    const dirs = delta === 0 ? [0] : [delta, -delta];
    for (let i = 0; i < dirs.length; i++) {
      const ang = normDeg(me.angle + dirs[i]);
      if (!blockedDir(me, ang, 60)) return ang;
    }
  }
  return normDeg(me.angle + 90);
}

function commitMove(me, angDeg) {
  const diff = angleDiff(me.angle, angDeg);
  const back = angleDiff(me.angle, normDeg(angDeg + 180));
  const forwardBlocked = blockedDir(me, me.angle, 24);
  const backBlocked = blockedDir(me, normDeg(me.angle + 180), 24);
  if (!forwardBlocked && (Math.abs(diff) <= Math.abs(back) + 16 || backBlocked)) {
    return {
      turn: diff > 3.2 ? 'right' : diff < -3.2 ? 'left' : 'none',
      throttle: 'forward',
    };
  }
  if (!backBlocked) {
    return {
      turn: back > 3.2 ? 'right' : back < -3.2 ? 'left' : 'none',
      throttle: 'backward',
    };
  }
  return {
    turn: diff >= 0 ? 'right' : 'left',
    throttle: 'forward',
  };
}

function escapePlan(state, me, threat) {
  const sp = Math.hypot(threat.vx, threat.vy) || 1;
  const bx = threat.vx / sp;
  const by = threat.vy / sp;
  const nx = -by;
  const ny = bx;
  const offset = (me.x - threat.x) * nx + (me.y - threat.y) * ny;
  const away = Math.abs(offset) < 5 ? (state.evadeSign || 1) : (offset >= 0 ? 1 : -1);
  state.evadeSign = away;
  state.strafeSign = away;
  let ang = normDeg(deg(Math.atan2(ny * away, nx * away)));
  if (blockedDir(me, ang, 26)) {
    const retreat = normDeg(deg(Math.atan2(-by, -bx)));
    const slideL = normDeg(ang - 48);
    const slideR = normDeg(ang + 48);
    if (!blockedDir(me, slideL, 24)) ang = slideL;
    else if (!blockedDir(me, slideR, 24)) ang = slideR;
    else if (!blockedDir(me, retreat, 22)) ang = retreat;
  }
  state.evadeAng = ang;
  state.evadeUntil = state.tick + 10;
  return commitMove(me, ang);
}

function openSide(me, angDeg) {
  const a = rad(angDeg);
  const nx = -Math.sin(a);
  const ny = Math.cos(a);
  const openP = !circleHitsWalls(me.x + nx * 42, me.y + ny * 42, 15);
  const openN = !circleHitsWalls(me.x - nx * 42, me.y - ny * 42, 15);
  if (openP && !openN) return 1;
  if (openN && !openP) return -1;
  return 1;
}

function steer(fromDeg, toDeg, dead) {
  const d = angleDiff(fromDeg, normDeg(toDeg));
  const z = dead == null ? 3 : dead;
  if (d > z) return { turn: 'right', diff: d };
  if (d < -z) return { turn: 'left', diff: d };
  return { turn: 'none', diff: d };
}

function angleAbs(fromDeg, toDeg) {
  return Math.abs(angleDiff(fromDeg, normDeg(toDeg)));
}

function blockedDir(me, ang, dist) {
  return circleHitsWalls(
    me.x + Math.cos(rad(ang)) * dist,
    me.y + Math.sin(rad(ang)) * dist,
    15,
  );
}

function avoidWall(state, me, turn, throttle) {
  const facing = normDeg(me.angle + (turn === 'right' ? TURN_STEP : turn === 'left' ? -TURN_STEP : 0));
  const moveAng = throttle === 'backward' ? normDeg(facing + 180) : facing;
  if (throttle !== 'stop' && blockedDir(me, moveAng, 30)) {
    const alt = throttle === 'backward' ? 'forward' : 'backward';
    const altAng = alt === 'backward' ? normDeg(facing + 180) : facing;
    if (!blockedDir(me, altAng, 24)) return { turn: turn, throttle: alt };
    const leftOpen = !blockedDir(me, normDeg(facing - 55), 32);
    const rightOpen = !blockedDir(me, normDeg(facing + 55), 32);
    const nextTurn = leftOpen && !rightOpen ? 'left' : rightOpen && !leftOpen ? 'right' : turn === 'none' ? 'right' : turn;
    return { turn: nextTurn, throttle: 'backward' };
  }
  return { turn: turn, throttle: throttle };
}

function noteStuck(state, me, throttle) {
  if (state.tick > 2) {
    const moved = Math.hypot(me.x - state.lastX, me.y - state.lastY);
    if (moved < 0.4 && throttle !== 'stop') state.stuck = (state.stuck || 0) + 1;
    else state.stuck = 0;
  }
  state.lastX = me.x;
  state.lastY = me.y;
  if ((state.stuck || 0) >= 18) {
    state.unstuck = 22;
    state.stuck = 0;
    state.strafeSign = -(state.strafeSign || 1);
  }
}

function poseOf(me, turn, throttle) {
  const ang = normDeg(me.angle + (turn === 'right' ? TURN_STEP : turn === 'left' ? -TURN_STEP : 0));
  const a = rad(ang);
  const c = Math.cos(a);
  const s = Math.sin(a);
  let x = me.x;
  let y = me.y;
  const sp = throttle === 'forward' ? 110 / 60 : throttle === 'backward' ? -110 / 60 : 0;
  if (sp !== 0) {
    const nx = x + c * sp;
    if (!circleHitsWalls(nx, y, 14)) x = nx;
    const ny = y + s * sp;
    if (!circleHitsWalls(x, ny, 14)) y = ny;
  }
  return { x: x, y: y, ang: ang, mx: x + c * 20, my: y + s * 20 };
}

function findExposure(me, enemies) {
  let best = null;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.distance > 760) continue;
    if (lineBlocked(e.x, e.y, me.x, me.y, 4)) continue;
    const toUs = normDeg(deg(Math.atan2(me.y - e.y, me.x - e.x)));
    const aimErr = Math.abs(angleDiff(e.angle, toUs));
    const score = aimErr + e.distance * 0.01;
    if (!best || score < best.score) {
      best = { los: true, aimErr: aimErr, dist: e.distance, enemy: e };
    }
  }
  return best;
}

function rayApproach(bx, by, vx, vy, px, py, maxT) {
  const sp2 = vx * vx + vy * vy;
  if (sp2 < 1) return null;
  const t = ((px - bx) * vx + (py - by) * vy) / sp2;
  if (t < 0.015 || t > maxT) return null;
  const cx = bx + vx * t;
  const cy = by + vy * t;
  return { t: t, d: Math.hypot(px - cx, py - cy), x: cx, y: cy, vx: vx, vy: vy };
}

function collectThreats(state, bullets, me) {
  const out = [];
  const pending = [];
  const a = rad(me.angle || 0);
  const sp = me.speed || 0;
  const spots = [
    { x: me.x, y: me.y, rad: 24 },
    { x: me.x + Math.cos(a) * sp * 0.2, y: me.y + Math.sin(a) * sp * 0.2, rad: 20 },
    { x: me.x + Math.cos(a) * sp * 0.4, y: me.y + Math.sin(a) * sp * 0.4, rad: 18 },
  ];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (!b || !isFinite(b.x) || !isFinite(b.vx)) continue;
    const spd = Math.hypot(b.vx, b.vy);
    if (spd < 1) continue;
    const ownFresh = b.owner === me.id && (b.bounces_left || 0) >= 5;
    if (!ownFresh) {
      let hit = null;
      for (let s = 0; s < spots.length; s++) {
        const app = rayApproach(b.x, b.y, b.vx, b.vy, spots[s].x, spots[s].y, 0.95);
        if (app && app.d <= spots[s].rad && (!hit || app.t < hit.t)) hit = app;
      }
      if (hit && (hit.d <= 18 || !lineBlocked(b.x, b.y, hit.x, hit.y, 3))) {
        out.push({ t: hit.t, x: hit.x, y: hit.y, vx: b.vx, vy: b.vy, d: hit.d, owner: b.owner });
        continue;
      }
    }
    if (Math.hypot(me.x - b.x, me.y - b.y) < 420) pending.push(b);
  }
  pending.sort(function (a0, b0) {
    return Math.hypot(me.x - a0.x, me.y - a0.y) - Math.hypot(me.x - b0.x, me.y - b0.y);
  });
  const lim = pending.length < 3 ? pending.length : 3;
  for (let i = 0; i < lim; i++) {
    const b = pending[i];
    const spd = Math.hypot(b.vx, b.vy) || 1;
    let threat = null;
    march(state, b.x, b.y, b.vx / spd, b.vy / spd, {
      bouncesLeft: b.bounces_left || 0,
      maxBounced: 3,
      step: 6,
      maxDist: BULLET_SPEED * 0.85,
    }, function (x, y, ux, uy, traveled, bounced) {
      if (b.owner === me.id && bounced === 0) return false;
      const d = Math.hypot(x - me.x, y - me.y);
      if (d <= 24) {
        threat = { t: traveled / BULLET_SPEED, x: x, y: y, vx: ux * spd, vy: uy * spd, d: d, owner: b.owner };
        return true;
      }
      return false;
    });
    if (threat) out.push(threat);
  }
  out.sort(function (p, q) { return p.t - q.t; });
  return out;
}

function buildIndex(state, walls, width, height) {
  const cell = 128;
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(height / cell));
  const grid = new Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = [];
  const list = [];
  const vWalls = [];
  const hWalls = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w || w.length < 4) continue;
    const x1 = w[0];
    const y1 = w[1];
    const x2 = w[2];
    const y2 = w[3];
    const vertical = Math.abs(x1 - x2) <= 0.8;
    const horizontal = !vertical && Math.abs(y1 - y2) <= 0.8;
    const rec = {
      v: vertical,
      h: horizontal,
      x: vertical ? (x1 + x2) * 0.5 : 0,
      y: horizontal ? (y1 + y2) * 0.5 : 0,
      x1: Math.min(x1, x2),
      x2: Math.max(x1, x2),
      y1: Math.min(y1, y2),
      y2: Math.max(y1, y2),
    };
    const idx = list.length;
    list.push(rec);
    if (vertical) vWalls.push(rec);
    else if (horizontal) hWalls.push(rec);
    const pad = 22;
    const minX = (vertical ? rec.x : rec.x1) - pad;
    const maxX = (vertical ? rec.x : rec.x2) + pad;
    const minY = (horizontal ? rec.y : rec.y1) - pad;
    const maxY = (horizontal ? rec.y : rec.y2) + pad;
    const c0 = clamp(Math.floor(minX / cell), 0, cols - 1);
    const c1 = clamp(Math.floor(maxX / cell), 0, cols - 1);
    const r0 = clamp(Math.floor(minY / cell), 0, rows - 1);
    const r1 = clamp(Math.floor(maxY / cell), 0, rows - 1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) grid[r * cols + c].push(idx);
    }
  }
  state.cell = cell;
  state.cols = cols;
  state.rows = rows;
  state.grid = grid;
  state.wallList = list;
  state.vWalls = vWalls;
  state.hWalls = hWalls;
  state.wallReady = true;
}

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function wallsNear(state, x, y) {
  if (!state.wallReady) return [];
  const c = clamp(Math.floor(x / state.cell), 0, state.cols - 1);
  const r = clamp(Math.floor(y / state.cell), 0, state.rows - 1);
  return state.grid[r * state.cols + c];
}

function distToWall(px, py, w) {
  if (w.v) {
    const dy = py < w.y1 ? w.y1 - py : py > w.y2 ? py - w.y2 : 0;
    return Math.hypot(px - w.x, dy);
  }
  if (w.h) {
    const dx = px < w.x1 ? w.x1 - px : px > w.x2 ? px - w.x2 : 0;
    return Math.hypot(dx, py - w.y);
  }
  return 1e9;
}

function march(state, x, y, dx, dy, opts, visit) {
  if (!state.wallReady) {
    let traveled = 0;
    const maxDist = opts.maxDist;
    const step = opts.step;
    while (traveled < maxDist) {
      const s = Math.min(step, maxDist - traveled);
      x += dx * s;
      y += dy * s;
      traveled += s;
      if (visit(x, y, dx, dy, traveled, 0)) return;
    }
    return;
  }
  let bouncesLeft = opts.bouncesLeft;
  let bounced = 0;
  const maxBounced = opts.maxBounced;
  const step = opts.step;
  const maxDist = opts.maxDist;
  let traveled = 0;
  const wl = state.wallList;
  let guard = 0;
  while (traveled < maxDist && guard++ < 240) {
    const s = step < maxDist - traveled ? step : maxDist - traveled;
    const nx = x + dx * s;
    const ny = y + dy * s;
    const idxs = wallsNear(state, nx, ny);
    let flipX = false;
    let flipY = false;
    let hit = false;
    for (let i = 0; i < idxs.length; i++) {
      const w = wl[idxs[i]];
      if (distToWall(nx, ny, w) < WALL_R) {
        hit = true;
        if (w.v) flipX = true;
        else flipY = true;
      }
    }
    if (hit) {
      if (bouncesLeft <= 0 || bounced >= maxBounced) return;
      bouncesLeft -= 1;
      bounced += 1;
      if (flipX) dx = -dx;
      if (flipY) dy = -dy;
      traveled += s;
      continue;
    }
    x = nx;
    y = ny;
    traveled += s;
    if (visit(x, y, dx, dy, traveled, bounced)) return;
  }
}

function evalShot(state, me, angDeg, enemies, maxBounced, step, maxDist, killR) {
  const a = rad(angDeg);
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const mx = me.x + dx * 20;
  const my = me.y + dy * 20;
  if (circleHitsWalls(mx, my, 4.5)) return null;
  let best = null;
  let self = false;
  march(state, mx, my, dx, dy, {
    bouncesLeft: 5,
    maxBounced: maxBounced,
    step: step,
    maxDist: maxDist,
  }, function (x, y, ux, uy, traveled, bounced) {
    const t = traveled / BULLET_SPEED;
    let enemyD = 1e9;
    let enemy = null;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const p = predictEnemy(e, t);
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < enemyD) {
        enemyD = d;
        enemy = e;
      }
    }
    const selfD = bounced > 0 ? Math.hypot(x - me.x, y - me.y) : 1e9;
    if (enemy && enemyD <= killR && enemyD + 0.5 <= selfD) {
      best = {
        ang: normDeg(angDeg),
        t: t,
        bounced: bounced,
        id: enemy.id,
        dist: enemy.distance,
        score: 1400 - bounced * 260 - t * 140,
        miss: enemyD,
        soft: false,
      };
      return true;
    }
    if (selfD < 16) {
      self = true;
      return true;
    }
    return false;
  });
  if (self || !best) return null;
  return best;
}

function onSegment(wall, x, y) {
  if (wall.v) return y >= wall.y1 - 2 && y <= wall.y2 + 2;
  return x >= wall.x1 - 2 && x <= wall.x2 + 2;
}

function solveBank(state, me, enemies) {
  if (!state.wallReady) return;
  let best = null;
  const vWalls = state.vWalls || [];
  const hWalls = state.hWalls || [];
  const n = enemies.length < 3 ? enemies.length : 3;
  for (let ei = 0; ei < n; ei++) {
    const one = bankOne(state, me, enemies[ei], vWalls, hWalls);
    if (one && (!best || one.score > best.score)) best = one;
  }
  state.bank = best;
  if (best) best.tick = state.tick;
}

function bankOne(state, me, e, vWalls, hWalls) {
  const cands = [];
  for (let pass = 0; pass < 2; pass++) {
    const list = pass === 0 ? vWalls : hWalls;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (isBorder(w, state.W, state.H) && list.length > 8) continue;
      const vertical = pass === 0;
      const coord = vertical ? w.x : w.y;
      const from = vertical ? me.x : me.y;
      if (vertical) {
        if (Math.abs(w.x - me.x) > 520 && Math.abs(w.x - e.x) > 520) continue;
      } else if (Math.abs(w.y - me.y) > 420 && Math.abs(w.y - e.y) > 420) continue;
      const plane = from < coord ? coord - WALL_R : coord + WALL_R;
      const cand = mirror1(me, e, w, plane, vertical);
      if (cand) cands.push(cand);
    }
  }
  cands.sort(function (a, b) { return a.t - b.t; });
  let best = null;
  const lim = cands.length < 3 ? cands.length : 3;
  for (let i = 0; i < lim; i++) {
    const hit = evalShot(state, me, cands[i].deg, [e], 1, 4, 680, KILL_R);
    if (hit && hit.bounced > 0 && (!best || hit.score > best.score)) best = hit;
  }
  return best;
}

function mirror1(me, e, wall, plane, vertical) {
  let t = (Math.abs(me.x - e.x) + Math.abs(me.y - e.y) + 30) / BULLET_SPEED;
  let ang = 0;
  const vx = e.vx || 0;
  const vy = e.vy || 0;
  for (let iter = 0; iter < 2; iter++) {
    const tx = e.x + vx * t;
    const ty = e.y + vy * t;
    const rx = vertical ? 2 * plane - tx : tx;
    const ry = vertical ? ty : 2 * plane - ty;
    ang = Math.atan2(ry - me.y, rx - me.x);
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    let th;
    if (vertical) {
      if (Math.abs(dx) < 1e-4) return null;
      th = (plane - me.x) / dx;
    } else {
      if (Math.abs(dy) < 1e-4) return null;
      th = (plane - me.y) / dy;
    }
    if (th < 22 || th > 760) return null;
    const bx = me.x + dx * th;
    const by = me.y + dy * th;
    if (!onSegment(wall, bx, by)) return null;
    t = (th + Math.hypot(tx - bx, ty - by)) / BULLET_SPEED;
  }
  return { deg: normDeg(deg(ang)), t: t };
}

function sweepSlice(state, me, enemies) {
  if (!state.wallReady || enemies.length === 0) return;
  const start = state.sweepCursor || 0;
  let best = null;
  for (let i = 0; i < 3; i++) {
    const ang = (start + i * 11) % 360;
    const hit = evalShot(state, me, ang, enemies, 1, 8, 520, 18);
    if (hit && hit.bounced > 0 && (!best || hit.score > best.score)) best = hit;
  }
  state.sweepCursor = (start + 33) % 360;
  if (best && (!state.sweepBest || best.score > state.sweepBest.score)) {
    best.tick = state.tick;
    state.sweepBest = best;
  }
}
