import { play } from './fair.mjs';
import { PHASE } from '/Users/lkm/Documents/Claude/tank_LLM/src/game/constants.js';
const ME = 'claude-opus-5.5';
for (const seed of ['20260101-g1','20260101-g5','20260101-g7','20260101-g9']) {
  const gi = Number(seed.split('-g')[1]) - 1;
  let prev = new Set();
  let lastB = null;
  const st = {};
  let lastDist = null;
  const r = play(seed, gi, {
    onTick(t, engine, players) {
      const me = players[ME].tank;
      const foe = Object.entries(players).find(([n]) => n !== ME)[1].tank;
      lastDist = Math.hypot(me.x - foe.x, me.y - foe.y);
      for (const bl of engine.bullets) {
        if (!prev.has(bl.id)) {
          const k = bl.ownerId === players[ME].id ? 'me' : 'foe';
          st[k] = st[k] || { n: 0 };
          st[k].n++;
        }
      }
      prev = new Set(engine.bullets.map((x) => x.id));
    }
  });
  const mine = st.me?.n || 0, foe = st.foe?.n || 0;
  const p = r.players[ME];
  const e = Object.entries(r.players).find(([n]) => n !== ME)[1];
  console.log(`${seed} ${r.engine.roundWinner} ${(60-r.engine.timeLeft).toFixed(0)}s | me: shots=${mine} kills=${p.kills} deaths=${p.deaths} avgms=${(p.strategyStats?.avgMs||0).toFixed(2)} | foe: shots=${foe} kills=${e.kills} deaths=${e.deaths} lastDist=${lastDist?.toFixed(0)}`);
}
