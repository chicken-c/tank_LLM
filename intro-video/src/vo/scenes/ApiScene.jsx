import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import {Badge, CodeWindow, Headline, Keycap, Kicker, Reveal, T, FONT_MONO} from '../ui.jsx';

const codeLines = [
  [<T key="k" tone="keyword">function</T>, <T key="f" tone="fn"> decide</T>, '(obs, state) {'],
  ['  ', <T key="c" tone="comment">// 完整地图、全部坦克与子弹</T>],
  ['  ', <T key="k" tone="keyword">const</T>, ' target = ', <T key="f" tone="fn">nearestEnemy</T>, '(obs);'],
  ['  ', <T key="k" tone="keyword">return</T>, ' {'],
  ['    up: ', <T key="f" tone="fn">clearPath</T>, '(obs, target),'],
  ['    down: ', <T key="k" tone="keyword">false</T>, ','],
  ['    left: aim < 0, right: aim > 0,'],
  ['    fire: ', <T key="f" tone="fn">canHit</T>, '(obs, target),'],
  ['  };'],
  ['}'],
];

const obsJson = [
  [<T key="p">{'{'}</T>],
  ['  map: ', <T key="p">{'{'}</T>, ' walls: ', <T key="n" tone="num">44</T>, ', seed: ', <T key="s" tone="string">"tank-trouble"</T>, ' ', <T key="p">{'}'}</T>, ','],
  ['  tanks: ', <T key="p">{'['}</T>, <T key="c" tone="comment">{'/* 全部坦克：位置、角度、存活 */'}</T>, <T key="p">{']'}</T>, ','],
  ['  bullets: ', <T key="p">{'['}</T>, <T key="c" tone="comment">{'/* 全部子弹：位置、方向、剩余反弹 */'}</T>, <T key="p">{']'}</T>, ','],
  ['  me: ', <T key="p">{'{'}</T>, ' x, y, angle, cooldown ', <T key="p">{'}'}</T>, ','],
  ['  helpers: ', <T key="p">{'['}</T>, <T key="s" tone="string">"lineBlocked"</T>, ', ', <T key="s" tone="string">"nextWaypoint"</T>, ', …', <T key="p">{']'}</T>, ','],
  [<T key="p">{'}'}</T>],
];

const KEYS = [
  {label: '←', at: 1.7, color: COLORS.teal, note: '逆时针'},
  {label: '↑', at: 0.4, color: COLORS.teal, note: '前进'},
  {label: '↓', at: 0.9, color: COLORS.teal, note: '后退'},
  {label: '→', at: 2.0, color: COLORS.teal, note: '顺时针'},
];

export function ApiScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const keyBase = (captions[1]?.start ?? 2.5);
  const obsAt = captions[2]?.start ?? 6;
  const timeoutAt = captions[3]?.start ?? 9;
  const pulse = 0.5 + 0.5 * Math.sin(Math.max(0, frame - timeoutAt * fps) / 4);
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 96, top: 64}}>
      <Kicker>STRATEGY API</Kicker>
      <Headline size={58} style={{marginTop: 14}}>五个虚拟按键，就是全部接口</Headline>
    </div>

    <div style={{position: 'absolute', left: 96, top: 232, width: 1000}}>
      <Reveal at={captions[0]?.start ?? 0.6}>
        <CodeWindow title="strategies/my-tank.js" bodyStyle={{fontSize: 21, lineHeight: 1.45, padding: '18px 28px'}}>
          {codeLines.map((line, index) => {
            const isReturn = index >= 3 && index <= 8;
            const shown = frame >= (captions[0]?.start ?? 0.6) * fps + index * 5;
            return <div key={index} style={{
              display: 'flex', gap: 20, opacity: shown ? 1 : 0.1,
              background: isReturn && frame >= keyBase * fps ? `${COLORS.teal}12` : 'transparent',
              borderLeft: isReturn && frame >= keyBase * fps ? `3px solid ${COLORS.teal}` : '3px solid transparent',
              margin: '0 -28px', padding: '0 25px',
            }}>
              <span style={{width: 30, color: '#4d5f78', textAlign: 'right', flexShrink: 0}}>{index + 1}</span>
              <span style={{whiteSpace: 'pre'}}>{line}</span>
            </div>;
          })}
        </CodeWindow>
      </Reveal>
    </div>

    <div style={{position: 'absolute', left: 96, top: 656, width: 1000}}>
      <Reveal at={obsAt} translateY={18}>
        <Panel style={{padding: '16px 28px', borderLeft: `4px solid ${COLORS.cyan}`}}>
          <div style={{display: 'flex', alignItems: 'center', gap: 14, marginBottom: 6}}>
            <span style={{color: COLORS.cyan, fontWeight: 800, fontSize: 21, fontFamily: FONT_MONO}}>obs</span>
            <span style={{color: COLORS.muted, fontSize: 18}}>每 tick 注入的只读 JSON 快照</span>
            <Badge color={COLORS.cyan} style={{marginLeft: 'auto', fontSize: 15, padding: '4px 12px'}}>JSON SNAPSHOT</Badge>
          </div>
          <div style={{fontFamily: FONT_MONO, fontSize: 19, lineHeight: 1.45, color: '#cfdae9'}}>
            {obsJson.map((line, index) => <div key={index} style={{whiteSpace: 'pre'}}>{line}</div>)}
          </div>
        </Panel>
      </Reveal>
    </div>

    <div style={{position: 'absolute', left: 1130, top: 232, width: 700}}>
      <Reveal at={(captions[0]?.start ?? 0.5) + 0.5}>
        <Panel style={{padding: '30px 34px 28px'}}>
          <div style={{display: 'flex', justifyContent: 'center', gap: 16, marginBottom: 16}}>
            {KEYS.map((key) => {
              const active = frame >= (keyBase + key.at) * fps && frame < (keyBase + key.at + 0.55) * fps;
              return <div key={key.label} style={{display: 'grid', justifyItems: 'center', gap: 8}}>
                <Keycap label={key.label} active={active} width={104} height={94} fontSize={40} />
                <span style={{fontSize: 16, color: active ? COLORS.teal : COLORS.muted}}>{key.note}</span>
              </div>;
            })}
          </div>
          <Keycap label="FIRE" active={frame >= (keyBase + 2.6) * fps && frame < (keyBase + 3.3) * fps} color={COLORS.red} width="100%" height={82} fontSize={30} />
          <div style={{textAlign: 'center', color: COLORS.muted, fontSize: 17, marginTop: 10}}>fire: true → 引擎裁决 0.5s 冷却</div>
        </Panel>
      </Reveal>
      <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginTop: 20}}>
        <Reveal at={timeoutAt}>
          <Panel style={{padding: '22px 24px', borderLeft: `4px solid ${COLORS.amber}`, boxShadow: `0 0 ${Math.round(pulse * 40)}px ${COLORS.amber}33`}}>
            <div style={{fontSize: 44, fontWeight: 800, color: COLORS.amber, fontFamily: FONT_MONO}}>10 ms</div>
            <div style={{fontSize: 20, color: COLORS.muted, marginTop: 6}}>单次 decide 硬超时</div>
          </Panel>
        </Reveal>
        <Reveal at={timeoutAt + 0.3}>
          <Panel style={{padding: '22px 24px', borderLeft: `4px solid ${COLORS.violet}`}}>
            <div style={{fontSize: 44, fontWeight: 800, color: COLORS.violet, fontFamily: FONT_MONO}}>vm</div>
            <div style={{fontSize: 20, color: COLORS.muted, marginTop: 6}}>node:vm 沙箱 · 只读快照</div>
          </Panel>
        </Reveal>
      </div>
    </div>
  </Scene>;
}
