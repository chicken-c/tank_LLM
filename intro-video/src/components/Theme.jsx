import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';
import {COLORS} from '../config.js';

export function Backdrop() {
  const frame = useCurrentFrame();
  const drift = Math.sin(frame / 90);
  return (
    <AbsoluteFill style={{background: COLORS.bg, overflow: 'hidden'}}>
      <div style={{
        position: 'absolute', inset: 0,
        backgroundImage: `linear-gradient(${COLORS.line}55 1px, transparent 1px), linear-gradient(90deg, ${COLORS.line}55 1px, transparent 1px)`,
        backgroundSize: '72px 72px',
        maskImage: 'linear-gradient(to bottom, black, transparent 82%)',
        opacity: 0.32,
      }} />
      <div style={{
        position: 'absolute', width: 900, height: 900, borderRadius: '50%',
        left: -220 + drift * 80, top: -390,
        background: 'radial-gradient(circle, rgba(56,189,248,.16), transparent 66%)',
      }} />
      <div style={{
        position: 'absolute', width: 1000, height: 1000, borderRadius: '50%',
        right: -320, bottom: -500 + drift * 60,
        background: 'radial-gradient(circle, rgba(167,139,250,.14), transparent 68%)',
      }} />
      {Array.from({length: 18}, (_, i) => {
        const x = (i * 331 + 97) % 1920;
        const y = (i * 173 + 81 + frame * (0.08 + (i % 3) * 0.025)) % 1160 - 40;
        return <div key={i} style={{
          position: 'absolute', left: x, top: y, width: i % 4 === 0 ? 4 : 2,
          height: i % 4 === 0 ? 4 : 2, borderRadius: 4,
          background: i % 2 ? COLORS.teal : COLORS.violet, opacity: 0.25,
        }} />;
      })}
    </AbsoluteFill>
  );
}

export function Scene({children, duration, style = {}}) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 10, duration - 10, duration], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const translateY = interpolate(frame, [0, 14], [18, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  return (
    <AbsoluteFill style={{opacity, transform: `translateY(${translateY}px)`, ...style}}>
      {children}
    </AbsoluteFill>
  );
}

export function Pill({children, color = COLORS.teal, style = {}}) {
  return <span style={{
    display: 'inline-flex', alignItems: 'center', gap: 8,
    padding: '9px 16px', borderRadius: 999,
    border: `1px solid ${color}55`, background: `${color}12`, color,
    fontSize: 20, fontWeight: 650, letterSpacing: 1.2, ...style,
  }}>{children}</span>;
}

export function SectionTitle({kicker, title, subtitle, align = 'left'}) {
  return <div style={{textAlign: align}}>
    <div style={{color: COLORS.teal, fontSize: 20, fontWeight: 700, letterSpacing: 4, marginBottom: 18}}>{kicker}</div>
    <div style={{color: COLORS.text, fontSize: 62, lineHeight: 1.12, fontWeight: 760, letterSpacing: -1.5}}>{title}</div>
    {subtitle ? <div style={{color: COLORS.muted, fontSize: 25, lineHeight: 1.5, marginTop: 18}}>{subtitle}</div> : null}
  </div>;
}

export function Panel({children, style = {}}) {
  return <div style={{
    background: `linear-gradient(145deg, ${COLORS.panelLight}ee, ${COLORS.panel}ee)`,
    border: `1px solid ${COLORS.line}`, borderRadius: 24,
    boxShadow: '0 24px 80px rgba(0,0,0,.26)', ...style,
  }}>{children}</div>;
}

export function TankGlyph({color = COLORS.teal, size = 90, angle = 0, style = {}}) {
  return (
    <svg width={size} height={size} viewBox="-50 -50 100 100" style={{transform: `rotate(${angle}deg)`, ...style}}>
      <g>
        <rect x="-30" y="-35" width="60" height="14" rx="6" fill="#27364a" />
        <rect x="-30" y="21" width="60" height="14" rx="6" fill="#27364a" />
        <rect x="-27" y="-27" width="54" height="54" rx="12" fill={color} />
        <rect x="5" y="-6" width="43" height="12" rx="6" fill="#b8c7d9" />
        <circle cx="-6" cy="0" r="10" fill="#f8fbff" />
        <circle cx="-6" cy="0" r="5" fill={color} />
      </g>
    </svg>
  );
}
