import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import {Badge, Headline, Kicker, Reveal, FONT_MONO} from '../ui.jsx';

const R = 230; // 环半径
const NODES = [
  {label: '观测快照', sub: 'obs', angle: -90, color: COLORS.cyan},
  {label: 'decide()', sub: '策略函数', angle: 0, color: COLORS.teal},
  {label: '虚拟按键', sub: 'up · left · fire', angle: 90, color: COLORS.amber},
  {label: '引擎物理', sub: '转向 · 移动 · 子弹', angle: 180, color: COLORS.violet},
];

function LoopRing({at}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const progress = Math.max(0, frame - at * fps);
  const reveal = interpolate(progress, [0, 18], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const sweep = (frame / 36) * Math.PI * 2; // 每 1.2 秒一圈
  const center = 310;
  const dot = {x: center + Math.cos(sweep - Math.PI / 2) * R, y: center + Math.sin(sweep - Math.PI / 2) * R};
  return <svg width={620} height={620} viewBox="0 0 620 620" style={{opacity: reveal, transform: `scale(${0.92 + reveal * 0.08})`}}>
    <defs>
      <marker id="voArrow" markerWidth="10" markerHeight="10" refX="7" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="#5b6f8c" />
      </marker>
      <filter id="voGlow" x="-100%" y="-100%" width="300%" height="300%">
        <feGaussianBlur stdDeviation="6" result="b" />
        <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
    </defs>
    <circle cx={center} cy={center} r={R} fill="none" stroke="#263851" strokeWidth="2" strokeDasharray="6 10" />
    {[0, 1, 2, 3].map((i) => {
      const a1 = -90 + i * 90 + 18;
      const a2 = -90 + (i + 1) * 90 - 18;
      const rad = (a) => (a * Math.PI) / 180;
      const x1 = center + Math.cos(rad(a1)) * R;
      const y1 = center + Math.sin(rad(a1)) * R;
      const x2 = center + Math.cos(rad(a2)) * R;
      const y2 = center + Math.sin(rad(a2)) * R;
      return <path key={i} d={`M${x1},${y1} A${R},${R} 0 0 1 ${x2},${y2}`} fill="none" stroke="#5b6f8c" strokeWidth="2.5" markerEnd="url(#voArrow)" />;
    })}
    <circle cx={dot.x} cy={dot.y} r="9" fill="#fff4bf" filter="url(#voGlow)" />
    <circle cx={dot.x} cy={dot.y} r="20" fill={COLORS.amber} opacity=".18" />
    {NODES.map((node) => {
      const rad = (node.angle * Math.PI) / 180;
      const x = center + Math.cos(rad) * R;
      const y = center + Math.sin(rad) * R;
      const w = 190;
      const h = 84;
      return <g key={node.label} transform={`translate(${x} ${y})`}>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx="18" fill="#0e1727" stroke={node.color} strokeOpacity=".55" />
        <rect x={-w / 2} y={-h / 2} width="5" height={h} rx="2.5" fill={node.color} />
        <text x={0} y={-6} textAnchor="middle" fill={COLORS.text} fontSize="24" fontWeight="700">{node.label}</text>
        <text x={0} y={22} textAnchor="middle" fill={node.color} fontSize="15" fontFamily={FONT_MONO}>{node.sub}</text>
      </g>;
    })}
    <text x={center} y={center - 36} textAnchor="middle" fill={COLORS.teal} fontSize="96" fontWeight="800" letterSpacing="-3">60 Hz</text>
    <text x={center} y={center + 14} textAnchor="middle" fill={COLORS.muted} fontSize="20" fontFamily={FONT_MONO}>16.7 ms / tick</text>
    <text x={center} y={center + 56} textAnchor="middle" fill="#f3f7fb" fontSize="26" fontFamily={FONT_MONO}>TICK {String(Math.floor(frame * 2)).padStart(5, '0')}</text>
  </svg>;
}

const cards = [
  {at: 0, title: '模型不参与对战', body: '写完策略就退场，延迟再高也不影响操作。', color: COLORS.violet, tag: 'WRITE ONCE'},
  {at: 1, title: '服务器每秒调用 60 次', body: '固定步长的权威模拟，每个 tick 都同步调用策略。', color: COLORS.teal, tag: '60 Hz'},
  {at: 2, title: '毫秒级反应', body: '决策在本地 JavaScript 里同步完成，单次限时 10 毫秒。', color: COLORS.amber, tag: '< 10 ms'},
  {at: 3, title: '浏览器实时观战', body: 'SSE 每秒推送 30 次快照，Canvas 逐帧插值绘制。', color: COLORS.cyan, tag: 'localhost:3000'},
];

export function LoopScene({duration, captions}) {
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 96, top: 64}}>
      <Kicker>RUNTIME LOOP</Kicker>
      <Headline size={58} style={{marginTop: 14}}>模型不在回路里，代码在 60Hz 循环里</Headline>
    </div>
    <div style={{position: 'absolute', left: 96, top: 236, width: 860, display: 'grid', gap: 16}}>
      {cards.map((card, index) => {
        const at = captions[card.at]?.start ?? index * 2;
        return <Reveal key={card.title} at={at}>
          <Panel style={{padding: '22px 26px', borderLeft: `4px solid ${card.color}`, minHeight: 138}}>
            <div style={{display: 'flex', alignItems: 'center', gap: 18}}>
              <span style={{fontSize: 19, color: '#5a6d88', fontFamily: FONT_MONO, width: 40}}>0{index + 1}</span>
              <div style={{fontSize: 30, fontWeight: 740, color: COLORS.text}}>{card.title}</div>
              <Badge color={card.color} style={{marginLeft: 'auto', fontSize: 17, padding: '6px 13px'}}>{card.tag}</Badge>
            </div>
            <div style={{fontSize: 21, lineHeight: 1.5, color: COLORS.muted, marginTop: 12, marginLeft: 58}}>{card.body}</div>
          </Panel>
        </Reveal>;
      })}
    </div>
    <div style={{position: 'absolute', left: 1030, top: 236}}>
      <LoopRing at={captions[1]?.start ?? 2} />
    </div>
  </Scene>;
}
