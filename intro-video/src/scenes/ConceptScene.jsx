import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS, SCENES} from '../config.js';
import {Panel, Scene, SectionTitle} from '../components/Theme.jsx';

const steps = [
  {number: '01', icon: '</>', title: '模型写一次策略', body: '产出一个独立的 JavaScript 文件，定义坦克如何观察与行动。', color: COLORS.violet},
  {number: '02', icon: '60', title: '服务器持续执行', body: '每个 tick 调用 decide()，模型无需留在实时对战回路里。', color: COLORS.teal},
  {number: '03', icon: '◉', title: '浏览器实时观战', body: 'Canvas 绘制战场，SSE 推送状态，比分与操作清晰可见。', color: COLORS.cyan},
];

export function ConceptScene() {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return <Scene duration={SCENES.concept.duration}>
    <div style={{position: 'absolute', left: 100, top: 82}}>
      <SectionTitle kicker="HOW IT WORKS" title="模型负责思考，代码负责战斗" subtitle="不是每一步都问模型下一步怎么走，而是让策略代码接管每一帧。" />
    </div>
    <div style={{position: 'absolute', left: 100, right: 100, top: 350, display: 'flex', gap: 28}}>
      {steps.map((step, index) => {
        const enter = spring({frame: frame - index * 10, fps, config: {damping: 180}});
        return <React.Fragment key={step.number}>
          <Panel style={{width: 530, height: 385, padding: 34, opacity: enter, transform: `translateY(${(1 - enter) * 35}px)`, borderTop: `3px solid ${step.color}`}}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
              <span style={{fontSize: 18, color: COLORS.muted, fontFamily: 'monospace'}}>{step.number}</span>
              <div style={{width: 82, height: 82, borderRadius: 22, display: 'grid', placeItems: 'center', background: `${step.color}18`, color: step.color, fontSize: 31, fontWeight: 800, fontFamily: 'monospace'}}>{step.icon}</div>
            </div>
            <div style={{fontSize: 34, fontWeight: 750, color: COLORS.text, marginTop: 28}}>{step.title}</div>
            <div style={{fontSize: 23, lineHeight: 1.65, color: COLORS.muted, marginTop: 18}}>{step.body}</div>
          </Panel>
          {index < 2 ? <div style={{alignSelf: 'center', color: COLORS.teal, fontSize: 38, margin: '0 -12px', zIndex: 2}}>→</div> : null}
        </React.Fragment>;
      })}
    </div>
    <div style={{position: 'absolute', left: 100, right: 100, bottom: 88, display: 'flex', justifyContent: 'center', gap: 70, color: COLORS.muted, fontSize: 22}}>
      <span><b style={{color: COLORS.text, fontSize: 30}}>60 Hz</b>　固定步长权威模拟</span>
      <span><b style={{color: COLORS.text, fontSize: 30}}>30 Hz</b>　SSE 观战快照</span>
      <span><b style={{color: COLORS.text, fontSize: 30}}>0</b>　第三方运行时依赖</span>
    </div>
  </Scene>;
}
