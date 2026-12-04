import { play } from './fair.mjs';
for (let i = 0; i < 4; i++) {
  const r = play('20260101-g1', 0);
  const p = r.players['claude-opus-5.5'];
  console.log(i, r.engine.roundWinner, (60 - r.engine.timeLeft).toFixed(2), p.kills, p.deaths);
}
