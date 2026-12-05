import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import openReplay from '../../data/open-replay.json';
import {ArenaPanel, KillTicker, PlayerList, SceneHeader, useReplayFrame} from '../ArenaPanel.jsx';
import {Reveal} from '../ui.jsx';

export function BattleOpenScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const seconds = duration / fps;
  const {snapshot, latestKill, ended, replayTime} = useReplayFrame(openReplay, seconds);
  const cutIn = interpolate(frame, [0, 14], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const explainAt = captions[2]?.start ?? 6;
  return <Scene duration={duration}>
    <div style={{opacity: cutIn}}>
      <SceneHeader kicker="REAL ENGINE REPLAY · NOT A MOCKUP" title="四辆坦克，同一场混战" tag="OPEN · 4 STRATEGIES" sub="真实 GameEngine · 30 FPS 采样" />
      <ArenaPanel replay={openReplay} snapshot={snapshot} ended={ended} />
      <div style={{position: 'absolute', left: 1310, top: 150, width: 546}}>
        <PlayerList snapshot={snapshot} count={openReplay.names.length} />
        <Reveal at={explainAt} style={{marginTop: 16}}>
          <Panel style={{padding: '18px 22px', borderLeft: `4px solid ${COLORS.teal}`, color: COLORS.muted, fontSize: 19, lineHeight: 1.55}}>
            每个动作都来自 <span style={{color: COLORS.teal, fontFamily: 'ui-monospace, Menlo, monospace'}}>decide()</span> 的返回值；右侧同步显示油门、转向与装填进度。
          </Panel>
        </Reveal>
      </div>
      <KillTicker event={latestKill} fallback="移动、转向、开火——策略正在逐帧竞争" />
      <div style={{position: 'absolute', right: 64, top: 926, color: COLORS.muted, fontSize: 16, fontFamily: 'ui-monospace, Menlo, monospace'}}>110 px/s　·　320 px/s　·　0.5s COOLDOWN　·　t = {replayTime.toFixed(1)}s</div>
    </div>
  </Scene>;
}
