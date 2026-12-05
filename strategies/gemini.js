/**
 * 策略名称：gemini-4-hydrogen
 * 整体策略说明：
 * 1. 空间加速与缓存：40px 墙体网格索引 + 16px 高精度寻路网格（带最小欧氏距离入网与 BFS 复用缓存），零 GC、低耗时。
 * 2. 精确弹道躲避：按引擎 60Hz 双子步推演场上全部子弹未来 60 tick（1.0s）反弹轨迹（含己方反弹弹），包围盒剪枝后评估 9 种控制组合的躲弹安全性与敌方炮口威胁。
 * 3. 多反弹瞄准与预测提前量：解析射线反弹扫描（直瞄提前量 + 同侧墙体镜像反射 + 交替全向多反弹扫描），结合“转向+移动后开火”机制做精确子步校验并确认不自伤后开火。
 * 4. 迷宫寻路与防卡死机动：16px BFS 寻路与视线拉直平滑过弯；射程内控距与冷却期横向摆动拉扯，并加入原地停滞检测以防止被远程反弹角锁死在墙角。
 */

function init(info) {
  if (!info || !info.state) return;
  resetRoundState(info.state);
}

function resetRoundState(state) {
  state.mapKey = '';
  state.walls = [];
  state.wallGrid = null;
  state.gridCols = 0;
  state.gridRows = 0;
  state.gridCell = 40;
  state.nav = null;
  state.bfsDist = null;
  state.bfsPrev = null;
  state.bfsQueue = null;
  state.bfsStartIdx = -1;
  state.bfsAge = 99;
  state.bSimX = null;
  state.bSimY = null;
  state.bSimCanKill = null;
  state.bSimMax = 0;
  state.myCdTicks = 0;
  state.lastFired = false;
  state.enemyCd = {};
  state.lastX = null;
  state.lastY = null;
  state.stuckTicks = 0;
  state.unstuckTicks = 0;
  state.unstuckThrottle = 0;
  state.unstuckTurn = 0;
  state.anchorX = null;
  state.anchorY = null;
  state.anchorTicks = 0;
  state.aimLockout = 0;
  state.strafeDir = 1;
  state.strafeTimer = 0;
  state.tickCount = 0;
}

