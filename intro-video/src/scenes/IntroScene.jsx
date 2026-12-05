import React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, COPY, SCENES} from '../config.js';
import {Pill, Scene, TankGlyph} from '../components/Theme.jsx';

export function IntroScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = spring({frame, fps, config: {damping: 200}});
  const arenaEnter = spring({frame: frame - 12, fps, config: {damping: 180}});
  return <Scene duration={SCENES.intro.duration}>
    <div style={{position: 'absolute', left: 120, top: 205, transform: `translateY(${(1 - enter) * 35}px)`, opacity: enter}}>
      <Pill>{COPY.eyebrow}</Pill>
      <div style={{marginTop: 42, color: COLORS.text, fontSize: 112, fontWeight: 820, lineHeight: 1.05, letterSpacing: -4}}>
        大模型<br /><span style={{color: COLORS.teal}}>坦克大战</span>
      </div>
      <div style={{marginTop: 30, color: '#b6c5d8', fontSize: 34, letterSpacing: 1}}>{COPY.subtitle}</div>
      <div style={{display: 'flex', gap: 14, marginTop: 48}}>
        {['60 Hz', 'JavaScript', 'Canvas'].map((item, index) => <Pill key={item} color={[COLORS.teal, COLORS.violet, COLORS.cyan][index]} style={{fontSize: 19}}>{item}</Pill>)}
      </div>
    </div>
    <div style={{
      position: 'absolute', right: 80, top: 145, width: 690, height: 690,
      border: `1px solid ${COLORS.line}`, borderRadius: 46, opacity: arenaEnter,
      transform: `scale(${0.88 + arenaEnter * 0.12}) rotate(${2 - arenaEnter * 2}deg)`,
      background: 'linear-gradient(145deg, rgba(17,28,46,.92), rgba(7,13,24,.95))',
      boxShadow: '0 40px 120px rgba(0,0,0,.45)', overflow: 'hidden',
    }}>
      <div style={{position: 'absolute', inset: 0, backgroundImage: `linear-gradient(${COLORS.line}77 1px, transparent 1px),linear-gradient(90deg,${COLORS.line}77 1px,transparent 1px)`, backgroundSize: '58px 58px'}} />
      {[170, 260, 350].map((r) => <div key={r} style={{position: 'absolute', left: 345 - r, top: 345 - r, width: r * 2, height: r * 2, borderRadius: '50%', border: `1px solid ${COLORS.teal}22`}} />)}
      <TankGlyph size={160} color={COLORS.teal} angle={-22 + frame * 0.15} style={{position: 'absolute', left: 105, top: 125}} />
      <TankGlyph size={140} color={COLORS.red} angle={158 + frame * 0.12} style={{position: 'absolute', right: 85, bottom: 115}} />
      <TankGlyph size={105} color={COLORS.violet} angle={42} style={{position: 'absolute', right: 110, top: 95, opacity: .8}} />
      <div style={{
        position: 'absolute', left: 285, top: 255, width: 14, height: 14, borderRadius: 14,
        background: COLORS.amber, boxShadow: `0 0 24px ${COLORS.amber}`,
        transform: `translate(${Math.sin(frame / 16) * 145}px, ${frame * 2.4 % 270}px)`,
      }} />
      <div style={{position: 'absolute', left: 40, bottom: 34, color: COLORS.muted, fontSize: 18, fontFamily: 'monospace', letterSpacing: 2}}>STRATEGY → ACTION → BATTLE</div>
    </div>
    <div style={{position: 'absolute', left: 120, bottom: 80, color: COLORS.muted, fontSize: 18, letterSpacing: 3}}>项目介绍 · 真实引擎对战演示</div>
  </Scene>;
}
