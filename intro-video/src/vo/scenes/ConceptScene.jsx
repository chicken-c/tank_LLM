import React from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import {CodeWindow, Headline, Kicker, Reveal, T, useReveal} from '../ui.jsx';

const codeLines = [
  [<T key="c" tone="comment">// strategies/gemini.js —— 模型只写这一次</T>],
  [<T key="k" tone="keyword">function</T>, <T key="f" tone="fn"> decide</T>, '(obs, state) {'],
  ['  ', <T key="c" tone="comment">// 完整地图、全部坦克与子弹</T>],
  ['  ', <T key="k" tone="keyword">const</T>, ' target = ', <T key="f" tone="fn">nearestEnemy</T>, '(obs);'],
  ['  ', <T key="k" tone="keyword">const</T>, ' aim = ', <T key="f" tone="fn">leadAngle</T>, '(obs, target);'],
  ['  ', <T key="k" tone="keyword">return</T>, ' {'],
  ['    up: ', <T key="f" tone="fn">clearPath</T>, '(obs, target),'],
  ['    left: aim < 0, right: aim > 0,'],
  ['    fire: ', <T key="f" tone="fn">canHit</T>, '(obs, target),'],
  ['  };'],
  ['}'],
];

const steps = [
  {title: '模型写一次策略', body: '产出一个 strategies/*.js，定义坦克怎么观察、怎么行动。', icon: '{ }', color: COLORS.violet, at: 1},
  {title: '服务器每帧执行', body: '60Hz 调用 decide(obs, state)，模型不必留在回路里。', icon: '60', color: COLORS.teal, at: 2},
  {title: '浏览器实时观战', body: 'Canvas 绘制战场，SSE 推送快照，比分与操作同步显示。', icon: '◉', color: COLORS.cyan, at: 2, delay: 0.9},
];

export function ConceptScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const typeStart = (captions[1]?.start ?? 2) * fps;
  const obsGlow = useReveal(captions[2]?.start ?? 6, {damping: 160});
  const actionGlow = useReveal((captions[2]?.start ?? 6) + 1.6, {damping: 160});
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 96, top: 64}}>
      <Kicker>HOW IT WORKS</Kicker>
      <Headline size={58} style={{marginTop: 14}}>模型负责写策略，代码负责战斗</Headline>
    </div>

    <div style={{position: 'absolute', left: 96, top: 230, width: 1010}}>
      <Reveal at={(captions[0]?.start ?? 0.5) + 0.4}>
        <CodeWindow title="strategies/gemini.js">
          {codeLines.map((line, index) => {
            const shown = frame >= typeStart + index * 9;
            const highlightLine = (index === 2 || index === 3) && obsGlow > 0.5;
            const highlightReturn = index >= 5 && index <= 9 && actionGlow > 0.5;
            return <div key={index} style={{
              display: 'flex', gap: 22, opacity: shown ? 1 : 0.12, transform: `translateX(${shown ? 0 : -8}px)`,
              background: highlightLine ? `${COLORS.cyan}14` : highlightReturn ? `${COLORS.teal}14` : 'transparent',
              margin: '0 -30px', padding: `0 ${highlightLine || highlightReturn ? 30 : 30}px`,
              borderLeft: highlightLine ? `3px solid ${COLORS.cyan}` : highlightReturn ? `3px solid ${COLORS.teal}` : '3px solid transparent',
            }}>
              <span style={{width: 34, color: '#4d5f78', textAlign: 'right', flexShrink: 0}}>{index + 1}</span>
              <span style={{whiteSpace: 'pre'}}>{line}</span>
            </div>;
          })}
          <div style={{display: 'flex', gap: 12, marginTop: 22}}>
            <span style={{padding: '7px 14px', borderRadius: 8, background: '#16233a', color: COLORS.cyan, fontSize: 18, fontFamily: 'ui-monospace, Menlo, monospace'}}>obs → 观察</span>
            <span style={{padding: '7px 14px', borderRadius: 8, background: '#16233a', color: COLORS.teal, fontSize: 18, fontFamily: 'ui-monospace, Menlo, monospace'}}>state → 回合内记忆</span>
            <span style={{padding: '7px 14px', borderRadius: 8, background: '#16233a', color: COLORS.muted, fontSize: 18, fontFamily: 'ui-monospace, Menlo, monospace'}}>return → 虚拟按键</span>
          </div>
        </CodeWindow>
      </Reveal>
    </div>

    <div style={{position: 'absolute', left: 1130, top: 230, width: 690, display: 'grid', gap: 20}}>
      {steps.map((step) => {
        const at = (captions[step.at]?.start ?? 4) + (step.delay ?? 0);
        return <Reveal key={step.title} at={at}>
          <Panel style={{padding: '26px 28px', borderLeft: `4px solid ${step.color}`, minHeight: 150}}>
            <div style={{display: 'flex', alignItems: 'center', gap: 18}}>
              <div style={{width: 64, height: 64, borderRadius: 16, display: 'grid', placeItems: 'center', background: `${step.color}1f`, color: step.color, fontSize: 24, fontWeight: 800, fontFamily: 'ui-monospace, Menlo, monospace'}}>{step.icon}</div>
              <div style={{fontSize: 30, fontWeight: 740, color: COLORS.text}}>{step.title}</div>
            </div>
            <div style={{fontSize: 21, lineHeight: 1.55, color: COLORS.muted, marginTop: 16}}>{step.body}</div>
          </Panel>
        </Reveal>;
      })}
    </div>

    <Reveal at={captions[0]?.start ?? 0.5} style={{position: 'absolute', left: 96, bottom: 112}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 16, color: COLORS.muted, fontSize: 22}}>
        <span style={{color: COLORS.red, fontSize: 26}}>✕</span> 不是「每一步都问模型」
        <span style={{color: '#3b4b63', margin: '0 8px'}}>|</span>
        <span style={{color: COLORS.teal, fontSize: 26}}>✓</span> 而是「让代码接管每一帧」
      </div>
    </Reveal>
  </Scene>;
}