function decide(obs, state) {
  const idle = { up: false, down: false, left: false, right: false, fire: false };
  if (!obs || !Array.isArray(obs.tanks) || obs.tanks.length === 0) return idle;

  let me = null;
  const enemies = [];
  for (let i = 0; i < obs.tanks.length; i++) {
    const t = obs.tanks[i];
    if (!t) continue;
    if (t.me || t.id === obs.me) me = t;
    else if (t.alive) enemies.push(t);
  }
  if (!me || !me.alive) return idle;

  if (state.mapKey === undefined) resetRoundState(state);
  state.tickCount = (state.tickCount || 0) + 1;

  const arenaW = (obs.arena && obs.arena.width) || 1280;
  const arenaH = (obs.arena && obs.arena.height) || 800;
  const C = obs.constants || {};
  const TANK_C = C.TANK || {};
  const BULLET_C = C.BULLET || {};

  const tankRadius = TANK_C.radius || 14;
  const tankSpeed = TANK_C.speed || 110;
  const turnSpeedDeg = TANK_C.turnSpeed || 150;
  const fireCooldown = TANK_C.fireCooldown || 0.5;
  const muzzleOffset = TANK_C.muzzleOffset || 20;
  const bulletSpeed = BULLET_C.speed || 320;
  const bulletRadius = BULLET_C.radius || 4;
  const maxBounces = BULLET_C.maxBounces !== undefined ? BULLET_C.maxBounces : 5;
  const wallHalf = (C.WALL_THICKNESS || 8) * 0.5;

  const DT = 1 / 60;
  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const turnStepDeg = turnSpeedDeg * DT;
  const turnStepRad = turnStepDeg * DEG2RAD;
  const moveStep = tankSpeed * DT;
  const bulletStep = bulletSpeed * DT;

  const tankWallR = tankRadius + wallHalf; // 18
  const tankWallRSq = tankWallR * tankWallR;
  const bulletWallR = bulletRadius + wallHalf; // 8
  const bulletWallRSq = bulletWallR * bulletWallR;

  const wallsInput = Array.isArray(obs.walls) ? obs.walls : [];
  const roundNum = obs.round || 0;
  const mapKey = roundNum + ':' + wallsInput.length + ':' + arenaW + 'x' + arenaH;

  if (state.mapKey !== mapKey) {
    buildMapCache(state, wallsInput, arenaW, arenaH, tankWallR, tankRadius, bulletWallR, wallHalf);
    state.mapKey = mapKey;
  }

  if (enemies.length === 0) {
    state.lastX = me.x;
    state.lastY = me.y;
    return idle;
  }

  // 更新己方与敌方冷却计时
  if (me.canFire) {
    state.myCdTicks = 0;
  } else if (state.lastFired) {
    state.myCdTicks = Math.round(fireCooldown * 60);
    state.lastFired = false;
  } else if (state.myCdTicks > 0) {
    state.myCdTicks = Math.max(1, state.myCdTicks - 1);
  } else {
    state.myCdTicks = 15;
  }

  const cdMaxTicks = Math.round(fireCooldown * 60);
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (e.canFire) {
      state.enemyCd[e.id] = 0;
    } else {
      const prev = state.enemyCd[e.id];
      if (prev === 0) state.enemyCd[e.id] = cdMaxTicks - 1;
      else if (prev === undefined) state.enemyCd[e.id] = 15;
      else state.enemyCd[e.id] = Math.max(1, prev - 1);
    }
  }

  // 卡住与停滞检测
  if (state.lastX !== null) {
    const moved = Math.hypot(me.x - state.lastX, me.y - state.lastY);
    if (me.throttle !== 'stop' && moved < 0.45) state.stuckTicks += 1;
    else state.stuckTicks = 0;
  }
  state.lastX = me.x;
  state.lastY = me.y;

  if (state.anchorX === null || Math.hypot(me.x - state.anchorX, me.y - state.anchorY) > 6) {
    state.anchorX = me.x;
    state.anchorY = me.y;
    state.anchorTicks = 0;
  } else {
    state.anchorTicks += 1;
  }
  if (state.aimLockout > 0) state.aimLockout -= 1;

  state.strafeTimer = (state.strafeTimer || 0) + 1;
  if (state.strafeTimer >= 26) {
    state.strafeTimer = 0;
    state.strafeDir = -state.strafeDir;
  }

  if (state.unstuckTicks > 0) {
    state.unstuckTicks -= 1;
  } else if (state.stuckTicks >= 14) {
    state.stuckTicks = 0;
    state.unstuckTicks = 18;
    const angR = me.angle * DEG2RAD;
    const fwdOpen = !hitsWall(state, me.x + Math.cos(angR) * 26, me.y + Math.sin(angR) * 26, tankWallRSq);
    const bwdOpen = !hitsWall(state, me.x - Math.cos(angR) * 26, me.y - Math.sin(angR) * 26, tankWallRSq);
    state.unstuckThrottle = bwdOpen ? -1 : (fwdOpen ? 1 : -1);
    const leftOpen = !hitsWall(state, me.x + Math.cos(angR - 0.8) * 28, me.y + Math.sin(angR - 0.8) * 28, tankWallRSq);
    const rightOpen = !hitsWall(state, me.x + Math.cos(angR + 0.8) * 28, me.y + Math.sin(angR + 0.8) * 28, tankWallRSq);
    if (leftOpen && !rightOpen) state.unstuckTurn = -1;
    else if (rightOpen && !leftOpen) state.unstuckTurn = 1;
    else state.unstuckTurn = Math.random() < 0.5 ? -1 : 1;
  }

  // 1. 预推演场上所有子弹未来 DODGE_TICKS 步轨迹（带包围盒裁剪）
  const DODGE_TICKS = 60;
  const bullets = Array.isArray(obs.bullets) ? obs.bullets : [];
  let ownBulletCount = 0;
  const bCount = Math.min(bullets.length, 64);
  ensureBulletBuffers(state, bCount, DODGE_TICKS);

  const bSimX = state.bSimX;
  const bSimY = state.bSimY;
  const bSimCanKill = state.bSimCanKill;
  const stride = DODGE_TICKS + 1;
  const bNearMe = new Uint8Array(bCount);
  const myReach = moveStep * DODGE_TICKS + 36; // ~146px 包围盒边距

  for (let bi = 0; bi < bCount; bi++) {
    const b = bullets[bi];
    if (!b) continue;
    const isMine = b.owner === obs.me;
    if (isMine) ownBulletCount += 1;
    let bx = b.x;
    let by = b.y;
    let vx = b.vx;
    let vy = b.vy;
    let bounces = maxBounces - (b.bounces_left !== undefined ? b.bounces_left : maxBounces);
    let alive = true;
    const base = bi * stride;
    bSimX[base] = bx;
    bSimY[base] = by;
    bSimCanKill[base] = (!isMine || bounces >= 1) ? 1 : 0;

    let minBx = bx, maxBx = bx, minBy = by, maxBy = by;

    for (let t = 1; t <= DODGE_TICKS; t++) {
      if (!alive) {
        bSimCanKill[base + t] = 0;
        continue;
      }
      let rem = bulletStep;
      let guard = 0;
      while (rem > 1e-6 && guard++ < 8) {
        const len = Math.hypot(vx, vy) || 1;
        const step = rem > 3 ? 3 : rem;
        const nx = bx + (vx / len) * step;
        const ny = by + (vy / len) * step;
        const hit = bulletWallHit(state, nx, ny, bulletWallRSq);
        if (hit !== 0) {
          bounces += 1;
          if (bounces > maxBounces) {
            alive = false;
            break;
          }
          if (hit & 1) vx = -vx;
          if (hit & 2) vy = -vy;
          rem -= step;
          continue;
        }
        bx = nx;
        by = ny;
        rem -= step;
      }
      bSimX[base + t] = bx;
      bSimY[base + t] = by;
      const canKill = alive && (!isMine || bounces >= 1) ? 1 : 0;
      bSimCanKill[base + t] = canKill;
      if (canKill) {
        if (bx < minBx) minBx = bx;
        if (bx > maxBx) maxBx = bx;
        if (by < minBy) minBy = by;
        if (by > maxBy) maxBy = by;
      }
    }

    if (
      me.x >= minBx - myReach &&
      me.x <= maxBx + myReach &&
      me.y >= minBy - myReach &&
      me.y <= maxBy + myReach
    ) {
      bNearMe[bi] = 1;
    }
  }

  // 2. 预推演每个存活敌人的未来位置
  const AIM_TICKS = 96;
  const enemyPred = [];
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const pxArr = new Float32Array(AIM_TICKS + 1);
    const pyArr = new Float32Array(AIM_TICKS + 1);
    let ex = e.x;
    let ey = e.y;
    let eAng = (e.angle || 0) * DEG2RAD;
    const eSpeed = e.speed || 0;
    const eTurnDir = e.turn === 'left' ? -1 : (e.turn === 'right' ? 1 : 0);
    pxArr[0] = ex;
    pyArr[0] = ey;
    for (let t = 1; t <= AIM_TICKS; t++) {
      if (eTurnDir !== 0 && t <= 12) eAng += eTurnDir * turnStepRad;
      if (eSpeed !== 0) {
        const sd = (eSpeed > 0 ? 1 : -1) * moveStep;
        const nx = ex + Math.cos(eAng) * sd;
        if (!hitsWall(state, nx, ey, tankWallRSq)) ex = nx;
        const ny = ey + Math.sin(eAng) * sd;
        if (!hitsWall(state, ex, ny, tankWallRSq)) ey = ny;
      }
      pxArr[t] = ex;
      pyArr[t] = ey;
    }
    enemyPred.push({ enemy: e, px: pxArr, py: pyArr });
  }

  // 3. 16px 单源 BFS 寻路（复用缓存，格位不变时每 5 tick 重算一次）
  const nav = state.nav;
  let primaryTarget = enemies[0];
  let bestTargetScore = Infinity;

  if (nav && state.walls.length > 0) {
    const myStartIdx = nearestWalkableIdx(state, nav, me.x, me.y);
    state.bfsAge += 1;
    if (myStartIdx >= 0 && (myStartIdx !== state.bfsStartIdx || state.bfsAge >= 5)) {
      runNavBfs(state, myStartIdx);
      state.bfsStartIdx = myStartIdx;
      state.bfsAge = 0;
    }

    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      const cellIdx = nearestWalkableIdx(state, nav, e.x, e.y);
      const cellDist = cellIdx >= 0 && state.bfsDist[cellIdx] >= 0
        ? state.bfsDist[cellIdx] * nav.cell
        : Math.hypot(e.x - me.x, e.y - me.y) + 250;

      let score = cellDist;
      const hasLOS = !fastLineBlocked(state, me.x, me.y, e.x, e.y, 4);
      if (hasLOS && e.distance < 380) score -= 150;
      if (enemies.length > 1 && (state.enemyCd[e.id] || 0) > 8) score -= 40;
      if (score < bestTargetScore) {
        bestTargetScore = score;
        primaryTarget = e;
      }
    }
  } else {
    let minD = Infinity;
    for (let ei = 0; ei < enemies.length; ei++) {
      const d = Math.hypot(enemies[ei].x - me.x, enemies[ei].y - me.y);
      if (d < minD) {
        minD = d;
        primaryTarget = enemies[ei];
      }
    }
  }

  const navPoint = pickNavWaypoint(state, me.x, me.y, primaryTarget.x, primaryTarget.y);
  const navAngleDeg = Math.atan2(navPoint[1] - me.y, navPoint[0] - me.x) * RAD2DEG;
  const targetDist = Math.hypot(primaryTarget.x - me.x, primaryTarget.y - me.y);
  const targetLOS = state.walls.length === 0
    ? true
    : !fastLineBlocked(state, me.x, me.y, primaryTarget.x, primaryTarget.y, 5);

  // 若在无直视时长时间停滞在原地（如被反弹角锁定或微小振荡），屏蔽非直瞄并触发脱困
  if (!targetLOS && state.anchorTicks >= 24) {
    state.aimLockout = 36;
    if (state.anchorTicks >= 36 && state.unstuckTicks <= 0) {
      state.anchorTicks = 0;
      state.unstuckTicks = 18;
      const angR2 = me.angle * DEG2RAD;
      const fwdOpen2 = !hitsWall(state, me.x + Math.cos(angR2) * 28, me.y + Math.sin(angR2) * 28, tankWallRSq);
      const bwdOpen2 = !hitsWall(state, me.x - Math.cos(angR2) * 28, me.y - Math.sin(angR2) * 28, tankWallRSq);
      state.unstuckThrottle = fwdOpen2 ? 1 : (bwdOpen2 ? -1 : -1);
      state.unstuckTurn = angleDiff(me.angle, navAngleDeg) >= 0 ? 1 : -1;
    }
  }

  // 4. 快速解析射线搜索最佳瞄准角
  const bestShot = findBestAimAngleFast(
    state,
    me,
    enemies,
    enemyPred,
    primaryTarget,
    muzzleOffset,
    bulletStep,
    bulletWallR,
    AIM_TICKS,
  );

  // 5. 预筛选可开火的转向角（仅对快速射线命中的转向做精确子步校验）
  const turnHitHint = [false, false, false];
  const TURN_LIST = [0, -1, 1];
  if (me.canFire) {
    for (let ri = 0; ri < 3; ri++) {
      const testAng = normDeg(me.angle + TURN_LIST[ri] * turnStepDeg);
      const fastCheck = raycastShotFast(
        state,
        me.x,
        me.y,
        testAng,
        enemies,
        enemyPred,
        muzzleOffset,
        bulletStep,
        bulletWallR,
        AIM_TICKS,
        19.5,
      );
      if (fastCheck) turnHitHint[ri] = true;
    }
  }

  // 6. 评估全部 9 种控制组合
  const THROTTLE_LIST = [1, -1, 0];
  const timeLeft = obs.time_left !== undefined ? obs.time_left : 60;
  const isFFA = enemies.length >= 2;
  const myStartAngRad = me.angle * DEG2RAD;
  const meClearance = minWallDist(state, me.x, me.y);

  const threatEnemies = [];
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    if (e.distance > 520) continue;
    if ((state.enemyCd[e.id] || 0) > 6) continue;
    if (!fastLineBlocked(state, e.x, e.y, me.x, me.y, 4)) {
      const angToMe = Math.atan2(me.y - e.y, me.x - e.x) * RAD2DEG;
      const off = Math.abs(angleDiff(e.angle, angToMe));
      if (off < 28) threatEnemies.push({ e, off });
    }
  }

  let bestAction = null;
  let bestTotalScore = -Infinity;

  const trackX = new Float32Array(DODGE_TICKS + 1);
  const trackY = new Float32Array(DODGE_TICKS + 1);

  for (let ti = 0; ti < 3; ti++) {
    const thr = THROTTLE_LIST[ti];
    for (let ri = 0; ri < 3; ri++) {
      const trn = TURN_LIST[ri];

      let tx = me.x;
      let ty = me.y;
      let tang = myStartAngRad;
      trackX[0] = tx;
      trackY[0] = ty;

      let t1X = tx;
      let t1Y = ty;
      let t1AngDeg = me.angle;
      let wallBlockedMove = false;

      for (let t = 1; t <= DODGE_TICKS; t++) {
        if (trn !== 0 && t <= 10) tang += trn * turnStepRad;
        if (thr !== 0) {
          const sd = thr * moveStep;
          const oldX = tx;
          const oldY = ty;
          const nx = tx + Math.cos(tang) * sd;
          if (!hitsWall(state, nx, ty, tankWallRSq)) tx = nx;
          const ny = ty + Math.sin(tang) * sd;
          if (!hitsWall(state, tx, ny, tankWallRSq)) ty = ny;
          if (t === 1 && Math.hypot(tx - oldX, ty - oldY) < moveStep * 0.35) {
            wallBlockedMove = true;
          }
        }
        if (t === 1) {
          t1X = tx;
          t1Y = ty;
          t1AngDeg = normDeg(tang * RAD2DEG);
        }
        trackX[t] = tx;
        trackY[t] = ty;
      }

      // 躲弹评分（仅扫描包围盒重叠的近场子弹）
      let dodgeScore = 0;
      let firstHitTick = 999;
      let minClearance = 999;

      for (let bi = 0; bi < bCount; bi++) {
        if (bNearMe[bi] === 0) continue;
        const base = bi * stride;
        for (let t = 1; t <= DODGE_TICKS; t++) {
          if (bSimCanKill[base + t] === 0) continue;
          const dx = bSimX[base + t] - trackX[t];
          const dy = bSimY[base + t] - trackY[t];
          const dSq = dx * dx + dy * dy;
          if (dSq < 1024) {
            const d = Math.sqrt(dSq);
            if (d < minClearance) minClearance = d;
            if (d < 19.3 && t < firstHitTick) firstHitTick = t;
          }
        }
      }

      if (firstHitTick <= 24) {
        dodgeScore -= (1e8 - firstHitTick * 1e5);
      } else if (firstHitTick <= 45) {
        dodgeScore -= 90000 / firstHitTick;
      } else if (firstHitTick <= DODGE_TICKS) {
        dodgeScore -= 25000 / firstHitTick;
      }
      if (minClearance < 30) {
        dodgeScore -= (30 - minClearance) * 140;
      }

      // 敌方炮口瞄准线躲避
      const t8X = trackX[8];
      const t8Y = trackY[8];
      for (let ti2 = 0; ti2 < threatEnemies.length; ti2++) {
        const te = threatEnemies[ti2].e;
        const angToFuture = Math.atan2(t8Y - te.y, t8X - te.x) * RAD2DEG;
        const offFuture = Math.abs(angleDiff(te.angle, angToFuture));
        if (offFuture < 16) dodgeScore -= (16 - offFuture) * 26;
      }

      // 避开贴脸撞车与混战交叉点
      const t12X = trackX[12];
      const t12Y = trackY[12];
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        const ed = Math.hypot(t12X - e.x, t12Y - e.y);
        if (ed < 46 && timeLeft > 8) dodgeScore -= (46 - ed) * 20;
        if (isFFA && ed < 160 && e.id !== primaryTarget.id) dodgeScore -= (160 - ed) * 1.5;
      }

      // 开火判定（命中提示触发后做精确子步校验）
      let fireBonus = 0;
      let shouldFire = false;
      if (me.canFire && turnHitHint[ri]) {
        const shot = simulateShot(
          state,
          t1X,
          t1Y,
          t1AngDeg,
          enemies,
          enemyPred,
          trackX,
          trackY,
          DODGE_TICKS,
          muzzleOffset,
          bulletStep,
          bulletWallRSq,
          maxBounces,
          AIM_TICKS,
        );
        if (shot && !shot.selfHit) {
          const allowShot =
            (shot.bounces === 0 && (shot.flightTicks <= 44 || shot.hitDist < 13.5)) ||
            (shot.bounces === 1 && shot.flightTicks <= 78 && shot.hitDist < 14.5 && ownBulletCount < 3) ||
            (shot.bounces === 2 && shot.flightTicks <= 78 && shot.hitDist < 12.2 && ownBulletCount < 2) ||
            (shot.bounces === 3 && shot.flightTicks <= 65 && shot.hitDist < 10.0 && ownBulletCount < 1);
          if (allowShot) {
            shouldFire = true;
            fireBonus = 4500 - shot.bounces * 420 - shot.flightTicks * 7 - shot.hitDist * 18;
          }
        }
      }

      // 战术运动与转向评分
      let tacticalScore = 0;

      if (wallBlockedMove) tacticalScore -= 140;
      const t10X = trackX[10];
      const t10Y = trackY[10];
      const clr10 = minWallDist(state, t10X, t10Y);
      if (clr10 < 17) tacticalScore -= (17 - clr10) * 14;

      const aimOff = bestShot ? Math.abs(angleDiff(t1AngDeg, bestShot.angle)) : 999;
      const bankShotAllowed =
        bestShot &&
        state.aimLockout <= 0 &&
        (me.canFire || state.myCdTicks <= 8) &&
        ((bestShot.bounces === 1 && bestShot.flightTicks <= 75 && ownBulletCount < 3 && aimOff <= 70) ||
         (bestShot.bounces === 2 && me.canFire && bestShot.flightTicks <= 70 && ownBulletCount < 2 && aimOff <= 32));
      const useAimTurn =
        bestShot &&
        ((bestShot.bounces === 0 && (aimOff <= 125 || targetDist < 340)) || bankShotAllowed);

      if (useAimTurn) {
        const aimWeight = me.canFire || state.myCdTicks <= 10 ? 4.2 : 2.1;
        tacticalScore -= aimOff * aimWeight;
      } else {
        const navTurnOff = Math.abs(angleDiff(t1AngDeg, navAngleDeg));
        tacticalScore -= navTurnOff * 2.5;
      }

      const dNow = Math.hypot(me.x - navPoint[0], me.y - navPoint[1]);
      const dFuture = Math.hypot(t10X - navPoint[0], t10Y - navPoint[1]);
      const progress = dNow - dFuture;

      if (!targetLOS) {
        const navAngDiffNow = Math.abs(angleDiff(me.angle, navAngleDeg));
        if (navAngDiffNow > 85 && meClearance < 26 && !useAimTurn) {
          if (thr === 0) tacticalScore += 35;
        } else {
          tacticalScore += progress * 5.8;
          if (thr === 0) tacticalScore -= 30;
        }
      } else {
        const idealMin = timeLeft < 14 ? 85 : (isFFA ? 185 : 155);
        const idealMax = timeLeft < 14 ? 170 : (isFFA ? 290 : 255);
        const eDistFuture = Math.hypot(t10X - primaryTarget.x, t10Y - primaryTarget.y);

        if (targetDist < idealMin) {
          tacticalScore += (eDistFuture - targetDist) * 5.0;
        } else if (targetDist > idealMax) {
          tacticalScore += progress * 4.5;
        } else {
          if (thr === 0) {
            tacticalScore -= 45;
          } else {
            const losX = (primaryTarget.x - me.x) / (targetDist || 1);
            const losY = (primaryTarget.y - me.y) / (targetDist || 1);
            const perpX = -losY * state.strafeDir;
            const perpY = losX * state.strafeDir;
            const lateral = (t10X - me.x) * perpX + (t10Y - me.y) * perpY;
            tacticalScore += lateral * 3.2;
          }
        }
      }

      if (state.unstuckTicks > 0) {
        if (thr === state.unstuckThrottle) tacticalScore += 800;
        if (trn === state.unstuckTurn) tacticalScore += 600;
      }

      if (trn === 0) tacticalScore += 0.5;

      const totalScore = dodgeScore + fireBonus + tacticalScore;
      if (totalScore > bestTotalScore) {
        bestTotalScore = totalScore;
        bestAction = { thr, trn, shouldFire };
      }
    }
  }

  if (!bestAction) return idle;
  const fire = Boolean(bestAction.shouldFire && me.canFire);
  state.lastFired = fire;

  return {
    up: bestAction.thr === 1,
    down: bestAction.thr === -1,
    left: bestAction.trn === -1,
    right: bestAction.trn === 1,
    fire,
  };
}

