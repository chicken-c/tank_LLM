import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import mazeReplay from '../../data/maze-replay.json';
import {ArenaPanel, KillTicker, PlayerList, SceneHeader, useReplayFrame} from '../ArenaPanel.jsx';
import {Reveal, FONT_MONO} from '../ui.jsx';

function BounceDemo() {
  const frame = useCurrentFrame();
  const points = [[30, 150], [250, 30], [250, 150], [470, 30], [470, 150]];
  const progress = ((frame % 90) / 90) * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(progress));
  const local = progress - index;
  const a = points[index];
  const b = points[index + 1];
  const x = a[0] + (b[0] - a[0]) * local;
  const y = a[1] + (b[1] - a[1]) * local;
  return <svg viewBox="0 0 500 180" style={{width: '100%', height: 120}}>
    <rect x="4" y="4" width="492" height="172" rx="14" fill="#09111d" stroke="#26374e" />
    <polyline points={points.map((point) => point.join(',')).join(' ')} fill="none" stroke={`${COLORS.amber}44`} strokeWidth="3" strokeDasharray="8 8" />
    {points.slice(1, -1).map(([px, py], i) => <circle key={i} cx={px} cy={py} r="7" fill={COLORS.amber} opacity=".55" />)}
    <circle cx={x} cy={y} r="7" fill="#fff4bf" style={{filter: `drop-shadow(0 0 7px ${COLORS.amber})`}} />
  </svg>;
}

const rules = [
  {title: '反弹弹道', value: 'MAX 5', body: '子弹最多反弹 5 次，反弹后可能击中发射者。', color: COLORS.amber, at: 0, demo: 'bounce'},
  {title: '一击必杀', value: '1 HIT', body: '命中即被击毁；开火冷却 0.5 秒。', color: COLORS.red, at: 0, delay: 0.6},
  {title: '回合计分', value: 'FIRST 5', body: '活到最后得 1 分，先到 5 分赢下整场。', color: COLORS.teal, at: 2, demo: 'score'},
];

export function BattleMazeScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const seconds = duration / fps;
  const {snapshot, latestKill, ended, replayTime} = useReplayFrame(mazeReplay, seconds);
  const cutIn = interpolate(frame, [0, 14], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const wallAt = captions[1]?.start ?? 5;
  const wallGlow = interpolate(frame, [wallAt * fps, wallAt * fps + 15, wallAt * fps + 150, wallAt * fps + 165], [0, 1, 1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  return <Scene duration={duration}>
    <div style={{opacity: cutIn}}>
      <SceneHeader kicker="REAL ENGINE REPLAY · MAZE" title="迷宫对决：墙既是掩体，也是弹道" tag="MAZE · 1 V 1" sub="递归分割迷宫 · 真实策略文件" color={COLORS.violet} />
      <ArenaPanel replay={mazeReplay} snapshot={snapshot} ended={ended}>
        <div style={{
          position: 'absolute', left: 20, bottom: 20, padding: '10px 16px', borderRadius: 10,
          background: '#07101cdd', border: `1px solid ${COLORS.violet}${Math.round(wallGlow * 255).toString(16).padStart(2, '0')}`,
          color: wallGlow > 0.5 ? COLORS.text : COLORS.muted, fontSize: 18, opacity: 0.6 + wallGlow * 0.4,
        }}>
          墙厚 8px · 不可摧毁 · <span style={{color: COLORS.violet}}>挡住射线，也改变弹道</span>
        </div>
      </ArenaPanel>
      <div style={{position: 'absolute', left: 1310, top: 150, width: 546}}>
        <PlayerList snapshot={snapshot} count={mazeReplay.names.length} />
        <div style={{display: 'grid', gap: 12, marginTop: 16}}>
          {rules.map((rule) => {
            const at = (captions[rule.at]?.start ?? 0) + (rule.delay ?? 0);
            const active = frame >= at * fps;
            return <Reveal key={rule.title} at={at} translateY={16}>
              <Panel style={{
                padding: '16px 20px 14px', borderLeft: `4px solid ${rule.color}`,
                boxShadow: active ? `0 0 ${18 + 10 * Math.sin(frame / 6)}px ${rule.color}22` : 'none',
              }}>
                <div style={{display: 'flex', alignItems: 'center'}}>
                  <span style={{fontSize: 25, fontWeight: 740, color: COLORS.text}}>{rule.title}</span>
                  <span style={{marginLeft: 'auto', color: rule.color, fontSize: 20, fontWeight: 800, fontFamily: FONT_MONO}}>{rule.value}</span>
                </div>
                {rule.demo === 'bounce' ? <div style={{margin: '4px -10px 0'}}><BounceDemo /></div> : null}
                {rule.demo === 'score' ? <div style={{display: 'flex', gap: 8, margin: '14px 0 6px'}}>{[1, 2, 3, 4, 5].map((n) => <div key={n} style={{width: 34, height: 26, borderRadius: 6, background: n <= Math.floor(frame / 14) % 6 ? rule.color : '#223249'}} />)}</div> : null}
                <div style={{fontSize: 18, color: COLORS.muted, lineHeight: 1.5, marginTop: rule.demo ? 6 : 10}}>{rule.body}</div>
              </Panel>
            </Reveal>;
          })}
        </div>
      </div>
      <KillTicker event={latestKill} fallback="观察、寻路、瞄准——每一步都由策略代码完成" />
      <div style={{position: 'absolute', right: 64, top: 926, color: COLORS.muted, fontSize: 16, fontFamily: FONT_MONO}}>ROUND 60s　·　t = {replayTime.toFixed(1)}s</div>
    </div>
  </Scene>;
}
