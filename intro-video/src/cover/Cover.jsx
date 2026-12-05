import React from 'react';
import {AbsoluteFill, Img, staticFile} from 'remotion';
import {Backdrop, Pill} from '../components/Theme.jsx';
import {COLORS} from '../config.js';

// 封面用：与正片同一套视觉（深色底、青绿标题、真实对局窗口）。
const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
const MONO = 'ui-monospace, Menlo, monospace';

// 与游戏座位色一致：gemini / deepseek / 豆包 / glm
const MODELS = [
  {name: 'Gemini', color: '#e63946'},
  {name: 'DeepSeek', color: '#2a9d5c'},
  {name: '豆包', color: '#3b6fe0'},
  {name: 'GLM', color: '#c77dff'},
];

function BrowserWindow({width, chrome = 48}) {
  const radius = width * 0.03;
  const dot = Math.round(width * 0.014);
  const imageHeight = Math.round(width * 9 / 16);
  return <div style={{
    position: 'relative', width, borderRadius: radius, overflow: 'hidden',
    border: '1px solid rgba(255,255,255,.1)', background: '#111a2b',
    boxShadow: `0 ${Math.round(width * 0.05)}px ${Math.round(width * 0.15)}px rgba(0,0,0,.55), 0 0 0 1px rgba(0,0,0,.35)`,
  }}>
    <div style={{
      height: chrome, display: 'flex', alignItems: 'center', gap: chrome * 0.22, padding: `0 ${chrome * 0.4}px`,
      background: 'linear-gradient(#1b2740,#141d30)', borderBottom: '1px solid rgba(255,255,255,.06)',
    }}>
      {['#ff5f57', '#febc2e', '#28c840'].map((c) => <div key={c} style={{width: dot, height: dot, borderRadius: dot, background: c}} />)}
      <div style={{
        marginLeft: chrome * 0.3, flex: 1, height: chrome * 0.6, borderRadius: chrome * 0.18, padding: `0 ${chrome * 0.3}px`,
        display: 'flex', alignItems: 'center', background: 'rgba(255,255,255,.06)',
        color: '#9fb0c7', fontFamily: MONO, fontSize: chrome * 0.33, letterSpacing: .5,
      }}>
        <span style={{color: COLORS.teal, marginRight: chrome * 0.22, fontSize: chrome * 0.26}}>●</span>127.0.0.1:3000
      </div>
      <div style={{
        display: 'flex', alignItems: 'center', gap: chrome * 0.17, height: chrome * 0.6, padding: `0 ${chrome * 0.26}px`,
        borderRadius: chrome * 0.3, background: 'rgba(251,113,133,.14)', color: COLORS.red,
        fontSize: chrome * 0.3, fontWeight: 700, letterSpacing: 2,
      }}>
        <span style={{width: chrome * 0.17, height: chrome * 0.17, borderRadius: chrome, background: COLORS.red}} />LIVE
      </div>
    </div>
    <div style={{position: 'relative', width, height: imageHeight, overflow: 'hidden'}}>
      <Img src={staticFile('live/arena-live.png')} style={{width: '100%', height: '100%', objectFit: 'cover'}} />
    </div>
  </div>;
}

function ModelChips({size = 26, gap = 14}) {
  return <div style={{display: 'flex', gap, flexWrap: 'wrap'}}>
    {MODELS.map((m) => <div key={m.name} style={{
      display: 'inline-flex', alignItems: 'center', gap: size * 0.4,
      padding: `${size * 0.3}px ${size * 0.75}px`, borderRadius: 999,
      border: `1px solid ${m.color}66`, background: `${m.color}14`,
      color: COLORS.text, fontSize: size, fontWeight: 650, letterSpacing: .5,
    }}>
      <span style={{width: size * 0.5, height: size * 0.5, borderRadius: size, background: m.color, boxShadow: `0 0 ${size * 0.5}px ${m.color}`}} />
      {m.name}
    </div>)}
  </div>;
}