// ---------- 地图缓存与快速几何碰撞 ----------

function buildMapCache(state, wallsInput, arenaW, arenaH, tankWallR, tankRadius, bulletWallR, wallHalf) {
  const walls = [];
  for (let i = 0; i < wallsInput.length; i++) {
    const w = wallsInput[i];
    if (!w || w.length < 4) continue;
    const x1 = w[0] <= w[2] ? w[0] : w[2];
    const x2 = w[0] <= w[2] ? w[2] : w[0];
    const y1 = w[1] <= w[3] ? w[1] : w[3];
    const y2 = w[1] <= w[3] ? w[3] : w[1];
    walls.push({
      x1,
      y1,
      x2,
      y2,
      isVert: x1 === x2,
      isHoriz: y1 === y2,
    });
  }
  state.walls = walls;

  const cell = 40;
  const cols = Math.ceil(arenaW / cell);
  const rows = Math.ceil(arenaH / cell);
  const grid = new Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = [];

  const pad = Math.max(tankWallR, bulletWallR) + 4;
  for (let wi = 0; wi < walls.length; wi++) {
    const w = walls[wi];
    const c0 = Math.max(0, Math.floor((w.x1 - pad) / cell));
    const c1 = Math.min(cols - 1, Math.floor((w.x2 + pad) / cell));
    const r0 = Math.max(0, Math.floor((w.y1 - pad) / cell));
    const r1 = Math.min(rows - 1, Math.floor((w.y2 + pad) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        grid[r * cols + c].push(w);
      }
    }
  }
  state.wallGrid = grid;
  state.gridCols = cols;
  state.gridRows = rows;
  state.gridCell = cell;

  const navCell = 16;
  const navCols = Math.ceil(arenaW / navCell);
  const navRows = Math.ceil(arenaH / navCell);
  const n = navCols * navRows;
  const walkable = new Uint8Array(n);
  const navWallRSq = (tankRadius + 0.6 + wallHalf) ** 2; // 18.6^2
  for (let r = 0; r < navRows; r++) {
    for (let c = 0; c < navCols; c++) {
      const cx = c * navCell + navCell * 0.5;
      const cy = r * navCell + navCell * 0.5;
      walkable[r * navCols + c] = hitsWall(state, cx, cy, navWallRSq) ? 0 : 1;
    }
  }
  state.nav = { cell: navCell, cols: navCols, rows: navRows, walkable };
  state.bfsDist = new Int16Array(n);
  state.bfsPrev = new Int16Array(n);
  state.bfsQueue = new Int16Array(n);
  state.bfsStartIdx = -1;
  state.bfsAge = 99;
}

