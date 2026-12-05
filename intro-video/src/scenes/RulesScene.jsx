import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, SCENES} from '../config.js';
import {Panel, Scene, SectionTitle, TankGlyph} from '../components/Theme.jsx';

function BounceDemo() {
  const frame = useCurrentFrame();
  const points = [[35, 215], [395, 45], [395, 225], [690, 65], [690, 215]];
  const progress = (frame % 100) / 100 * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(progress));
  const local = progress - index;
  const a = points[index];
  const b = points[index + 1];
  const x = a[0] + (b[0] - a[0]) * local;
  const y = a[1] + (b[1] - a[1]) * local;
  return <svg viewBox="0 0 730 270" style={{width: '100%', height: 230}}>
    <rect x="10" y="10" width="710" height="245" rx="18" fill="#09111d" stroke="#26374e" />
    <polyline points={points.map((point) => point.join(',')).join(' ')} fill="none" stroke={`${COLORS.amber}44`} strokeWidth="4" strokeDasharray="10 9" />
    {points.slice(1, -1).map(([px, py], i) => <circle key={i} cx={px} cy={py} r="9" fill={COLORS.amber} opacity=".55" />)}
    <circle cx={x} cy={y} r="8" fill="#fff4bf" style={{filter: `drop-shadow(0 0 8px ${COLORS.amber})`}} />
    <text x="32" y="42" fill={COLORS.muted} fontSize="18">BOUNCE {Math.min(5, index + 1)} / 5</text>
  </svg>;
}

const cards = [
  {title: '反弹弹道', value: 'MAX 5', body: '子弹最高反弹 5 次；反弹后可能伤及发射者。', color: COLORS.amber},
  {title: '一击必杀', value: '1 HIT', body: '命中即击毁。开火请求由引擎裁决，冷却 0.5 秒。', color: COLORS.red},
  {title: '两种战场', value: '2 MAPS', body: '递归分割迷宫，或带镜像掩体的开阔混战。', color: COLORS.violet},
  {title: '回合计分', value: 'FIRST 5', body: '活到最后得 1 分；默认率先达到 5 分赢下整场。', color: COLORS.teal},
];

export function RulesScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return <Scene duration={SCENES.rules.duration}>
    <div style={{position: 'absolute', left: 95, top: 64}}><SectionTitle kicker="GAME RULES" title="规则简单，策略空间很大" subtitle="移动、射线、反弹与时机——每个参数都能成为策略的一部分。" /></div>
    <div style={{position: 'absolute', left: 95, right: 95, top: 325, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 22}}>
      {cards.map((card, index) => {
        const enter = spring({frame: frame - index * 8, fps, config: {damping: 180}});
        return <Panel key={card.title} style={{height: 270, padding: 30, opacity: enter, transform: `translateY(${(1 - enter) * 24}px)`, borderLeft: `3px solid ${card.color}`}}>
          <div style={{display: 'flex', alignItems: 'center'}}><div style={{fontSize: 32, fontWeight: 750, color: COLORS.text}}>{card.title}</div><div style={{marginLeft: 'auto', color: card.color, fontSize: 24, fontWeight: 800, fontFamily: 'monospace'}}>{card.value}</div></div>
          {index === 0 ? <div style={{position: 'absolute', width: 330, right: 20, top: 56, opacity: .8}}><BounceDemo /></div> : null}
          {index === 1 ? <TankGlyph size={90} color={COLORS.red} angle={-15} style={{position: 'absolute', right: 45, top: 105}} /> : null}
          {index === 2 ? <div style={{position: 'absolute', right: 35, top: 105, width: 190, height: 110, backgroundImage: `linear-gradient(${COLORS.violet}55 5px, transparent 5px),linear-gradient(90deg,${COLORS.violet}55 5px,transparent 5px)`, backgroundSize: '65px 48px', border: `2px solid ${COLORS.violet}66`, borderRadius: 10}} /> : null}
          {index === 3 ? <div style={{position: 'absolute', right: 35, top: 110, display: 'flex', gap: 9}}>{[1, 2, 3, 4, 5].map((n) => <div key={n} style={{width: 32, height: 48, borderRadius: 7, background: n <= Math.floor(frame / 12) % 6 ? COLORS.teal : '#223249'}} />)}</div> : null}
          <div style={{position: 'absolute', left: 30, bottom: 30, width: index < 2 ? 410 : 510, color: COLORS.muted, fontSize: 22, lineHeight: 1.55}}>{card.body}</div>
        </Panel>;
      })}
    </div>
  </Scene>;
}
