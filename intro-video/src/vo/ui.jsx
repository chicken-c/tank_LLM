// 配音驱动版的共享 UI：所有入场动画都以「当前字幕开始时间」为锚点，画面随解说推进。
import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../config.js';

export const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

// 当前处于第几句字幕（-1 表示尚未开口）。
export function useCaptionIndex(captions) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const time = frame / fps;
  let index = -1;
  for (let i = 0; i < captions.length; i += 1) {
    if (time >= captions[i].start - 0.08) index = i;
  }
  return index;
}

// 从某一秒开始的 spring 进度（0 → 1）。
export function useReveal(atSeconds, config = {damping: 200}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return spring({frame: Math.max(0, frame - atSeconds * fps), fps, config});
}

export function Reveal({at = 0, children, style = {}, translateY = 24, scale = 0, config}) {
  const progress = useReveal(at, config);
  return <div style={{
    opacity: progress,
    transform: `translateY(${(1 - progress) * translateY}px) scale(${1 - (1 - progress) * scale})`,
    ...style,
  }}>{children}</div>;
}

export function Kicker({children, color = COLORS.teal, style = {}}) {
  return <div style={{color, fontSize: 19, fontWeight: 700, letterSpacing: 4, ...style}}>{children}</div>;
}

export function Headline({children, size = 60, style = {}}) {
  return <div style={{color: COLORS.text, fontSize: size, lineHeight: 1.12, fontWeight: 760, letterSpacing: -1.5, ...style}}>{children}</div>;
}

export function Keycap({label, active = false, color = COLORS.teal, width = 86, height = 78, fontSize = 34, style = {}}) {
  return <div style={{
    display: 'grid', placeItems: 'center', width, height, borderRadius: 16, fontSize, fontWeight: 800,
    fontFamily: FONT_MONO, color: active ? '#06121c' : '#c3d1e3',
    background: active ? color : 'linear-gradient(180deg, #1a2738, #121b2a)',
    border: `1px solid ${active ? color : '#33445c'}`,
    boxShadow: active ? `0 0 0 3px ${color}33, 0 10px 30px ${color}55` : 'inset 0 -4px 0 rgba(0,0,0,.35)',
    transform: active ? 'translateY(3px)' : 'translateY(0)',
    transition: 'none', ...style,
  }}>{label}</div>;
}

export function CodeWindow({title, lang = 'JavaScript', children, style = {}, bodyStyle = {}}) {
  return <div style={{
    borderRadius: 22, overflow: 'hidden', border: `1px solid ${COLORS.line}`,
    background: 'linear-gradient(160deg, #0f1928, #0a1220)',
    boxShadow: '0 30px 90px rgba(0,0,0,.4)', ...style,
  }}>
    <div style={{height: 56, display: 'flex', alignItems: 'center', padding: '0 22px', gap: 9, borderBottom: `1px solid ${COLORS.line}`, background: '#0b1320'}}>
      <span style={{width: 13, height: 13, borderRadius: 13, background: '#ff5f57'}} />
      <span style={{width: 13, height: 13, borderRadius: 13, background: '#febc2e'}} />
      <span style={{width: 13, height: 13, borderRadius: 13, background: '#28c840'}} />
      <span style={{marginLeft: 14, color: COLORS.muted, fontSize: 20, fontFamily: FONT_MONO}}>{title}</span>
      <span style={{marginLeft: 'auto', color: COLORS.cyan, fontSize: 17, fontWeight: 700}}>{lang}</span>
    </div>
    <div style={{padding: '26px 30px', fontFamily: FONT_MONO, fontSize: 25, lineHeight: 1.75, color: '#dbe6f3', ...bodyStyle}}>{children}</div>
  </div>;
}

// 代码行：keyword / fn / string / comment / muted 的着色片段。
export function T({tone = 'plain', children}) {
  const color = {
    plain: '#dbe6f3', keyword: '#c792ea', fn: '#7dd3fc', string: '#fbbf24', comment: '#6b7f99', muted: '#91a2ba', num: '#fb7185', key: '#5eead4',
  }[tone];
  return <span style={{color}}>{children}</span>;
}

export function Badge({children, color = COLORS.teal, style = {}}) {
  return <span style={{
    display: 'inline-flex', alignItems: 'center', gap: 10, padding: '10px 18px', borderRadius: 999,
    border: `1px solid ${color}55`, background: `${color}14`, color, fontSize: 21, fontWeight: 700, letterSpacing: .5, ...style,
  }}>{children}</span>;
}

export function BrowserFrame({url, children, style = {}}) {
  return <div style={{borderRadius: 20, overflow: 'hidden', border: `1px solid ${COLORS.line}`, background: '#0b1320', boxShadow: '0 24px 70px rgba(0,0,0,.4)', ...style}}>
    <div style={{height: 50, display: 'flex', alignItems: 'center', gap: 10, padding: '0 18px', background: '#101a2a', borderBottom: `1px solid ${COLORS.line}`}}>
      <span style={{width: 11, height: 11, borderRadius: 11, background: '#ff5f57'}} />
      <span style={{width: 11, height: 11, borderRadius: 11, background: '#febc2e'}} />
      <span style={{width: 11, height: 11, borderRadius: 11, background: '#28c840'}} />
      <span style={{flex: 1, marginLeft: 10, height: 30, borderRadius: 8, background: '#0a1220', border: `1px solid ${COLORS.line}`, display: 'flex', alignItems: 'center', padding: '0 14px', color: COLORS.muted, fontSize: 17, fontFamily: FONT_MONO}}>{url}</span>
    </div>
    {children}
  </div>;
}
