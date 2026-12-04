import { play } from './fair.mjs';
const ME = 'claude-opus-5.5';
const seeds = process.argv.slice(2);
const all = [];
for (const seed of seeds) {
  const gi = Number(seed.split('-g')[1]) - 1;
  const shots = new Map();
  let prev = new Set();
  let mineId = null;
  play(seed, gi, {
    onTick(t, engine, players) {
      const me = players[ME].tank;
      const foe = Object.entries(players).find(([n]) => n !== ME)[1].tank;
      for (const bl of engine.bullets) {
        if (!prev.has(bl.id) && bl.ownerId === players[ME].id) {
          shots.set(bl.id, { d0: Math.hypot(me.x - foe.x, me.y - foe.y), minD2: Infinity, minD2straight: Infinity, bouncesAtMin: -1, t: t, mx: me.x, my: me.y, fx: foe.x, fy: foe.y, fthr: foe.throttle, fyaw: foe.angle * 180 / Math.PI });
        }
        const s = shots.get(bl.id);
        if (!s) continue;
        const d2 = (bl.x - foe.x) ** 2 + (bl.y - foe.y) ** 2;
        if (d2 < s.minD2) { s.minD2 = d2; s.bouncesAtMin = bl.bounces; }
        if (bl.bounces === 0 && d2 < s.minD2straight) s.minD2straight = d2;
      }
      prev = new Set(engine.bullets.map((b) => b.id));
    }
  });
  for (const s of shots.values()) all.push({ seed, ...s, d: Math.sqrt(s.minD2), ds: Math.sqrt(s.minD2straight) });
}
all.sort((a, b) => a.d - b.d);
console.log('最近距离(px):', all.map((s) => s.d.toFixed(0)).join(' '));
console.log('直线段最近距离:', all.map((s) => s.ds === Infinity ? '-' : s.ds.toFixed(0)).join(' '));
console.log('最近时反弹次数:', all.map((s) => s.bouncesAtMin).join(' '));
const under18 = all.filter((s) => s.d <= 18).length;
const under30 = all.filter((s) => s.d <= 30).length;
console.log(`\n总 ${all.length} 枪：≤18px ${under18}，≤30px ${under30}`);
console.log('\n最接近的 10 枪：');
for (const s of all.slice(0, 10)) {
  console.log(`  ${s.seed} 开火距离=${s.d0.toFixed(0)} 最近=${s.d.toFixed(1)} 直线段=${s.ds===Infinity?'-':s.ds.toFixed(0)} 反弹${s.bouncesAtMin} 敌油门=${s.fthr}`);
}
