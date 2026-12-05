/**
 * 示例策略：追最近的敌人，有视线就对准开火，被墙挡住就沿导航点绕。
 * 用来示范 decide(obs, state) 的写法，复制改名后即可改成自己的思路。
 * 注意：文件里不写 import / export，只定义函数；文件名就是策略名。
 */

const TANK_RADIUS = 14;

function bearingTo(me, x, y) {
  // 目标相对炮口的角度：正数 = 需要右转（顺时针）
  const targetDeg = (Math.atan2(y - me.y, x - me.x) * 180) / Math.PI;
  return angleDiff(me.angle, targetDeg);
}

function nearestEnemy(obs) {
  let best = null;
  for (const t of obs.tanks) {
    if (t.me || !t.alive) continue;
    if (!best || t.distance < best.distance) best = t;
  }
  return best;
}

function decide(obs, state) {
  if (obs.phase !== 'playing') return {};

  const me = obs.tanks.find((t) => t.me);
  if (!me || !me.alive) return {};

  const target = nearestEnemy(obs);
  if (!target) return { up: true }; // 场上没敌人就往前开，别原地空转

  // 先看能不能直接打到；打不到就用导航点绕墙
  const clear = !lineBlocked(me.x, me.y, target.x, target.y, TANK_RADIUS + 4, obs.walls);
  let aimX = target.x;
  let aimY = target.y;
  if (!clear) {
    const wp = nextWaypoint(target.x, target.y);
    if (wp) {
      aimX = wp[0];
      aimY = wp[1];
    }
  }

  const bearing = bearingTo(me, aimX, aimY);
  const out = {};
  if (bearing > 4) out.right = true;
  else if (bearing < -4) out.left = true;

  // 转弯幅度大时先停下转身，避免一头撞墙
  out.up = Math.abs(bearing) < 45;

  // 炮弹半径 4、坦克半径 14：距离越远，允许的角度误差越小
  const hitHalfDeg = (Math.asin(Math.min(1, TANK_RADIUS / Math.max(1, target.distance))) * 180) / Math.PI;
  if (clear && me.canFire && Math.abs(target.bearing_deg) < hitHalfDeg * 0.6) {
    out.fire = true;
  }

  return out;
}
