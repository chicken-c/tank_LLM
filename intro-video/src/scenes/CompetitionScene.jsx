import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, SCENES} from '../config.js';
import {Panel, Scene, SectionTitle} from '../components/Theme.jsx';

export function CompetitionScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = spring({frame: frame - 5, fps, config: {damping: 180}});
  return <Scene duration={SCENES.competition.duration}>
    <div style={{position: 'absolute', left: 95, top: 70}}><SectionTitle kicker="FAIR & REPRODUCIBLE" title="不只好看，也能认真比赛" subtitle="同一套引擎支持实机观战与无头评测，策略表现可以被验证、复现和冻结。" /></div>
    <Panel style={{position: 'absolute', left: 95, top: 330, width: 1010, height: 565, opacity: enter, overflow: 'hidden'}}>
      <div style={{height: 60, display: 'flex', alignItems: 'center', padding: '0 24px', borderBottom: `1px solid ${COLORS.line}`, background: '#0a111d'}}>
        <span style={{color: COLORS.teal, marginRight: 14}}>●</span><span style={{fontSize: 19, color: COLORS.muted, fontFamily: 'monospace'}}>tank — zsh</span>
      </div>
      <div style={{padding: 35, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 25, lineHeight: 1.85}}>
        <div><span style={{color: COLORS.teal}}>$</span> <span style={{color: '#e4edf8'}}>npm run selftest</span></div>
        <div style={{color: COLORS.muted}}>引擎 · 沙箱 · 评测 · 冻结</div>
        <div style={{marginTop: 15}}><span style={{color: COLORS.teal}}>$</span> <span style={{color: '#e4edf8'}}>npm run tournament -- --games 20</span></div>
        <div style={{color: COLORS.muted}}>1v1 循环赛 + 全员混战</div>
        <div style={{marginTop: 15}}><span style={{color: COLORS.teal}}>$</span> <span style={{color: '#e4edf8'}}>npm run freeze -- --check</span></div>
        <div style={{color: COLORS.violet}}>SHA-256 → strategies/manifest.sha256.json</div>
      </div>
    </Panel>
    <div style={{position: 'absolute', right: 95, top: 330, width: 630, display: 'grid', gap: 20}}>
      {[
        ['01', '固定种子与座位轮换', '减少出生位置带来的偶然性，结果更容易复现。', COLORS.cyan],
        ['02', '完整比赛报告', '胜负、击杀、自杀、错误与策略耗时统一统计。', COLORS.teal],
        ['03', '源码哈希冻结', '验证之后检查策略是否被改动，让提交边界清晰。', COLORS.violet],
      ].map(([number, title, body, color], index) => <Panel key={number} style={{padding: '25px 28px', borderLeft: `3px solid ${color}`, opacity: spring({frame: frame - 12 - index * 8, fps})}}>
        <div style={{display: 'flex', gap: 20}}><span style={{color, fontSize: 22, fontFamily: 'monospace'}}>{number}</span><div><div style={{fontSize: 28, fontWeight: 730, color: COLORS.text}}>{title}</div><div style={{fontSize: 20, color: COLORS.muted, lineHeight: 1.5, marginTop: 9}}>{body}</div></div></div>
      </Panel>)}
    </div>
  </Scene>;
}
