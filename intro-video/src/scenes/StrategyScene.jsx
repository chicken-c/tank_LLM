import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, SCENES} from '../config.js';
import {Panel, Scene, SectionTitle} from '../components/Theme.jsx';

function CodeLine({number, children}) {
  return <div style={{display: 'flex', minHeight: 43}}>
    <span style={{width: 52, color: '#465873', userSelect: 'none'}}>{number}</span>
    <span>{children}</span>
  </div>;
}

export function StrategyScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = spring({frame: frame - 5, fps, config: {damping: 180}});
  const activeKey = Math.floor(frame / 18) % 4;
  return <Scene duration={SCENES.strategy.duration}>
    <div style={{position: 'absolute', left: 95, top: 65}}>
      <SectionTitle kicker="STRATEGY API" title="一个函数，接管整辆坦克" subtitle="读取完整观测，返回五个虚拟按键。策略在 node:vm 沙箱中同步运行。" />
    </div>
    <Panel style={{position: 'absolute', left: 95, top: 310, width: 1010, height: 650, opacity: enter, transform: `translateX(${(1 - enter) * -35}px)`, overflow: 'hidden'}}>
      <div style={{height: 62, display: 'flex', alignItems: 'center', padding: '0 25px', borderBottom: `1px solid ${COLORS.line}`, background: '#0a111d'}}>
        {['#fb7185', '#fbbf24', '#5eead4'].map((color) => <span key={color} style={{width: 12, height: 12, borderRadius: 12, background: color, marginRight: 9}} />)}
        <span style={{marginLeft: 20, color: COLORS.muted, fontSize: 19, fontFamily: 'monospace'}}>strategies/my-tank.js</span>
        <span style={{marginLeft: 'auto', color: COLORS.teal, fontSize: 16, fontFamily: 'monospace'}}>JavaScript</span>
      </div>
      <div style={{padding: '28px 30px', color: '#d8e5f4', fontSize: 25, lineHeight: 1.45, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace'}}>
        <CodeLine number="1"><span style={{color: COLORS.violet}}>function</span> <span style={{color: COLORS.cyan}}>decide</span>(obs, state) {'{'}</CodeLine>
        <CodeLine number="2">　<span style={{color: '#7185a0'}}>// 完整地图、全部坦克与子弹</span></CodeLine>
        <CodeLine number="3">　<span style={{color: COLORS.violet}}>const</span> target = nearestEnemy(obs);</CodeLine>
        <CodeLine number="4">　<span style={{color: COLORS.violet}}>const</span> action = aimAndMove(obs, target);</CodeLine>
        <CodeLine number="5">　</CodeLine>
        <CodeLine number="6">　<span style={{color: COLORS.violet}}>return</span> {'{'}</CodeLine>
        <CodeLine number="7">　　up: action.forward,　down: <span style={{color: COLORS.red}}>false</span>,</CodeLine>
        <CodeLine number="8">　　left: action.left,　right: action.right,</CodeLine>
        <CodeLine number="9">　　fire: action.canHit,</CodeLine>
        <CodeLine number="10">　{'}'};</CodeLine>
        <CodeLine number="11">{'}'}</CodeLine>
      </div>
      <div style={{position: 'absolute', left: 82, right: 30, bottom: 28, display: 'flex', gap: 14}}>
        {['obs → decide()', 'state 回合内记忆', '同步返回动作'].map((text) => <span key={text} style={{padding: '8px 13px', background: '#16243a', color: COLORS.teal, borderRadius: 8, fontSize: 16}}>{text}</span>)}
      </div>
    </Panel>
    <div style={{position: 'absolute', right: 95, top: 315, width: 590}}>
      <Panel style={{padding: 28}}>
        <div style={{color: COLORS.muted, fontSize: 18, letterSpacing: 2}}>EVERY TICK · 16.7 MS</div>
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 26}}>
          <div style={{textAlign: 'center'}}><div style={{fontSize: 48, color: COLORS.cyan}}>{'{ }'}</div><div style={{fontSize: 19, color: COLORS.muted, marginTop: 8}}>观测快照</div></div>
          <div style={{fontSize: 34, color: COLORS.teal}}>→</div>
          <div style={{textAlign: 'center'}}><div style={{fontSize: 44, color: COLORS.violet, fontFamily: 'monospace'}}>ƒ</div><div style={{fontSize: 19, color: COLORS.muted, marginTop: 8}}>策略决策</div></div>
          <div style={{fontSize: 34, color: COLORS.teal}}>→</div>
          <div style={{textAlign: 'center'}}><div style={{fontSize: 40, color: COLORS.amber}}>⌨</div><div style={{fontSize: 19, color: COLORS.muted, marginTop: 8}}>虚拟按键</div></div>
        </div>
      </Panel>
      <Panel style={{padding: 28, marginTop: 24}}>
        <div style={{display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12}}>
          {['←', '↑', '↓', '→'].map((key, index) => <div key={key} style={{height: 86, display: 'grid', placeItems: 'center', borderRadius: 15, fontSize: 38, color: activeKey === index ? '#07131c' : COLORS.muted, background: activeKey === index ? COLORS.teal : '#172235', border: `1px solid ${activeKey === index ? COLORS.teal : '#2b3b52'}`, boxShadow: activeKey === index ? `0 0 25px ${COLORS.teal}44` : 'none'}}>{key}</div>)}
        </div>
        <div style={{height: 66, marginTop: 14, display: 'grid', placeItems: 'center', borderRadius: 15, fontSize: 25, fontWeight: 750, letterSpacing: 5, color: activeKey === 3 ? '#1b1020' : COLORS.muted, background: activeKey === 3 ? COLORS.red : '#172235', border: `1px solid ${activeKey === 3 ? COLORS.red : '#2b3b52'}`}}>FIRE</div>
      </Panel>
      <div style={{display: 'flex', gap: 18, marginTop: 24}}>
        <Panel style={{flex: 1, padding: 24}}><div style={{fontSize: 35, fontWeight: 800, color: COLORS.amber}}>10 ms</div><div style={{fontSize: 18, color: COLORS.muted, marginTop: 6}}>单次硬超时</div></Panel>
        <Panel style={{flex: 1, padding: 24}}><div style={{fontSize: 35, fontWeight: 800, color: COLORS.teal}}>JSON</div><div style={{fontSize: 18, color: COLORS.muted, marginTop: 6}}>只读快照隔离</div></Panel>
      </div>
    </div>
  </Scene>;
}
