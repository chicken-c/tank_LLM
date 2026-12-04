/**
 * 策略名称：gemini-4-hydrogen-r1
 * 核心逻辑说明：
 * 1. 怎样识别一次可命中的直射：
 *    先确定本 tick 行动并预测转向与移动后的最终炮口位姿（含贴墙与近距离反弹不自伤校验），
 *    再沿弹道子步推演，同时对照敌车在子弹飞行时间内的多种可达动作（停车、全速前进、全速倒车、
 *    半速前进、半速倒车及去抖动平滑预测）；当命中全部或多数可达动作（车头/车尾对准、近距必中、
 *    或覆盖摆动中心）且炮口安全时，立即开火。
 * 2. 近距离对峙时怎样打破：
 *    记录 220px 内有射线却未开火的持续时间与总静默时间；一旦进入近距对峙或读秒阶段，
 *    停止原地对称左右横摆，改为切向绕行到敌车车尾/车头轴线或趁敌车冷却窗口压近到必中距离，
 *    同时保持炮管随动，对准即开火。
 * 3. 没有射机时怎样换位：
 *    通过 16px BFS 寻路与视线拉直绕开掩体；若被掩体长期阻挡或原地往返，选定掩体一侧的绕行点
 *    并锁定绕行方向，在无新来弹威胁或路线失效前不来回换边，快速切出无遮挡射界。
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
  state.trackX = new Float32Array(65);
  state.trackY = new Float32Array(65);
  state.myCdTicks = 0;
  state.lastFired = false;
  state.enemyCd = {};
  state.enemyHist = {};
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
  state.targetId = null;
  state.targetLockTicks = 0;
  state.closeQuietTicks = 0;
  state.noFireTicks = 0;
  state.noLosTicks = 0;
  state.breakStandoffTicks = 0;
  state.breakDir = 1;
  state.flankSide = 0;
  state.flankLockTicks = 0;
  state.flankTargetX = null;
  state.flankTargetY = null;
  state.lastThr = 0;
  state.lastTrn = 0;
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
    updateEnemyHistory(state, e, moveStep);
  }

  // 卡住与原地停滞检测
  if (state.lastX !== null) {
    const moved = Math.hypot(me.x - state.lastX, me.y - state.lastY);
    if (me.throttle !== 'stop' && moved < 0.45) state.stuckTicks += 1;
    else state.stuckTicks = 0;
  }
  state.lastX = me.x;
  state.lastY = me.y;

  if (state.anchorX === null || Math.hypot(me.x - state.anchorX, me.y - state.anchorY) > 10) {
    state.anchorX = me.x;
    state.anchorY = me.y;
    state.anchorTicks = 0;
  } else {
    state.anchorTicks += 1;
  }
  if (state.aimLockout > 0) state.aimLockout -= 1;
  if (state.targetLockTicks > 0) state.targetLockTicks -= 1;
  if (state.flankLockTicks > 0) state.flankLockTicks -= 1;
  if (state.breakStandoffTicks > 0) state.breakStandoffTicks -= 1;

  state.strafeTimer = (state.strafeTimer || 0) + 1;
  if (state.strafeTimer >= 34) {
    state.strafeTimer = 0;
    if (state.breakStandoffTicks <= 0) state.strafeDir = -state.strafeDir;
  }

  if (state.unstuckTicks > 0) {
    state.unstuckTicks -= 1;
  } else if (state.stuckTicks >= 14) {
    state.stuckTicks = 0;
    state.unstuckTicks = 18;
    state.flankLockTicks = 0;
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
  const myReach = moveStep * DODGE_TICKS + 38;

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

  // 2. 为每个存活敌人生成多动作可达预测集（停车/全速前进/全速倒车/半速进退/去抖平滑）
  const AIM_TICKS = 96;
  const enemyPred = buildEnemyPredictions(state, enemies, AIM_TICKS, moveStep, tankWallRSq, DEG2RAD);

  // 3. 16px 单源 BFS 寻路与带粘滞性的目标选择（避免混战每帧换目标）
  const nav = state.nav;
  let primaryTarget = enemies[0];
  let bestTargetScore = Infinity;
  const targetScores = new Float64Array(enemies.length);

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
      if (hasLOS && e.distance < 380) score -= 170;
      if (enemies.length > 1 && (state.enemyCd[e.id] || 0) > 8) score -= 45;
      score += Math.abs(e.bearing_deg || 0) * 0.45;
      if (e.id === state.targetId) score -= 95;
      targetScores[ei] = score;
      if (score < bestTargetScore) {
        bestTargetScore = score;
        primaryTarget = e;
      }
    }
  } else {
    for (let ei = 0; ei < enemies.length; ei++) {
      const e = enemies[ei];
      let score = Math.hypot(e.x - me.x, e.y - me.y) + Math.abs(e.bearing_deg || 0) * 0.4;
      if (e.id === state.targetId) score -= 90;
      targetScores[ei] = score;
      if (score < bestTargetScore) {
        bestTargetScore = score;
        primaryTarget = e;
      }
    }
  }

  if (state.targetId !== primaryTarget.id) {
    state.targetId = primaryTarget.id;
    state.targetLockTicks = 24;
  }

  const targetDist = Math.hypot(primaryTarget.x - me.x, primaryTarget.y - me.y);
  const targetLOS = state.walls.length === 0
    ? true
    : !fastLineBlocked(state, me.x, me.y, primaryTarget.x, primaryTarget.y, 5);

  // 更新对峙/静默/无射线计数
  let anyCloseLOS = false;
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d <= 220 && (state.walls.length === 0 || !fastLineBlocked(state, me.x, me.y, e.x, e.y, 4))) {
      anyCloseLOS = true;
      break;
    }
  }
  if (state.lastFired) {
    state.closeQuietTicks = 0;
    state.noFireTicks = 0;
    state.breakStandoffTicks = 0;
  } else {
    state.noFireTicks += 1;
    if (anyCloseLOS) state.closeQuietTicks += 1;
    else state.closeQuietTicks = Math.max(0, state.closeQuietTicks - 2);
  }
  if (targetLOS) {
    state.noLosTicks = 0;
    state.flankLockTicks = 0;
    state.flankSide = 0;
  } else {
    state.noLosTicks += 1;
  }

  const timeLeft = obs.time_left !== undefined ? obs.time_left : 60;
  const closeQuietLimit = timeLeft < 18 ? 42 : 75;
  if ((state.closeQuietTicks >= closeQuietLimit || state.noFireTicks >= 200) && state.breakStandoffTicks <= 0) {
    state.breakStandoffTicks = 110;
    state.breakDir = pickBreakDirection(state, me, primaryTarget, tankWallRSq);
    state.strafeDir = state.breakDir;
  }

  // 掩体阻挡换位：选定一侧绕出射线，无失败证据前不下一 tick 换边
  const navPoint = pickNavWaypointCommitted(
    state,
    me,
    primaryTarget,
    targetLOS,
    tankWallRSq,
    arenaW,
    arenaH,
  );
  const navAngleDeg = Math.atan2(navPoint[1] - me.y, navPoint[0] - me.x) * RAD2DEG;

  // 若在无直视时长时间原地徘徊，屏蔽低收益远距反弹诱惑并脱困
  if (!targetLOS && (state.anchorTicks >= 24 || state.noLosTicks >= 110)) {
    state.aimLockout = 36;
    if (state.anchorTicks >= 38 && state.unstuckTicks <= 0) {
      state.anchorTicks = 0;
      state.unstuckTicks = 16;
      const angR2 = me.angle * DEG2RAD;
      const fwdOpen2 = !hitsWall(state, me.x + Math.cos(angR2) * 28, me.y + Math.sin(angR2) * 28, tankWallRSq);
      const bwdOpen2 = !hitsWall(state, me.x - Math.cos(angR2) * 28, me.y - Math.sin(angR2) * 28, tankWallRSq);
      state.unstuckThrottle = fwdOpen2 ? 1 : (bwdOpen2 ? -1 : -1);
      state.unstuckTurn = angleDiff(me.angle, navAngleDeg) >= 0 ? 1 : -1;
    }
  }

  // 4. 搜索最佳瞄准角（纳入直射中心、可达中点、平滑提前量及单反弹镜像角）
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

  // 5. 预筛选可开火转向（放宽半径以涵盖本 tick 移动后的位姿偏移，最终以统一校验为准）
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
        21.0,
      );
      if (fastCheck) turnHitHint[ri] = true;
    }
  }

  // 6. 评估全部 9 种控制组合（先选出最优移动+转向，再对该动作结束时的位姿做统一开火判定）
  const THROTTLE_LIST = [1, -1, 0];
  const isFFA = enemies.length >= 2;
  const myStartAngRad = me.angle * DEG2RAD;
  const meClearance = minWallDist(state, me.x, me.y);
  const primaryCd = state.enemyCd[primaryTarget.id] || 0;
  const inStandoffBreak = state.breakStandoffTicks > 0;

  const threatEnemies = [];
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    if (e.distance > 480) continue;
    if ((state.enemyCd[e.id] || 0) > 6) continue;
    if (state.walls.length === 0 || !fastLineBlocked(state, e.x, e.y, me.x, me.y, 4)) {
      const angToMe = Math.atan2(me.y - e.y, me.x - e.x) * RAD2DEG;
      const off = Math.abs(angleDiff(e.angle, angToMe));
      if (off < 24) threatEnemies.push({ e, off });
    }
  }

  // 计算对峙打破时的强迫切向/绕后目标点
  let attackFlankPt = null;
  if (targetLOS && (inStandoffBreak || primaryCd >= 8)) {
    attackFlankPt = pickAttackPosition(state, me, primaryTarget, tankWallRSq, arenaW, arenaH, state.breakDir);
  }

  let bestAction = null;
  let bestTotalScore = -Infinity;
  const trackX = state.trackX;
  const trackY = state.trackY;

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

      // 躲弹评分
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

      // 开火射机评估（先判可否在本 tick 命中，以便与不可躲避的近距离来弹权衡）
      let candidateShot = null;
      let fireBonus = 0;
      if (me.canFire && turnHitHint[ri]) {
        candidateShot = evaluateShot(
          state,
          t1X,
          t1Y,
          t1AngDeg,
          enemyPred,
          trackX,
          trackY,
          DODGE_TICKS,
          muzzleOffset,
          bulletStep,
          bulletWallRSq,
          maxBounces,
          AIM_TICKS,
          ownBulletCount,
          inStandoffBreak,
        );
        if (candidateShot) {
          fireBonus =
            5200 -
            candidateShot.bounces * 420 -
            candidateShot.flightTicks * 7 -
            candidateShot.hitDist * 16 +
            candidateShot.coverCount * 140;
        }
      }

      // 推论 C & 胜负规则：太近的来弹（≤11 ticks ≈ 58px）难以躲避，
      // 且若能在来弹前先命中唯一对手则直接获胜，此时绝不为了微弱延迟命中而放弃开火！
      const canWinRace =
        !isFFA &&
        candidateShot &&
        candidateShot.bounces === 0 &&
        candidateShot.flightTicks < firstHitTick - 1;
      const unpreventableCloseBullet = firstHitTick <= 11;

      if (firstHitTick <= 24) {
        if (canWinRace || unpreventableCloseBullet) {
          dodgeScore -= 50000 - firstHitTick * 200;
        } else {
          dodgeScore -= 1e8 - firstHitTick * 1e5;
        }
      } else if (firstHitTick <= 45) {
        dodgeScore -= 90000 / firstHitTick;
      } else if (firstHitTick <= DODGE_TICKS) {
        dodgeScore -= 25000 / firstHitTick;
      }
      if (minClearance < 30 && !unpreventableCloseBullet) {
        dodgeScore -= (30 - minClearance) * 140;
      }

      // 仅当我们本 tick 没有现成直射时，才适度避开敌人刚对准的炮口线
      if (!candidateShot || candidateShot.bounces > 0) {
        const t8X = trackX[8];
        const t8Y = trackY[8];
        for (let ti2 = 0; ti2 < threatEnemies.length; ti2++) {
          const te = threatEnemies[ti2].e;
          const angToFuture = Math.atan2(t8Y - te.y, t8X - te.x) * RAD2DEG;
          const offFuture = Math.abs(angleDiff(te.angle, angToFuture));
          if (offFuture < 15) dodgeScore -= (15 - offFuture) * 20;
        }
      }

      // 避开贴脸撞车与混战交叉点（进入必中破局时允许压近到 40px）
      const t12X = trackX[12];
      const t12Y = trackY[12];
      const minBodyGap = inStandoffBreak || primaryCd >= 8 ? 36 : 46;
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        const ed = Math.hypot(t12X - e.x, t12Y - e.y);
        if (ed < minBodyGap && timeLeft > 8) dodgeScore -= (minBodyGap - ed) * 22;
        if (isFFA && ed < 160 && e.id !== primaryTarget.id) dodgeScore -= (160 - ed) * 1.5;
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
        ((bestShot.bounces === 1 && bestShot.flightTicks <= 75 && ownBulletCount < 3 && aimOff <= 68) ||
          (bestShot.bounces === 2 && me.canFire && bestShot.flightTicks <= 70 && ownBulletCount < 2 && aimOff <= 30));

      const useAimTurn =
        bestShot &&
        ((bestShot.bounces === 0 && (aimOff <= 135 || targetDist < 360 || targetLOS)) ||
          bankShotAllowed);

      if (useAimTurn) {
        const aimWeight = me.canFire || state.myCdTicks <= 12 ? 6.8 : 4.6;
        tacticalScore -= aimOff * aimWeight;
      } else {
        const navTurnOff = Math.abs(angleDiff(t1AngDeg, navAngleDeg));
        tacticalScore -= navTurnOff * 3.0;
      }

      const dNow = Math.hypot(me.x - navPoint[0], me.y - navPoint[1]);
      const dFuture = Math.hypot(t10X - navPoint[0], t10Y - navPoint[1]);
      const progress = dNow - dFuture;

      if (!targetLOS) {
        const navAngDiffNow = Math.abs(angleDiff(me.angle, navAngleDeg));
        if (navAngDiffNow > 85 && meClearance < 26 && !useAimTurn) {
          if (thr === 0) tacticalScore += 35;
        } else {
          tacticalScore += progress * 6.0;
          if (thr === 0) tacticalScore -= 32;
        }
      } else if (attackFlankPt && (inStandoffBreak || primaryCd >= 10)) {
        // 敌车冷却窗口或对峙破局：主动切向绕轴或压近到必中距离
        const fNow = Math.hypot(me.x - attackFlankPt[0], me.y - attackFlankPt[1]);
        const fFut = Math.hypot(t10X - attackFlankPt[0], t10Y - attackFlankPt[1]);
        tacticalScore += (fNow - fFut) * 5.2;
        if (thr === 0 && aimOff > 8) tacticalScore -= 24;
      } else {
        // 正常有射线交战：若大角度转向中且距离适中，短暂停车稳定完成瞄准，不来回抖动或把炮管转偏
        const idealMin = timeLeft < 18 ? 65 : (isFFA ? 175 : (primaryCd >= 6 ? 78 : 135));
        const idealMax = timeLeft < 18 ? 130 : (isFFA ? 275 : 235);
        const eDistFuture = Math.hypot(t10X - primaryTarget.x, t10Y - primaryTarget.y);

        if (targetDist < idealMin && primaryCd < 6 && !inStandoffBreak) {
          tacticalScore += (eDistFuture - targetDist) * 4.5;
        } else if (targetDist > idealMax) {
          tacticalScore += progress * 4.6;
        } else if (aimOff > 12) {
          if (thr === 0) tacticalScore += 22;
        } else {
          if (thr === 0) {
            tacticalScore -= 30;
          } else {
            const losX = (primaryTarget.x - me.x) / (targetDist || 1);
            const losY = (primaryTarget.y - me.y) / (targetDist || 1);
            const perpX = -losY * state.strafeDir;
            const perpY = losX * state.strafeDir;
            const lateral = (t10X - me.x) * perpX + (t10Y - me.y) * perpY;
            tacticalScore += lateral * 2.4;
          }
        }
      }

      if (state.unstuckTicks > 0) {
        if (thr === state.unstuckThrottle) tacticalScore += 800;
        if (trn === state.unstuckTurn) tacticalScore += 600;
      }

      // 动作平滑迟滞：避免同一局面下前/后或左/右每 tick 来回翻转
      if (thr === state.lastThr) tacticalScore += 4.0;
      if (trn === state.lastTrn && aimOff > 5) tacticalScore += 2.5;
      if (trn === 0) tacticalScore += 0.6;

      const totalScore = dodgeScore + fireBonus + tacticalScore;
      if (totalScore > bestTotalScore) {
        bestTotalScore = totalScore;
        bestAction = { thr, trn, t1X, t1Y, t1AngDeg, candidateShot };
      }
    }
  }

  if (!bestAction) return idle;

  // 7. 统一开火判定：基于最终选定行动预测本 tick 结束后的真实位姿（转向+移动后开火）
  let fire = false;
  if (me.canFire) {
    let finalShot = bestAction.candidateShot;
    if (!finalShot) {
      // 无论刚才是否走入躲弹/寻路/脱困分支，统一复检最终炮口位姿能否安全命中
      finalShot = evaluateShot(
        state,
        bestAction.t1X,
        bestAction.t1Y,
        bestAction.t1AngDeg,
        enemyPred,
        trackX,
        trackY,
        DODGE_TICKS,
        muzzleOffset,
        bulletStep,
        bulletWallRSq,
        maxBounces,
        AIM_TICKS,
        ownBulletCount,
        inStandoffBreak,
      );
    }
    fire = Boolean(finalShot);
  }

  state.lastFired = fire;
  state.lastThr = bestAction.thr;
  state.lastTrn = bestAction.trn;

  return {
    up: bestAction.thr === 1,
    down: bestAction.thr === -1,
    left: bestAction.trn === -1,
    right: bestAction.trn === 1,
    fire,
  };
}

// ---------- 敌车运动历史与多动作可达预测 ----------

function updateEnemyHistory(state, e, moveStep) {
  let h = state.enemyHist[e.id];
  if (!h) {
    h = {
      ringX: new Float32Array(12),
      ringY: new Float32Array(12),
      idx: 0,
      count: 0,
      smoothVx: 0,
      smoothVy: 0,
      dithering: false,
      reversals: 0,
      lastSpdSign: 0,
    };
    state.enemyHist[e.id] = h;
  }
  const prevIdx = (h.idx + 11) % 12;
  if (h.count > 0) {
    const ivx = e.x - h.ringX[prevIdx];
    const ivy = e.y - h.ringY[prevIdx];
    h.smoothVx = h.smoothVx * 0.72 + ivx * 0.28;
    h.smoothVy = h.smoothVy * 0.72 + ivy * 0.28;
  }
  h.ringX[h.idx] = e.x;
  h.ringY[h.idx] = e.y;
  h.idx = (h.idx + 1) % 12;
  if (h.count < 12) h.count += 1;

  const spdSign = e.speed > 5 ? 1 : (e.speed < -5 ? -1 : 0);
  if (spdSign !== 0 && h.lastSpdSign !== 0 && spdSign !== h.lastSpdSign) {
    h.reversals = Math.min(8, h.reversals + 2);
  } else if (h.reversals > 0) {
    h.reversals -= 0.15;
  }
  if (spdSign !== 0) h.lastSpdSign = spdSign;

  if (h.count >= 8) {
    const oldIdx = (h.idx + 12 - h.count) % 12;
    const net = Math.hypot(e.x - h.ringX[oldIdx], e.y - h.ringY[oldIdx]);
    const maxPossible = (h.count - 1) * moveStep;
    const ratio = maxPossible > 1 ? net / maxPossible : 1;
    h.dithering = h.reversals >= 1.5 || ratio < 0.42;
  } else {
    h.dithering = false;
  }
}

function buildEnemyPredictions(state, enemies, aimTicks, moveStep, tankWallRSq, DEG2RAD) {
  const preds = [];
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const h = state.enemyHist[e.id];
    const len = aimTicks + 1;
    const fwdX = new Float32Array(len);
    const fwdY = new Float32Array(len);
    const bwdX = new Float32Array(len);
    const bwdY = new Float32Array(len);
    const smX = new Float32Array(len);
    const smY = new Float32Array(len);

    const eAng = (e.angle || 0) * DEG2RAD;
    const cosE = Math.cos(eAng);
    const sinE = Math.sin(eAng);

    let fx = e.x, fy = e.y;
    let bx = e.x, by = e.y;
    let sx = e.x, sy = e.y;
    let sAng = eAng;
    const eTurnDir = e.turn === 'left' ? -1 : (e.turn === 'right' ? 1 : 0);
    const turnStepRad = 150 * (1 / 60) * DEG2RAD;
    const isDither = h ? h.dithering : false;
    const smoothSpeedRatio = h
      ? (isDither ? 0 : Math.max(-1, Math.min(1, ((h.smoothVx * cosE + h.smoothVy * sinE) / moveStep))))
      : (e.speed > 5 ? 1 : (e.speed < -5 ? -1 : 0));

    fwdX[0] = e.x; fwdY[0] = e.y;
    bwdX[0] = e.x; bwdY[0] = e.y;
    smX[0] = e.x; smY[0] = e.y;

    for (let t = 1; t <= aimTicks; t++) {
      // 正向可达边界
      const fnx = fx + cosE * moveStep;
      if (!hitsWall(state, fnx, fy, tankWallRSq)) fx = fnx;
      const fny = fy + sinE * moveStep;
      if (!hitsWall(state, fx, fny, tankWallRSq)) fy = fny;
      fwdX[t] = fx;
      fwdY[t] = fy;

      // 反向可达边界
      const bnx = bx - cosE * moveStep;
      if (!hitsWall(state, bnx, by, tankWallRSq)) bx = bnx;
      const bny = by - sinE * moveStep;
      if (!hitsWall(state, bx, bny, tankWallRSq)) by = bny;
      bwdX[t] = bx;
      bwdY[t] = by;

      // 平滑预测（敌车抖动时不追瞬时速度，回落到可达中点附近）
      if (eTurnDir !== 0 && t <= 10 && !isDither) sAng += eTurnDir * turnStepRad;
      if (Math.abs(smoothSpeedRatio) > 0.18) {
        const stepS = smoothSpeedRatio * moveStep;
        const snx = sx + Math.cos(sAng) * stepS;
        if (!hitsWall(state, snx, sy, tankWallRSq)) sx = snx;
        const sny = sy + Math.sin(sAng) * stepS;
        if (!hitsWall(state, sx, sny, tankWallRSq)) sy = sny;
      }
      smX[t] = sx;
      smY[t] = sy;
    }

    preds.push({
      enemy: e,
      dithering: isDither,
      cosE,
      sinE,
      fwdX,
      fwdY,
      bwdX,
      bwdY,
      smX,
      smY,
    });
  }
  return preds;
}

// ---------- 对峙破局与掩体绕侧选点 ----------

function pickBreakDirection(state, me, target, tankWallRSq) {
  const angToT = Math.atan2(target.y - me.y, target.x - me.x);
  const leftX = me.x + Math.cos(angToT - Math.PI * 0.5) * 48;
  const leftY = me.y + Math.sin(angToT - Math.PI * 0.5) * 48;
  const rightX = me.x + Math.cos(angToT + Math.PI * 0.5) * 48;
  const rightY = me.y + Math.sin(angToT + Math.PI * 0.5) * 48;
  const leftClear = !hitsWall(state, leftX, leftY, tankWallRSq) && !fastLineBlocked(state, me.x, me.y, leftX, leftY, 12);
  const rightClear = !hitsWall(state, rightX, rightY, tankWallRSq) && !fastLineBlocked(state, me.x, me.y, rightX, rightY, 12);
  if (leftClear && !rightClear) return -1;
  if (rightClear && !leftClear) return 1;
  return state.strafeDir || 1;
}

function pickAttackPosition(state, me, target, tankWallRSq, arenaW, arenaH, breakDir) {
  const eAng = (target.angle || 0) * (Math.PI / 180);
  const rearDist = 66;
  const rx = Math.max(26, Math.min(arenaW - 26, target.x - Math.cos(eAng) * rearDist));
  const ry = Math.max(26, Math.min(arenaH - 26, target.y - Math.sin(eAng) * rearDist));
  if (!hitsWall(state, rx, ry, tankWallRSq) && !fastLineBlocked(state, me.x, me.y, rx, ry, 12)) {
    return [rx, ry];
  }
  // 车尾不可达则压近到必中距离（~58px）并带固定侧向偏移，打破原地对称对峙
  const toMe = Math.atan2(me.y - target.y, me.x - target.x) + breakDir * 0.55;
  const ax = Math.max(26, Math.min(arenaW - 26, target.x + Math.cos(toMe) * 58));
  const ay = Math.max(26, Math.min(arenaH - 26, target.y + Math.sin(toMe) * 58));
  if (!hitsWall(state, ax, ay, tankWallRSq)) return [ax, ay];
  return [target.x, target.y];
}

function pickNavWaypointCommitted(state, me, target, targetLOS, tankWallRSq, arenaW, arenaH) {
  if (targetLOS || state.walls.length === 0) return [target.x, target.y];

  if (
    state.flankLockTicks > 0 &&
    state.flankTargetX !== null &&
    Math.hypot(me.x - state.flankTargetX, me.y - state.flankTargetY) > 22
  ) {
    if (!fastLineBlocked(state, me.x, me.y, state.flankTargetX, state.flankTargetY, 13.5)) {
      return [state.flankTargetX, state.flankTargetY];
    }
  }

  // 检查是否被单段短掩体挡住，若是且在原地停留/往返，选定掩体一侧绕出并锁定方向
  const blockingWall = findFirstBlockingWall(state, me.x, me.y, target.x, target.y, 12);
  if (blockingWall && (state.noLosTicks >= 20 || state.anchorTicks >= 15)) {
    const pad = 34;
    let c1x, c1y, c2x, c2y;
    if (blockingWall.isHoriz) {
      c1x = Math.max(28, blockingWall.x1 - pad);
      c1y = blockingWall.y1;
      c2x = Math.min(arenaW - 28, blockingWall.x2 + pad);
      c2y = blockingWall.y1;
    } else {
      c1x = blockingWall.x1;
      c1y = Math.max(28, blockingWall.y1 - pad);
      c2x = blockingWall.x1;
      c2y = Math.min(arenaH - 28, blockingWall.y2 + pad);
    }
    const ok1 =
      !hitsWall(state, c1x, c1y, tankWallRSq) &&
      !fastLineBlocked(state, me.x, me.y, c1x, c1y, 13.5);
    const ok2 =
      !hitsWall(state, c2x, c2y, tankWallRSq) &&
      !fastLineBlocked(state, me.x, me.y, c2x, c2y, 13.5);

    if (ok1 || ok2) {
      const d1 = ok1
        ? Math.hypot(me.x - c1x, me.y - c1y) + Math.hypot(c1x - target.x, c1y - target.y)
        : Infinity;
      const d2 = ok2
        ? Math.hypot(me.x - c2x, me.y - c2y) + Math.hypot(c2x - target.x, c2y - target.y)
        : Infinity;

      let chosen = 0;
      if (state.flankSide === -1 && ok1) chosen = -1;
      else if (state.flankSide === 1 && ok2) chosen = 1;
      else chosen = d1 <= d2 ? -1 : 1;

      state.flankSide = chosen;
      state.flankTargetX = chosen === -1 ? c1x : c2x;
      state.flankTargetY = chosen === -1 ? c1y : c2y;
      state.flankLockTicks = 85;
      return [state.flankTargetX, state.flankTargetY];
    }
  }

  return pickNavWaypoint(state, me.x, me.y, target.x, target.y);
}

function findFirstBlockingWall(state, x1, y1, x2, y2, margin) {
  const walls = state.walls;
  const r = margin + 4;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const invX = dx !== 0 ? 1 / dx : 1e12;
  const invY = dy !== 0 ? 1 / dy : 1e12;
  let bestT = 2;
  let bestW = null;
  for (let i = 4; i < walls.length; i++) {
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
    if (tEnter <= tExit && tExit > 0.02 && tEnter <= 1 && tEnter < bestT) {
      bestT = tEnter;
      bestW = w;
    }
  }
  return bestW;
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
  const navWallRSq = (tankRadius + 0.6 + wallHalf) ** 2;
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

// ---------- 统一开火判定（多动作可达集校验 + 防自伤） ----------

function evaluateShot(
  state,
  px,
  py,
  angDeg,
  enemyPred,
  myTrackX,
  myTrackY,
  dodgeTicks,
  muzzleOffset,
  bulletStep,
  bulletWallRSq,
  maxBounces,
  maxTicks,
  ownBulletCount,
  inStandoffBreak,
) {
  const shot = simulateShotMulti(
    state,
    px,
    py,
    angDeg,
    enemyPred,
    myTrackX,
    myTrackY,
    dodgeTicks,
    muzzleOffset,
    bulletStep,
    bulletWallRSq,
    maxBounces,
    maxTicks,
  );
  if (!shot || shot.selfHit) return null;

  if (shot.bounces === 0) {
    // 直射绝不受场上已有子弹数限制，冷却全权由引擎裁决
    if (shot.coverCount >= 3) return shot;
    if (shot.hitSmooth && (shot.coverCount >= 2 || shot.flightTicks <= 48 || shot.hitDist < 14.5)) {
      return shot;
    }
    if (shot.hitStop && shot.coverCount >= 2 && (shot.flightTicks <= 32 || inStandoffBreak)) {
      return shot;
    }
    return null;
  }

  // 反弹射击校验：需安全不自伤且具备一定确定性
  if (shot.bounces === 1 && shot.flightTicks <= 78 && ownBulletCount < 3) {
    if (shot.coverCount >= 2 || (shot.hitSmooth && shot.hitDist < 14.5)) return shot;
  } else if (shot.bounces === 2 && shot.flightTicks <= 76 && ownBulletCount < 2) {
    if (shot.hitSmooth && shot.hitDist < 12.4) return shot;
  } else if (shot.bounces === 3 && shot.flightTicks <= 64 && ownBulletCount < 1) {
    if (shot.hitSmooth && shot.hitDist < 10.2) return shot;
  }
  return null;
}

function simulateShotMulti(
  state,
  px,
  py,
  angDeg,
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

  // 确认炮口未嵌墙
  if (bulletWallHit(state, bx, by, 56) !== 0) {
    return { selfHit: true };
  }

  let vx = cosA;
  let vy = sinA;
  let bounces = 0;
  const eCount = enemyPred.length;
  const hitLimitSq = 17.3 * 17.3;
  const selfLimitSq = 21.8 * 21.8;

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
        const e = ep.enemy;
        // 粗略半径过滤：只有靠近敌车最大可达包络时才展开 5 种假设动作检验
        const coarseR = 22 + t * 1.9;
        if ((bx - e.x) ** 2 + (by - e.y) ** 2 > coarseR * coarseR) continue;

        const fx = ep.fwdX[t];
        const fy = ep.fwdY[t];
        const bkx = ep.bwdX[t];
        const bky = ep.bwdY[t];
        const hfx = (e.x + fx) * 0.5;
        const hfy = (e.y + fy) * 0.5;
        const hbx = (e.x + bkx) * 0.5;
        const hby = (e.y + bky) * 0.5;
        const sx = ep.smX[t];
        const sy = ep.smY[t];

        const dStopSq = (bx - e.x) ** 2 + (by - e.y) ** 2;
        const dFwdSq = (bx - fx) ** 2 + (by - fy) ** 2;
        const dBwdSq = (bx - bkx) ** 2 + (by - bky) ** 2;
        const dHFSq = (bx - hfx) ** 2 + (by - hfy) ** 2;
        const dHBSq = (bx - hbx) ** 2 + (by - hby) ** 2;
        const dSmSq = (bx - sx) ** 2 + (by - sy) ** 2;

        let coverCount = 0;
        const hitStop = dStopSq < hitLimitSq;
        if (hitStop) coverCount += 1;
        if (dFwdSq < hitLimitSq) coverCount += 1;
        if (dBwdSq < hitLimitSq) coverCount += 1;
        if (dHFSq < hitLimitSq) coverCount += 1;
        if (dHBSq < hitLimitSq) coverCount += 1;
        const hitSmooth = dSmSq < hitLimitSq;

        if (coverCount >= 2 || hitSmooth) {
          const minSq = Math.min(dStopSq, dSmSq, dHFSq, dHBSq);
          return {
            selfHit: false,
            enemyId: e.id,
            bounces,
            flightTicks: t,
            hitDist: Math.sqrt(minSq),
            coverCount,
            hitStop,
            hitSmooth,
          };
        }
      }
    }
    if (!alive) break;
  }
  return null;
}

// ---------- 高速解析射线扫描 ----------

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

  if (bulletWallHit(state, ox, oy, 52) !== 0) return null;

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

      // 检查可达线段中点与平滑预测点
      const midX = (ep.fwdX[approxTick] + ep.bwdX[approxTick]) * 0.5;
      const midY = (ep.fwdY[approxTick] + ep.bwdY[approxTick]) * 0.5;
      const smX = ep.smX[approxTick];
      const smY = ep.smY[approxTick];

      let pMid = (midX - ox) * dx + (midY - oy) * dy;
      if (pMid < 0) pMid = 0;
      else if (pMid > bestT) pMid = bestT;
      const dMidSq = (ox + dx * pMid - midX) ** 2 + (oy + dy * pMid - midY) ** 2;

      let pSm = (smX - ox) * dx + (smY - oy) * dy;
      if (pSm < 0) pSm = 0;
      else if (pSm > bestT) pSm = bestT;
      const dSmSq = (ox + dx * pSm - smX) ** 2 + (oy + dy * pSm - smY) ** 2;

      const minSq = dMidSq < dSmSq ? dMidSq : dSmSq;
      const useT = dMidSq < dSmSq ? pMid : pSm;
      if (minSq < hitLimitSq && useT < bestSegT) {
        bestSegT = useT;
        bestHit = {
          enemyId: e.id,
          bounces,
          flightTicks: approxTick,
          hitDist: Math.sqrt(minSq),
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

  // 1. 直接角度、可达线段中点与去抖平滑提前量
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const ep = enemyPred[ei];
    candidates.push(normDeg(Math.atan2(e.y - me.y, e.x - me.x) * RAD2DEG));
    const leadT = Math.min(maxTicks, Math.max(1, Math.round(Math.max(0, e.distance - muzzleOffset) / bulletStep)));
    const midX = (ep.fwdX[leadT] + ep.bwdX[leadT]) * 0.5;
    const midY = (ep.fwdY[leadT] + ep.bwdY[leadT]) * 0.5;
    candidates.push(normDeg(Math.atan2(midY - me.y, midX - me.x) * RAD2DEG));
    if (!ep.dithering) {
      candidates.push(normDeg(Math.atan2(ep.smY[leadT] - me.y, ep.smX[leadT] - me.x) * RAD2DEG));
    }
  }

  // 2. 同侧墙体单反弹镜像角
  const walls = state.walls;
  const tLead = Math.min(maxTicks, Math.max(1, Math.round(Math.max(0, primaryTarget.distance - muzzleOffset) / bulletStep)));
  let pPredX = primaryTarget.x;
  let pPredY = primaryTarget.y;
  for (let ei = 0; ei < enemyPred.length; ei++) {
    if (enemyPred[ei].enemy.id === primaryTarget.id) {
      pPredX = enemyPred[ei].smX[tLead];
      pPredY = enemyPred[ei].smY[tLead];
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
      16.8,
    );
    if (!res) continue;
    const turnCost = Math.abs(angleDiff(me.angle, ang));
    const score =
      1500 -
      res.bounces * 260 -
      res.flightTicks * 6 -
      res.hitDist * 14 -
      turnCost * 2.5 +
      (res.enemyId === primaryTarget.id ? 90 : 0);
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