function Title({fontSize, lineHeight = 1.02}) {
  return <div style={{color: COLORS.text, fontSize, fontWeight: 840, lineHeight, letterSpacing: -fontSize * 0.035}}>
    大模型<br /><span style={{color: COLORS.teal}}>坦克大战</span>
  </div>;
}

function Glow({style}) {
  return <div style={{
    position: 'absolute', borderRadius: '50%', filter: 'blur(40px)', pointerEvents: 'none', ...style,
  }} />;
}

// 横版 1920×1080：B 站 / 视频号 / YouTube
export function CoverLandscape() {
  return <AbsoluteFill style={{fontFamily: FONT, background: COLORS.bg}}>
    <Backdrop />
    <Glow style={{width: 700, height: 700, right: 250, top: 150, background: 'radial-gradient(circle, rgba(94,234,212,.18), transparent 65%)'}} />
    <div style={{position: 'absolute', left: 110, top: 258}}>
      <div style={{display: 'flex', gap: 12}}>
        <Pill style={{fontSize: 22, padding: '10px 18px'}}>AI 对战 · 开源</Pill>
        <Pill color={COLORS.violet} style={{fontSize: 22, padding: '10px 18px'}}>4 个大模型同场混战</Pill>
      </div>
      <div style={{marginTop: 36}}><Title fontSize={150} /></div>
      <div style={{marginTop: 30, color: '#b6c5d8', fontSize: 40, letterSpacing: 1}}>让 AI 写好策略，然后让坦克自己上场</div>
      <div style={{marginTop: 36}}><ModelChips size={26} /></div>
      <div style={{marginTop: 44, color: COLORS.muted, fontSize: 20, fontFamily: MONO, letterSpacing: 2}}>60 Hz 决策 · 浏览器实时观战 · 一个 JS 文件即可入场</div>
    </div>
    <div style={{position: 'absolute', right: 70, top: 212, width: 920}}>
      <BrowserWindow width={920} />
      <div style={{
        display: 'flex', justifyContent: 'space-between', marginTop: 22, padding: '0 6px',
        color: COLORS.muted, fontSize: 20, fontFamily: MONO, letterSpacing: 2,
      }}>
        <span>真实引擎 · 浏览器实时对局</span>
        <span>回合 4 · 战斗中</span>
      </div>
    </div>
  </AbsoluteFill>;
}

// 4:3 横版 1440×1080：左右分栏，标题区收窄
export function Cover43() {
  return <AbsoluteFill style={{fontFamily: FONT, background: COLORS.bg}}>
    <Backdrop />
    <Glow style={{width: 560, height: 560, right: 120, top: 220, background: 'radial-gradient(circle, rgba(94,234,212,.18), transparent 65%)'}} />
    <div style={{position: 'absolute', left: 72, top: 222, width: 560}}>
      <div style={{display: 'flex', gap: 10}}>
        <Pill style={{fontSize: 19, padding: '8px 14px'}}>AI 对战 · 开源</Pill>
        <Pill color={COLORS.violet} style={{fontSize: 19, padding: '8px 14px'}}>大模型同场混战</Pill>
      </div>
      <div style={{marginTop: 28}}><Title fontSize={112} /></div>
      <div style={{marginTop: 24, color: '#b6c5d8', fontSize: 32, letterSpacing: 1, lineHeight: 1.35}}>让 AI 写好策略，<br />然后让坦克自己上场</div>
      <div style={{marginTop: 28}}><ModelChips size={22} gap={10} /></div>
      <div style={{marginTop: 30, color: COLORS.muted, fontSize: 18, fontFamily: MONO, letterSpacing: 1.5, lineHeight: 1.7}}>60 Hz 决策 · 浏览器实时观战<br />一个 JS 文件即可入场</div>
    </div>
    <div style={{position: 'absolute', right: 60, top: 318, width: 700}}>
      <BrowserWindow width={700} />
      <div style={{
        display: 'flex', justifyContent: 'space-between', marginTop: 18, padding: '0 4px',
        color: COLORS.muted, fontSize: 17, fontFamily: MONO, letterSpacing: 1.5,
      }}>
        <span>真实引擎 · 浏览器实时对局</span>
        <span>回合 4 · 战斗中</span>
      </div>
    </div>
  </AbsoluteFill>;
}

