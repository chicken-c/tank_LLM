import React from 'react';
import {Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Pill, Scene} from '../../components/Theme.jsx';
import {useReveal} from '../ui.jsx';

// 开场右侧：浏览器里真实跑起来的对局截图（public/live/arena-live.png），
// 装进一个浏览器窗口框，配 LIVE 标记与缓慢推近，替代原先的装饰性坦克面板。
function LiveBrowser() {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const enter = spring({frame: frame - 10, fps, config: {damping: 180}});
  // 镜头缓慢推近到左下角的交火区域（截图中的坦克聚集处）
  const zoom = interpolate(frame, [0, durationInFrames], [1, 1.08]);
  const pulse = 0.5 + 0.5 * Math.sin(frame / 5);
  return <div style={{
    position: 'absolute', right: 80, top: 185, width: 860,
    opacity: enter, transformOrigin: '50% 40%',
    transform: `scale(${0.92 + enter * 0.08}) rotate(${2 - enter * 2}deg)`,
  }}>
    <div style={{
      position: 'absolute', inset: -60, borderRadius: 120,
      background: 'radial-gradient(ellipse at 50% 50%, rgba(94,234,212,.16), rgba(56,189,248,.05) 50%, transparent 70%)',
      filter: 'blur(18px)',
    }} />
    <div style={{
      position: 'relative', borderRadius: 24, overflow: 'hidden',
      border: '1px solid rgba(255,255,255,.1)', background: '#111a2b',
      boxShadow: '0 40px 120px rgba(0,0,0,.55), 0 0 0 1px rgba(0,0,0,.35)',
    }}>
      <div style={{
        height: 46, display: 'flex', alignItems: 'center', gap: 10, padding: '0 18px',
        background: 'linear-gradient(#1b2740,#141d30)', borderBottom: '1px solid rgba(255,255,255,.06)',
      }}>
        {['#ff5f57', '#febc2e', '#28c840'].map((c) => <div key={c} style={{width: 12, height: 12, borderRadius: 12, background: c}} />)}
        <div style={{
          marginLeft: 14, flex: 1, height: 28, borderRadius: 8, padding: '0 14px',
          display: 'flex', alignItems: 'center', background: 'rgba(255,255,255,.06)',
          color: '#9fb0c7', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 15, letterSpacing: .5,
        }}>
          <span style={{color: COLORS.teal, marginRight: 10, fontSize: 12}}>●</span>127.0.0.1:3000
        </div>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, height: 28, padding: '0 12px', borderRadius: 14,
          background: 'rgba(251,113,133,.14)', color: COLORS.red, fontSize: 14, fontWeight: 700, letterSpacing: 2,
        }}>
          <span style={{width: 8, height: 8, borderRadius: 8, background: COLORS.red, opacity: pulse}} />LIVE
        </div>
      </div>
      <div style={{position: 'relative', width: 860, height: 484, overflow: 'hidden'}}>
        <Img src={staticFile('live/arena-live.png')} style={{
          width: '100%', height: '100%', objectFit: 'cover',
          transform: `scale(${zoom})`, transformOrigin: '34% 62%',
        }} />
      </div>
    </div>
    <div style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, padding: '0 6px',
      color: COLORS.muted, fontSize: 18, fontFamily: 'ui-monospace, Menlo, monospace', letterSpacing: 2,
    }}>
      <span>真实引擎 · 浏览器实时对局</span>
      <span>STRATEGY → ACTION → BATTLE</span>
    </div>
  </div>;
}

export function TitleScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = spring({frame, fps, config: {damping: 200}});
  const subtitleAt = captions[1]?.start ?? 1.4;
  const subtitle = useReveal(subtitleAt);
  const tags = useReveal(subtitleAt + 0.5);
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 120, top: 190, transform: `translateY(${(1 - enter) * 35}px)`, opacity: enter}}>
      <Pill>TANK TROUBLE · STRATEGY ARENA</Pill>
      <div style={{marginTop: 40, color: COLORS.text, fontSize: 118, fontWeight: 820, lineHeight: 1.04, letterSpacing: -4}}>
        大模型<br /><span style={{color: COLORS.teal}}>坦克大战</span>
      </div>
      <div style={{marginTop: 30, color: '#b6c5d8', fontSize: 36, letterSpacing: 1, opacity: subtitle, transform: `translateY(${(1 - subtitle) * 16}px)`}}>把策略写进代码，让坦克自己战斗</div>
      <div style={{display: 'flex', gap: 14, marginTop: 44, opacity: tags}}>
        {['60 Hz', 'JavaScript', 'Canvas'].map((item, index) => <Pill key={item} color={[COLORS.teal, COLORS.violet, COLORS.cyan][index]} style={{fontSize: 19}}>{item}</Pill>)}
      </div>
    </div>
    <LiveBrowser />
  </Scene>;
}
