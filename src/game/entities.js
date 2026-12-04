// 实体工厂与粒子。
import { BULLET, TANK } from './constants.js';

export function createTank(spawn) {
  return {
    x: spawn.x,
    y: spawn.y,
    angle: (spawn.angleDeg * Math.PI) / 180,
    alive: false,
    cooldown: 0,
    throttle: 'stop',
    turn: 'none',
  };
}

export function resetTank(tank, spawn, alive = true) {
  tank.x = spawn.x;
  tank.y = spawn.y;
  tank.angle = (spawn.angleDeg * Math.PI) / 180;
  tank.alive = alive;
  tank.cooldown = 0;
  tank.throttle = 'stop';
  tank.turn = 'none';
  return tank;
}

export function createBullet(player, id) {
  const t = player.tank;
  return {
    id,
    x: t.x + Math.cos(t.angle) * TANK.muzzleOffset,
    y: t.y + Math.sin(t.angle) * TANK.muzzleOffset,
    vx: Math.cos(t.angle) * BULLET.speed,
    vy: Math.sin(t.angle) * BULLET.speed,
    ownerId: player.id,
    bounces: 0,
    removed: false,
  };
}

export function spawnExplosion(particles, x, y, color, count = 24) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 40 + Math.random() * 220;
    const life = 0.45 + Math.random() * 0.65;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life,
      maxLife: life,
      size: 2 + Math.random() * 3,
      color: Math.random() < 0.4 ? '#f4a261' : color,
    });
  }
  if (particles.length > 400) particles.splice(0, particles.length - 400);
}

export function spawnMuzzleFlash(particles, x, y, angle) {
  for (let i = 0; i < 4; i++) {
    const a = angle + (Math.random() - 0.5) * 0.9;
    const speed = 60 + Math.random() * 120;
    const life = 0.1 + Math.random() * 0.12;
    particles.push({
      x,
      y,
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      life,
      maxLife: life,
      size: 1.5 + Math.random() * 1.5,
      color: '#ffd166',
    });
  }
}

export function updateParticles(particles, dt) {
  for (const p of particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 1 - 2.5 * dt;
    p.vy *= 1 - 2.5 * dt;
    p.life -= dt;
  }
  let write = 0;
  for (const p of particles) {
    if (p.life > 0) particles[write++] = p;
  }
  particles.length = write;
}
