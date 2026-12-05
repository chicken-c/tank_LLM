import React from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../config.js';
import {Panel} from '../components/Theme.jsx';
import {GameArena, PlayerCard} from '../components/GameArena.jsx';
import {Kicker} from './ui.jsx';
import {replayIndexAt} from './replay-timing.js';

export function useReplayFrame(replay, sceneSeconds) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const index = replayIndexAt(replay, sceneSeconds, frame, fps);
  const snapshot = replay.frames[index];
  const latestKill = [...replay.events].reverse().find((event) => event.type === 'kill' && event.time <= snapshot.time + 0.001);
  const ended = index >= replay.frames.length - 1 && Boolean(replay.winner);
  return {snapshot, latestKill, ended, replayTime: snapshot.time};
}

export function SceneHeader({kicker, title, tag, sub, color = COLORS.teal}) {
  return <div style={{position: 'absolute', left: 64, top: 44, right: 64, display: 'flex', alignItems: 'flex-end'}}>
    <div>
      <Kicker color={color}>{kicker}</Kicker>
      <div style={{fontSize: 42, color: COLORS.text, fontWeight: 780, marginTop: 8, letterSpacing: -1}}>{title}</div>
    </div>
    <div style={{marginLeft: 'auto', textAlign: 'right'}}>
      <div style={{color, fontSize: 21, fontWeight: 700, letterSpacing: 1}}>{tag}</div>
      <div style={{color: COLORS.muted, fontSize: 16, marginTop: 6}}>{sub}</div>
    </div>
  </div>;
}

export function ArenaPanel({replay, snapshot, ended, children}) {
  return <Panel style={{position: 'absolute', left: 64, top: 150, width: 1216, height: 760, borderRadius: 22, overflow: 'hidden', padding: 0}}>
    <GameArena replay={replay} snapshot={snapshot} />
    <div style={{position: 'absolute', left: 20, top: 18, display: 'flex', gap: 12}}>
      <span style={{padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.teal, fontSize: 17, fontWeight: 700}}>ROUND {snapshot.round}</span>
      <span style={{padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.text, fontSize: 17, fontFamily: 'ui-monospace, Menlo, monospace'}}>{snapshot.phase === 'playing' ? `${snapshot.timeLeft.toFixed(1)}s` : 'ROUND OVER'}</span>
    </div>
    <div style={{position: 'absolute', right: 20, top: 18, padding: '8px 13px', borderRadius: 9, background: '#07101cdd', color: COLORS.muted, fontSize: 16}}>SEED · {replay.seed}</div>
    {children}
    {ended ? <div style={{position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(4,9,17,.42)'}}>
      <div style={{padding: '22px 44px', borderRadius: 20, background: '#0a1322ee', border: `1px solid ${COLORS.teal}66`, textAlign: 'center'}}>
        <div style={{fontSize: 17, color: COLORS.muted, letterSpacing: 3}}>ROUND WINNER</div>
        <div style={{fontSize: 44, fontWeight: 800, color: COLORS.teal, marginTop: 6}}>{replay.winner}</div>
      </div>
    </div> : null}
  </Panel>;
}

export function KillTicker({event, fallback}) {
  return <div style={{position: 'absolute', left: 64, top: 926, right: 1310, height: 44, display: 'flex', alignItems: 'center', gap: 14}}>
    <span style={{width: 9, height: 9, borderRadius: 9, background: event ? COLORS.red : COLORS.teal, boxShadow: `0 0 15px ${event ? COLORS.red : COLORS.teal}`}} />
    <span style={{fontSize: 21, color: event ? COLORS.text : COLORS.muted}}>{event ? event.text : fallback}</span>
  </div>;
}

export function PlayerList({snapshot, count}) {
  return <>
    <div style={{display: 'flex', justifyContent: 'space-between', color: COLORS.muted, fontSize: 17, marginBottom: 12}}><span>参赛者 / 实时状态</span><span>{count} 名</span></div>
    <div style={{display: 'grid', gap: 12}}>
      {snapshot.players.map((player) => <PlayerCard key={player.seat} player={player} />)}
    </div>
  </>;
}
