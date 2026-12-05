import React from 'react';
import {interpolate, useCurrentFrame} from 'remotion';
import openReplay from '../data/open-replay.json';
import mazeReplay from '../data/maze-replay.json';
import {COLORS, SCENES} from '../config.js';
import {GameArena, PlayerCard} from '../components/GameArena.jsx';
import {Panel, Scene} from '../components/Theme.jsx';

export function GameplayScene() {
  const frame = useCurrentFrame();
  const isMaze = frame >= 300;
  const replay = isMaze ? mazeReplay : openReplay;
  const segmentFrame = isMaze ? frame - 300 : frame;
  const snapshotIndex = Math.min(segmentFrame, replay.frames.length - 1);
  const snapshot = replay.frames[Math.max(0, snapshotIndex)];
  const latestEvent = [...replay.events].reverse().find((event) => event.time <= snapshot.time && event.type === 'kill');
  const cutOpacity = interpolate(frame, [285, 298, 302, 315], [1, 0, 0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const hasEnded = snapshotIndex >= replay.frames.length - 1 && replay.winner;

  return <Scene duration={SCENES.gameplay.duration}>
    <div style={{position: 'absolute', left: 64, top: 42, right: 64, display: 'flex', alignItems: 'center'}}>
      <div>
        <div style={{color: COLORS.teal, fontSize: 17, fontWeight: 700, letterSpacing: 3}}>REAL ENGINE REPLAY · NOT A MOCKUP</div>
        <div style={{fontSize: 44, color: COLORS.text, fontWeight: 780, marginTop: 9}}>{isMaze ? '迷宫对决，寻找射线与角度' : '策略同场，开局即是混战'}</div>
      </div>
      <div style={{marginLeft: 'auto', textAlign: 'right'}}>
        <div style={{color: isMaze ? COLORS.violet : COLORS.teal, fontSize: 22, fontWeight: 700}}>{isMaze ? 'MAZE · 1 V 1' : 'OPEN · 4 STRATEGIES'}</div>
        <div style={{color: COLORS.muted, fontSize: 17, marginTop: 7}}>真实 GameEngine · 30 FPS 采样</div>
      </div>
    </div>
    <div style={{opacity: cutOpacity}}>
      <Panel style={{position: 'absolute', left: 64, top: 160, width: 1216, height: 760, borderRadius: 22, overflow: 'hidden', padding: 0}}>
        <GameArena replay={replay} snapshot={snapshot} />
        <div style={{position: 'absolute', left: 20, top: 18, display: 'flex', gap: 12}}>
          <span style={{padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.teal, fontSize: 17, fontWeight: 700}}>ROUND {snapshot.round}</span>
          <span style={{padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.text, fontSize: 17, fontFamily: 'monospace'}}>{snapshot.phase === 'playing' ? `${snapshot.timeLeft.toFixed(1)}s` : 'ROUND OVER'}</span>
        </div>
        <div style={{position: 'absolute', right: 20, top: 18, padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.muted, fontSize: 16}}>SEED · {replay.seed}</div>
        {hasEnded ? <div style={{position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(4,9,17,.42)'}}>
          <div style={{padding: '25px 45px', borderRadius: 20, background: '#0a1322ee', border: `1px solid ${COLORS.teal}66`, textAlign: 'center'}}>
            <div style={{fontSize: 18, color: COLORS.muted, letterSpacing: 3}}>ROUND WINNER</div>
            <div style={{fontSize: 46, fontWeight: 800, color: COLORS.teal, marginTop: 8}}>{replay.winner}</div>
          </div>
        </div> : null}
      </Panel>
      <div style={{position: 'absolute', left: 1310, top: 160, width: 546}}>
        <div style={{display: 'flex', justifyContent: 'space-between', color: COLORS.muted, fontSize: 18, marginBottom: 14}}><span>参赛者 / 实时状态</span><span>{replay.names.length} 名</span></div>
        <div style={{display: 'grid', gap: 13}}>
          {snapshot.players.map((player) => <PlayerCard key={player.seat} player={player} />)}
        </div>
        {!isMaze ? <Panel style={{marginTop: 16, padding: '19px 22px', color: COLORS.muted, fontSize: 18, lineHeight: 1.55}}>
          每个动作都来自 <span style={{color: COLORS.teal, fontFamily: 'monospace'}}>decide()</span> 的返回值；侧栏同步显示油门、转向与装填。
        </Panel> : <Panel style={{marginTop: 16, padding: '19px 22px', color: COLORS.muted, fontSize: 18, lineHeight: 1.55}}>
          墙体既是掩体，也是弹道工具。<span style={{color: COLORS.amber}}>反弹后的子弹</span>，甚至可能击中发射者自己。
        </Panel>}
      </div>
    </div>
    <div style={{position: 'absolute', left: 64, right: 64, bottom: 35, height: 58, display: 'flex', alignItems: 'center', gap: 18}}>
      <span style={{width: 9, height: 9, borderRadius: 9, background: latestEvent ? COLORS.red : COLORS.teal, boxShadow: `0 0 15px ${latestEvent ? COLORS.red : COLORS.teal}`}} />
      <span style={{fontSize: 22, color: latestEvent ? COLORS.text : COLORS.muted}}>{latestEvent ? latestEvent.text : isMaze ? '观察、寻路、瞄准——每一步都由策略代码完成' : '移动、转向、开火——策略正在逐帧竞争'}</span>
      <span style={{marginLeft: 'auto', color: COLORS.muted, fontSize: 17, fontFamily: 'monospace'}}>110 px/s　·　320 px/s　·　0.5s COOLDOWN</span>
    </div>
  </Scene>;
}
