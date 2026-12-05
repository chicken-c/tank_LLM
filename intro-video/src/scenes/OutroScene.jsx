import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, COPY, SCENES} from '../config.js';
import {Panel, Pill, Scene, TankGlyph} from '../components/Theme.jsx';

export function OutroScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = spring({frame, fps, config: {damping: 190}});
  return <Scene duration={SCENES.outro.duration}>
    <div style={{position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', opacity: enter, transform: `scale(${0.96 + enter * 0.04})`}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 25}}>
        <TankGlyph size={105} color={COLORS.teal} angle={-12} />
        <div style={{fontSize: 78, fontWeight: 820, color: COLORS.text, letterSpacing: -2}}>{COPY.title}</div>
      </div>
      <div style={{fontSize: 42, color: COLORS.teal, fontWeight: 650, marginTop: 30}}>{COPY.closing}</div>
      <Panel style={{marginTop: 45, padding: '24px 42px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 29, color: COLORS.text}}>
        <span style={{color: COLORS.violet}}>$</span> npm install <span style={{color: COLORS.muted}}>&&</span> npm start
      </Panel>
      <div style={{marginTop: 28, color: COLORS.muted, fontSize: 24, fontFamily: 'monospace'}}>http://localhost:3000</div>
      <div style={{marginTop: 36}}><Pill>WRITE THE STRATEGY. WATCH THE BATTLE.</Pill></div>
    </div>
  </Scene>;
}