function segDistSq(px, py, w) {
  if (w.isVert) {
    const dx = px - w.x1;
    const dy = py < w.y1 ? w.y1 - py : (py > w.y2 ? py - w.y2 : 0);
    return dx * dx + dy * dy;
  }
  if (w.isHoriz) {
    const dy = py - w.y1;
    const dx = px < w.x1 ? w.x1 - px : (px > w.x2 ? px - w.x2 : 0);
    return dx * dx + dy * dy;
  }
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - w.x1) ** 2 + (py - w.y1) ** 2;
  let t = ((px - w.x1) * dx + (py - w.y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const rx = px - (w.x1 + t * dx);
  const ry = py - (w.y1 + t * dy);
  return rx * rx + ry * ry;
}

function hitsWall(state, x, y, rSq) {
  const grid = state.wallGrid;
  if (!grid) return false;
  let c = Math.floor(x / state.gridCell);
  let r = Math.floor(y / state.gridCell);
  if (c < 0) c = 0;
  else if (c >= state.gridCols) c = state.gridCols - 1;
  if (r < 0) r = 0;
  else if (r >= state.gridRows) r = state.gridRows - 1;
  const list = grid[r * state.gridCols + c];
  for (let i = 0; i < list.length; i++) {
    if (segDistSq(x, y, list[i]) < rSq) return true;
  }
  return false;
}

function bulletWallHit(state, x, y, rSq) {
  const grid = state.wallGrid;
  if (!grid) return 0;
  let c = Math.floor(x / state.gridCell);
  let r = Math.floor(y / state.gridCell);
  if (c < 0) c = 0;
  else if (c >= state.gridCols) c = state.gridCols - 1;
  if (r < 0) r = 0;
  else if (r >= state.gridRows) r = state.gridRows - 1;
  const list = grid[r * state.gridCols + c];
  let mask = 0;
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (segDistSq(x, y, w) < rSq) {
      mask |= w.isVert ? 1 : 2;
      if (mask === 3) return 3;
    }
  }
  return mask;
}