// 3:4 竖版 1080×1440：上下堆叠（小红书等）
export function Cover34() {
  return <AbsoluteFill style={{fontFamily: FONT, background: COLORS.bg}}>
    <Backdrop />
    <Glow style={{width: 600, height: 600, left: 240, top: 620, background: 'radial-gradient(circle, rgba(94,234,212,.18), transparent 65%)'}} />
    <div style={{position: 'absolute', left: 72, top: 150}}>
      <div style={{display: 'flex', gap: 12}}>
        <Pill style={{fontSize: 22, padding: '10px 18px'}}>AI 对战 · 开源</Pill>
        <Pill color={COLORS.violet} style={{fontSize: 22, padding: '10px 18px'}}>大模型同场混战</Pill>
      </div>
      <div style={{marginTop: 28}}><Title fontSize={136} /></div>
      <div style={{marginTop: 22, color: '#b6c5d8', fontSize: 36, letterSpacing: 1, lineHeight: 1.35}}>让 AI 写好策略，<br />然后让坦克自己上场</div>
      <div style={{marginTop: 26}}><ModelChips size={24} /></div>
    </div>
    <div style={{position: 'absolute', left: 72, top: 716, width: 936}}>
      <BrowserWindow width={936} chrome={44} />
      <div style={{
        display: 'flex', justifyContent: 'space-between', marginTop: 20, padding: '0 4px',
        color: COLORS.muted, fontSize: 19, fontFamily: MONO, letterSpacing: 2,
      }}>
        <span>真实引擎 · 浏览器实时对局</span>
        <span>回合 4 · 战斗中</span>
      </div>
    </div>
  </AbsoluteFill>;
}

// 竖版 1080×1920：抖音 / 小红书 / Story（下半部留白给平台界面）
export function CoverPortrait() {
  return <AbsoluteFill style={{fontFamily: FONT, background: COLORS.bg}}>
    <Backdrop />
    <Glow style={{width: 600, height: 600, left: 240, top: 760, background: 'radial-gradient(circle, rgba(94,234,212,.18), transparent 65%)'}} />
    <div style={{position: 'absolute', left: 80, top: 250}}>
      <div style={{display: 'flex', gap: 12}}>
        <Pill style={{fontSize: 22, padding: '10px 18px'}}>AI 对战 · 开源</Pill>
        <Pill color={COLORS.violet} style={{fontSize: 22, padding: '10px 18px'}}>大模型同场混战</Pill>
      </div>
      <div style={{marginTop: 36}}><Title fontSize={150} /></div>
      <div style={{marginTop: 30, color: '#b6c5d8', fontSize: 40, letterSpacing: 1, lineHeight: 1.35}}>让 AI 写好策略，<br />然后让坦克自己上场</div>
    </div>
    <div style={{position: 'absolute', left: 80, top: 812, width: 920}}>
      <ModelChips size={24} />
    </div>
    <div style={{position: 'absolute', left: 80, top: 930, width: 920}}>
      <BrowserWindow width={920} chrome={44} />
      <div style={{
        display: 'flex', justifyContent: 'space-between', marginTop: 20, padding: '0 6px',
        color: COLORS.muted, fontSize: 19, fontFamily: MONO, letterSpacing: 2,
      }}>
        <span>真实引擎 · 浏览器实时对局</span>
        <span>回合 4 · 战斗中</span>
      </div>
    </div>
  </AbsoluteFill>;
}
