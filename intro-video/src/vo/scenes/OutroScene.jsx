import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Pill, Scene, TankGlyph} from '../../components/Theme.jsx';
import {Keycap, Reveal, FONT_MONO} from '../ui.jsx';

const KEY_MAP = [
  {label: 'W', arrow: '↑', note: '前进'},
  {label: 'A', arrow: '←', note: '左转'},
  {label: 'S', arrow: '↓', note: '后退'},
  {label: 'D', arrow: '→', note: '右转'},
];

export function OutroScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const playAt = (captions[1]?.start ?? 3) * fps;
  const closeAt = captions[2]?.start ?? 6;
  const dim = interpolate(frame, [closeAt * fps, closeAt * fps + 20], [1, 0.22], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const playing = frame >= playAt;
  const beat = playing ? Math.floor((frame - playAt) / 14) : -1;
  const pressed = (index) => playing && beat >= 0 && (beat % 5) === index;
  const fire = playing && beat >= 0 && (beat % 5) === 4;
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 0, right: 0, top: 96, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 22}}>
      <TankGlyph size={84} color={COLORS.teal} angle={-12} />
      <div style={{fontSize: 66, fontWeight: 820, color: COLORS.text, letterSpacing: -2}}>大模型坦克大战</div>
    </div>

    <div style={{position: 'absolute', left: 96, right: 96, top: 250, display: 'flex', gap: 28, opacity: dim}}>
      <Reveal at={captions[0]?.start ?? 0.5} style={{flex: 1}}>
        <Panel style={{height: 420, padding: '40px 42px'}}>
          <Pill color={COLORS.violet}>JOIN THE BATTLE</Pill>
          <div style={{fontSize: 42, fontWeight: 780, color: COLORS.text, marginTop: 28}}>点击「加入战斗」，输入坦克名字</div>
          <div style={{fontSize: 24, color: COLORS.muted, lineHeight: 1.6, marginTop: 18}}>人类席位与 AI 坦克规则完全相同：同样的速度、转速、冷却与一击必杀。断开连接超过 1 秒，坦克自动停车。</div>
          <div style={{display: 'flex', gap: 12, marginTop: 40}}>
            <div style={{flex: 1, height: 64, borderRadius: 12, background: '#0a1220', border: `1px solid ${COLORS.line}`, display: 'flex', alignItems: 'center', padding: '0 20px', color: COLORS.text, fontSize: 24}}>你的坦克</div>
            <div style={{height: 64, padding: '0 30px', borderRadius: 12, background: COLORS.teal, color: '#06121c', fontSize: 24, fontWeight: 800, display: 'flex', alignItems: 'center'}}>加入战斗</div>
          </div>
        </Panel>
      </Reveal>
      <Reveal at={(captions[0]?.start ?? 0.5) + 0.5} style={{width: 760}}>
        <Panel style={{height: 420, padding: '36px 38px'}}>
          <div style={{fontSize: 22, fontWeight: 700, color: COLORS.muted, letterSpacing: 2, marginBottom: 24}}>KEYBOARD · 方向键 / WASD + 空格</div>
          <div style={{display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14}}>
            {KEY_MAP.map((key, index) => <div key={key.label} style={{display: 'grid', justifyItems: 'center', gap: 10}}>
              <Keycap label={key.arrow} active={pressed(index)} width={104} height={98} fontSize={42} color={key.label === 'A' || key.label === 'D' ? COLORS.cyan : COLORS.teal} />
              <span style={{fontSize: 19, color: COLORS.muted, fontFamily: FONT_MONO}}>{key.label} · {key.note}</span>
            </div>)}
          </div>
          <Keycap label="SPACE · FIRE" active={fire} color={COLORS.red} width="100%" height={78} fontSize={26} style={{marginTop: 22}} />
        </Panel>
      </Reveal>
    </div>

    <Reveal at={closeAt} translateY={20} style={{position: 'absolute', left: 0, right: 0, top: 716, display: 'grid', justifyItems: 'center', gap: 22}}>
      <div style={{fontSize: 46, fontWeight: 760, color: COLORS.teal, letterSpacing: -1}}>一个 JavaScript 文件，即可入场。</div>
      <Panel style={{padding: '20px 40px', fontFamily: FONT_MONO, fontSize: 28, color: COLORS.text}}>
        <span style={{color: COLORS.violet}}>$</span> npm install <span style={{color: COLORS.muted}}>&amp;&amp;</span> npm start
      </Panel>
      <div style={{color: COLORS.muted, fontSize: 22, fontFamily: FONT_MONO}}>http://localhost:3000　·　WRITE THE STRATEGY. WATCH THE BATTLE.</div>
    </Reveal>
  </Scene>;
}
