import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../config.js';
import {FONT_MONO} from './ui.jsx';

// 全局字幕：根据 timeline.json 里每句字幕的起止时间淡入淡出。
export function CaptionBar({captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const time = frame / fps;
  const active = captions.find((caption) => time >= caption.start - 0.05 && time < caption.end + 0.25);
  if (!active) return null;
  const fadeIn = interpolate(time, [active.start - 0.05, active.start + 0.18], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const fadeOut = interpolate(time, [active.end - 0.05, active.end + 0.25], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const opacity = Math.min(fadeIn, fadeOut);
  return <div style={{
    position: 'absolute', left: 0, right: 0, bottom: 40, display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 50,
  }}>
    <div style={{
      maxWidth: 1560, padding: '13px 34px 15px', borderRadius: 16,
      background: 'rgba(6,11,20,.78)', border: `1px solid ${COLORS.line}`, boxShadow: '0 12px 40px rgba(0,0,0,.35)',
      color: '#eef4fb', fontSize: 31, lineHeight: 1.35, fontWeight: 600, letterSpacing: .3, textAlign: 'center',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      opacity, transform: `translateY(${(1 - opacity) * 8}px)`,
    }}>
      <span style={{display: 'inline-block', width: 8, height: 8, borderRadius: 8, background: COLORS.teal, marginRight: 18, verticalAlign: 'middle', boxShadow: `0 0 12px ${COLORS.teal}`}} />
      {active.text}
    </div>
  </div>;
}

// 右下角的进度提示：第几句 / 总句数，用等宽字体保持「工程感」。
export function ProgressTag({index, total}) {
  return <div style={{
    position: 'absolute', right: 64, bottom: 48, color: COLORS.muted, fontSize: 17, fontFamily: FONT_MONO, letterSpacing: 2, opacity: .75,
  }}>{String(Math.max(0, index + 1)).padStart(2, '0')} / {String(total).padStart(2, '0')}</div>;
}