function minWallDist(state, x, y) {
  const grid = state.wallGrid;
  if (!grid) return 99;
  let c = Math.floor(x / state.gridCell);
  let r = Math.floor(y / state.gridCell);
  if (c < 0) c = 0;
  else if (c >= state.gridCols) c = state.gridCols - 1;
  if (r < 0) r = 0;
  else if (r >= state.gridRows) r = state.gridRows - 1;
  const list = grid[r * state.gridCols + c];
  let minSq = 9999;
  for (let i = 0; i < list.length; i++) {
    const dSq = segDistSq(x, y, list[i]);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

function fastLineBlocked(state, x1, y1, x2, y2, margin) {
  const walls = state.walls;
  const r = margin + 4;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const invX = dx !== 0 ? 1 / dx : 1e12;
  const invY = dy !== 0 ? 1 / dy : 1e12;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const tx1 = (w.x1 - r - x1) * invX;
    const tx2 = (w.x2 + r - x1) * invX;
    const tminX = tx1 < tx2 ? tx1 : tx2;
    const tmaxX = tx1 < tx2 ? tx2 : tx1;
    const ty1 = (w.y1 - r - y1) * invY;
    const ty2 = (w.y2 + r - y1) * invY;
    const tminY = ty1 < ty2 ? ty1 : ty2;
    const tmaxY = ty1 < ty2 ? ty2 : ty1;
    const tEnter = tminX > tminY ? tminX : tminY;
    const tExit = tmaxX < tmaxY ? tmaxX : tmaxY;
    if (tEnter <= tExit && tExit > 0.02 && tEnter <= 1) return true;
  }
  return false;
}

function ensureBulletBuffers(state, bCount, ticks) {
  const needed = Math.max(1, bCount) * (ticks + 1);
  if (!state.bSimX || state.bSimMax < needed) {
    const cap = Math.max(needed, 64 * (ticks + 1));
    state.bSimX = new Float32Array(cap);
    state.bSimY = new Float32Array(cap);
    state.bSimCanKill = new Uint8Array(cap);
    state.bSimMax = cap;
  }
}

// ---------- BFS 寻路与拉直 ----------

function nearestWalkableIdx(state, nav, x, y) {
  const col0 = Math.max(0, Math.min(nav.cols - 1, Math.floor(x / nav.cell)));
  const row0 = Math.max(0, Math.min(nav.rows - 1, Math.floor(y / nav.cell)));
  const idx0 = row0 * nav.cols + col0;
  if (nav.walkable[idx0]) return idx0;

  let bestIdx = -1;
  let bestScore = Infinity;
  for (let r = 1; r <= 6; r++) {
    for (let dc = -r; dc <= r; dc++) {
      for (let dr = -r; dr <= r; dr++) {
        if (Math.abs(dc) !== r && Math.abs(dr) !== r) continue;
        const c = col0 + dc;
        const rr = row0 + dr;
        if (c < 0 || rr < 0 || c >= nav.cols || rr >= nav.rows) continue;
        const idx = rr * nav.cols + c;
        if (!nav.walkable[idx]) continue;
        const cx = c * nav.cell + nav.cell * 0.5;
        const cy = rr * nav.cell + nav.cell * 0.5;
        const dSq = (cx - x) ** 2 + (cy - y) ** 2;
        const blocked = fastLineBlocked(state, x, y, cx, cy, 14.1);
        const score = dSq + (blocked ? 2500 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    }
    if (bestIdx >= 0 && bestScore < 2000) return bestIdx;
  }
  return bestIdx;
}

function runNavBfs(state, startIdx) {
  const nav = state.nav;
  const distArr = state.bfsDist;
  const prevArr = state.bfsPrev;
  const queue = state.bfsQueue;
  distArr.fill(-1);
  prevArr.fill(-1);
  if (startIdx < 0) return;

  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;
  distArr[startIdx] = 0;

  const cols = nav.cols;
  const rows = nav.rows;
  const walkable = nav.walkable;

  while (head < tail) {
    const cur = queue[head++];
    const nextD = distArr[cur] + 1;
    const c = cur % cols;
    const r = (cur - c) / cols;

    if (c + 1 < cols) {
      const ni = cur + 1;
      if (walkable[ni] && distArr[ni] < 0) {
        distArr[ni] = nextD;
        prevArr[ni] = cur;
        queue[tail++] = ni;
      }
    }
    if (c - 1 >= 0) {
      const ni = cur - 1;
      if (walkable[ni] && distArr[ni] < 0) {
        distArr[ni] = nextD;
        prevArr[ni] = cur;
        queue[tail++] = ni;
      }
    }
    if (r + 1 < rows) {
      const ni = cur + cols;
      if (walkable[ni] && distArr[ni] < 0) {
        distArr[ni] = nextD;
        prevArr[ni] = cur;
        queue[tail++] = ni;
      }
    }
    if (r - 1 >= 0) {
      const ni = cur - cols;
      if (walkable[ni] && distArr[ni] < 0) {
        distArr[ni] = nextD;
        prevArr[ni] = cur;
        queue[tail++] = ni;
      }
    }
  }
}

function pickNavWaypoint(state, myX, myY, targetX, targetY) {
  const nav = state.nav;
  if (!nav || state.walls.length === 0) return [targetX, targetY];
  if (!fastLineBlocked(state, myX, myY, targetX, targetY, 14.2)) {
    return [targetX, targetY];
  }
  const goalIdx = nearestWalkableIdx(state, nav, targetX, targetY);
  if (goalIdx < 0 || state.bfsDist[goalIdx] < 0) return [targetX, targetY];

  const chain = [];
  let cur = goalIdx;
  let guard = 0;
  while (cur >= 0 && guard++ < 1200) {
    const c = cur % nav.cols;
    const r = (cur - c) / nav.cols;
    chain.push([c * nav.cell + nav.cell * 0.5, r * nav.cell + nav.cell * 0.5]);
    cur = state.bfsPrev[cur];
  }
  if (chain.length === 0) return [targetX, targetY];
  if (chain.length === 1) return chain[0];

  const lastStepIdx = chain.length - 2;
  const startPullIdx = Math.max(0, chain.length - 16);
  for (let i = startPullIdx; i <= lastStepIdx; i++) {
    const pt = chain[i];
    if (!fastLineBlocked(state, myX, myY, pt[0], pt[1], 14.6)) {
      if (Math.hypot(pt[0] - myX, pt[1] - myY) >= 10 || i === lastStepIdx) {
        return pt;
      }
    }
  }
  return chain[lastStepIdx];
}

// ---------- 精确子步校验与高速解析射线扫描 ----------

function simulateShot(
  state,
  px,
  py,
  angDeg,
  enemies,
  enemyPred,
  myTrackX,
  myTrackY,
  dodgeTicks,
  muzzleOffset,
  bulletStep,
  bulletWallRSq,
  maxBounces,
  maxTicks,
) {
  const angR = angDeg * (Math.PI / 180);
  const cosA = Math.cos(angR);
  const sinA = Math.sin(angR);
  let bx = px + cosA * muzzleOffset;
  let by = py + sinA * muzzleOffset;

  if (bulletWallHit(state, bx, by, 42.25) !== 0) {
    return { selfHit: true };
  }

  let vx = cosA;
  let vy = sinA;
  let bounces = 0;
  const eCount = enemyPred.length;
  const hitLimitSq = 16.5 * 16.5;
  const selfLimitSq = 22.0 * 22.0;

  for (let t = 1; t <= maxTicks; t++) {
    let rem = bulletStep;
    let guard = 0;
    let alive = true;
    while (rem > 1e-6 && guard++ < 8) {
      const step = rem > 3 ? 3 : rem;
      const nx = bx + vx * step;
      const ny = by + vy * step;
      const hit = bulletWallHit(state, nx, ny, bulletWallRSq);
      if (hit !== 0) {
        bounces += 1;
        if (bounces > maxBounces || bounces > 3) {
          alive = false;
          break;
        }
        if (hit & 1) vx = -vx;
        if (hit & 2) vy = -vy;
        rem -= step;
        continue;
      }
      bx = nx;
      by = ny;
      rem -= step;

      if (bounces >= 1 && t <= 85) {
        const mx = t <= dodgeTicks ? myTrackX[t] : myTrackX[dodgeTicks];
        const my = t <= dodgeTicks ? myTrackY[t] : myTrackY[dodgeTicks];
        if ((bx - mx) ** 2 + (by - my) ** 2 < selfLimitSq) {
          return { selfHit: true };
        }
        if (t <= 36 && (bx - px) ** 2 + (by - py) ** 2 < 400) {
          return { selfHit: true };
        }
      }

      for (let ei = 0; ei < eCount; ei++) {
        const ep = enemyPred[ei];
        const dx = bx - ep.px[t];
        const dy = by - ep.py[t];
        const dSq = dx * dx + dy * dy;
        if (dSq < hitLimitSq) {
          return {
            selfHit: false,
            enemyId: ep.enemy.id,
            bounces,
            flightTicks: t,
            hitDist: Math.sqrt(dSq),
          };
        }
        if (t <= 22) {
          const e = ep.enemy;
          const d0Sq = (bx - e.x) ** 2 + (by - e.y) ** 2;
          if (d0Sq < hitLimitSq) {
            return {
              selfHit: false,
              enemyId: e.id,
              bounces,
              flightTicks: t,
              hitDist: Math.sqrt(d0Sq),
            };
          }
        }
      }
    }
    if (!alive) break;
  }
  return null;
}

function raycastShotFast(
  state,
  px,
  py,
  angDeg,
  enemies,
  enemyPred,
  muzzleOffset,
  bulletStep,
  bulletWallR,
  maxTicks,
  hitRadius,
) {
  const angR = angDeg * (Math.PI / 180);
  let dx = Math.cos(angR);
  let dy = Math.sin(angR);
  let ox = px + dx * muzzleOffset;
  let oy = py + dy * muzzleOffset;

  if (bulletWallHit(state, ox, oy, 42.25) !== 0) return null;

  const walls = state.walls;
  const maxDist = maxTicks * bulletStep;
  let traveled = 0;
  let bounces = 0;
  let lastWall = -1;
  const eCount = enemyPred.length;
  const hitLimitSq = hitRadius * hitRadius;

  while (traveled < maxDist && bounces <= 3) {
    const invX = dx !== 0 ? 1 / dx : 1e12;
    const invY = dy !== 0 ? 1 / dy : 1e12;
    let bestT = maxDist - traveled;
    let hitWallIdx = -1;

    for (let wi = 0; wi < walls.length; wi++) {
      if (wi === lastWall) continue;
      const w = walls[wi];
      const tx1 = (w.x1 - bulletWallR - ox) * invX;
      const tx2 = (w.x2 + bulletWallR - ox) * invX;
      const tminX = tx1 < tx2 ? tx1 : tx2;
      const tmaxX = tx1 < tx2 ? tx2 : tx1;

      const ty1 = (w.y1 - bulletWallR - oy) * invY;
      const ty2 = (w.y2 + bulletWallR - oy) * invY;
      const tminY = ty1 < ty2 ? ty1 : ty2;
      const tmaxY = ty1 < ty2 ? ty2 : ty1;

      const tEnter = tminX > tminY ? tminX : tminY;
      const tExit = tmaxX < tmaxY ? tmaxX : tmaxY;
      if (tExit >= 0 && tEnter <= tExit && tEnter >= 0 && tEnter < bestT) {
        bestT = tEnter;
        hitWallIdx = wi;
      }
    }

    let bestHit = null;
    let bestSegT = bestT + 1;
    for (let ei = 0; ei < eCount; ei++) {
      const ep = enemyPred[ei];
      const e = ep.enemy;
      let proj = (e.x - ox) * dx + (e.y - oy) * dy;
      if (proj < 0) proj = 0;
      else if (proj > bestT) proj = bestT;
      const approxTick = Math.min(maxTicks, Math.max(1, Math.round((traveled + proj) / bulletStep)));
      const ex = ep.px[approxTick];
      const ey = ep.py[approxTick];
      let proj2 = (ex - ox) * dx + (ey - oy) * dy;
      if (proj2 < 0) proj2 = 0;
      else if (proj2 > bestT) proj2 = bestT;
      const hx = ox + dx * proj2;
      const hy = oy + dy * proj2;
      const dSq = (hx - ex) ** 2 + (hy - ey) ** 2;
      if (dSq < hitLimitSq && proj2 < bestSegT) {
        bestSegT = proj2;
        bestHit = {
          enemyId: e.id,
          bounces,
          flightTicks: approxTick,
          hitDist: Math.sqrt(dSq),
        };
      }
    }
    if (bestHit) return bestHit;

    if (bounces >= 1) {
      const projMe = (px - ox) * dx + (py - oy) * dy;
      if (projMe >= 0 && projMe <= bestT) {
        const mx = ox + dx * projMe;
        const my = oy + dy * projMe;
        if ((mx - px) ** 2 + (my - py) ** 2 < 400) return null;
      }
    }

    if (hitWallIdx < 0) break;
    ox += dx * bestT;
    oy += dy * bestT;
    traveled += bestT;
    bounces += 1;
    lastWall = hitWallIdx;
    if (walls[hitWallIdx].isVert) dx = -dx;
    else dy = -dy;
  }
  return null;
}

function findBestAimAngleFast(
  state,
  me,
  enemies,
  enemyPred,
  primaryTarget,
  muzzleOffset,
  bulletStep,
  bulletWallR,
  maxTicks,
) {
  const candidates = [];
  const RAD2DEG = 180 / Math.PI;

  // 1. 直接角度与提前量角度
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    candidates.push(normDeg(Math.atan2(e.y - me.y, e.x - me.x) * RAD2DEG));
    const leadT = Math.min(maxTicks, Math.max(1, Math.round(e.distance / bulletStep)));
    const ep = enemyPred[ei];
    candidates.push(normDeg(Math.atan2(ep.py[leadT] - me.y, ep.px[leadT] - me.x) * RAD2DEG));
  }

  // 2. 同侧墙体单反弹镜像角
  const walls = state.walls;
  const tLead = Math.min(maxTicks, Math.max(1, Math.round(primaryTarget.distance / bulletStep)));
  let pPredX = primaryTarget.x;
  let pPredY = primaryTarget.y;
  for (let ei = 0; ei < enemyPred.length; ei++) {
    if (enemyPred[ei].enemy.id === primaryTarget.id) {
      pPredX = enemyPred[ei].px[tLead];
      pPredY = enemyPred[ei].py[tLead];
      break;
    }
  }
  for (let wi = 0; wi < walls.length; wi++) {
    const w = walls[wi];
    if (w.isHoriz) {
      if ((me.y - w.y1) * (pPredY - w.y1) > 0) {
        candidates.push(normDeg(Math.atan2(2 * w.y1 - pPredY - me.y, pPredX - me.x) * RAD2DEG));
      }
    } else if (w.isVert) {
      if ((me.x - w.x1) * (pPredX - w.x1) > 0) {
        candidates.push(normDeg(Math.atan2(pPredY - me.y, 2 * w.x1 - pPredX - me.x) * RAD2DEG));
      }
    }
  }

  // 3. 18 射线交替全向扫描（每 2 tick 覆盖全 36 向）
  const phase = (state.tickCount & 1) * 10;
  for (let a = phase; a < 360; a += 20) {
    candidates.push(a);
  }

  let best = null;
  let bestScore = -Infinity;
  const tested = [];

  for (let ci = 0; ci < candidates.length; ci++) {
    const ang = candidates[ci];
    let dup = false;
    for (let k = 0; k < tested.length; k++) {
      if (Math.abs(angleDiff(ang, tested[k])) < 0.8) {
        dup = true;
        break;
      }
    }
    if (dup) continue;
    tested.push(ang);

    const res = raycastShotFast(
      state,
      me.x,
      me.y,
      ang,
      enemies,
      enemyPred,
      muzzleOffset,
      bulletStep,
      bulletWallR,
      85,
      16.5,
    );
    if (!res) continue;
    const turnCost = Math.abs(angleDiff(me.angle, ang));
    const score =
      1500 -
      res.bounces * 260 -
      res.flightTicks * 6 -
      res.hitDist * 14 -
      turnCost * 2.5 +
      (res.enemyId === primaryTarget.id ? 80 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = {
        angle: ang,
        bounces: res.bounces,
        flightTicks: res.flightTicks,
        hitDist: res.hitDist,
        enemyId: res.enemyId,
      };
    }
  }

  return best;
}
