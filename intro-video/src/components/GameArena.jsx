import React from 'react';
import {COLORS} from '../config.js';

export function GameArena({replay, snapshot, style = {}, highlightBounces = false}) {
  const players = snapshot?.players ?? [];
  const bullets = snapshot?.bullets ?? [];
  const particles = snapshot?.particles ?? [];
  return (
    <svg viewBox="0 0 1280 800" style={{display: 'block', width: '100%', height: '100%', ...style}}>
      <defs>
        <filter id="bulletGlow" x="-200%" y="-200%" width="500%" height="500%">
          <feGaussianBlur stdDeviation="5" result="blur" />
          <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <pattern id="arenaGrid" width="80" height="80" patternUnits="userSpaceOnUse">
          <path d="M80 0H0V80" fill="none" stroke="#18263a" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="1280" height="800" fill="#0a111d" />
      <rect width="1280" height="800" fill="url(#arenaGrid)" opacity=".55" />
      {players.map((player) => <circle key={`spawn-${player.id ?? player.seat}`} cx={player.x} cy={player.y} r="42" fill={player.color} opacity=".035" />)}
      {replay.walls.map(([x1, y1, x2, y2], index) => (
        <g key={index}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#4b5f7c" strokeWidth="14" strokeLinecap="round" opacity=".18" />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#70829b" strokeWidth="8" strokeLinecap="round" />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#b6c4d6" strokeWidth="2" strokeLinecap="round" opacity=".42" />
        </g>
      ))}
      {particles.map((particle, index) => {
        const alpha = Math.max(0, Math.min(1, particle.life / (particle.maxLife || 1)));
        return <circle key={index} cx={particle.x} cy={particle.y} r={Math.max(2, particle.size * alpha)} fill={particle.color} opacity={alpha} />;
      })}
      {bullets.map((bullet, index) => {
        const dx = Math.cos(bullet.angle) * 18;
        const dy = Math.sin(bullet.angle) * 18;
        return <g key={index} filter="url(#bulletGlow)">
          <line x1={bullet.x - dx} y1={bullet.y - dy} x2={bullet.x} y2={bullet.y} stroke={COLORS.amber} strokeWidth="5" strokeLinecap="round" opacity=".35" />
          <circle cx={bullet.x} cy={bullet.y} r="5" fill="#fff4bf" />
          {highlightBounces ? <text x={bullet.x + 10} y={bullet.y - 10} fill={COLORS.amber} fontSize="16">{bullet.bouncesLeft}</text> : null}
        </g>;
      })}
      {players.map((player) => {
        const degrees = player.angle * 180 / Math.PI;
        return <g key={`${player.seat}-${player.name}`} opacity={player.alive ? 1 : 0.25}>
          <g transform={`translate(${player.x} ${player.y}) rotate(${degrees})`}>
            <rect x="-15" y="-18" width="30" height="7" rx="3" fill="#1c2737" />
            <rect x="-15" y="11" width="30" height="7" rx="3" fill="#1c2737" />
            <rect x="-13" y="-13" width="26" height="26" rx="6" fill={player.alive ? player.color : '#64748b'} stroke="#e6edf7" strokeOpacity=".35" />
            <rect x="3" y="-3" width="22" height="6" rx="3" fill="#d9e5f2" />
            <circle cx="-4" cy="0" r="5" fill="#fff" />
          </g>
          <text x={player.x} y={player.y - 29} textAnchor="middle" fill={player.color} fontSize="18" fontWeight="700" style={{paintOrder: 'stroke', stroke: '#07101c', strokeWidth: 5}}>{player.name}</text>
        </g>;
      })}
    </svg>
  );
}

export function PlayerCard({player}) {
  const loaded = Math.max(0, Math.min(1, 1 - (player.cooldown || 0) / 0.5));
  const keyStyle = (active) => ({
    display: 'grid', placeItems: 'center', width: 34, height: 30, borderRadius: 7,
    background: active ? `${player.color}44` : '#172235', color: active ? '#fff' : '#6e8098',
    border: `1px solid ${active ? player.color : '#2a3950'}`, fontSize: 17, fontWeight: 700,
  });
  return <div style={{
    position: 'relative', overflow: 'hidden', padding: '17px 18px 15px', borderRadius: 17,
    background: player.alive ? '#101b2c' : '#0c1320', border: `1px solid ${player.alive ? player.color + '66' : '#263248'}`,
    opacity: player.alive ? 1 : 0.55,
  }}>
    <div style={{position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: player.color}} />
    <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
      <span style={{width: 11, height: 11, borderRadius: 10, background: player.color, boxShadow: `0 0 14px ${player.color}`}} />
      <span style={{fontSize: 24, fontWeight: 700, color: COLORS.text}}>{player.name}</span>
      <span style={{marginLeft: 'auto', fontSize: 15, color: COLORS.muted}}>{player.alive ? 'RUNNING' : 'K.O.'}</span>
      <span style={{fontSize: 28, fontWeight: 800, color: player.color}}>{player.score}</span>
    </div>
    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12}}>
      <span style={{fontSize: 16, color: COLORS.muted}}>击杀 {player.kills} · 阵亡 {player.deaths}</span>
      <div style={{display: 'flex', gap: 5}}>
        <span style={keyStyle(player.turn === 'left')}>←</span>
        <span style={keyStyle(player.throttle === 'forward')}>↑</span>
        <span style={keyStyle(player.throttle === 'backward')}>↓</span>
        <span style={keyStyle(player.turn === 'right')}>→</span>
      </div>
    </div>
    <div style={{height: 5, background: '#263248', borderRadius: 5, marginTop: 14, overflow: 'hidden'}}>
      <div style={{height: '100%', width: `${loaded * 100}%`, background: loaded >= 1 ? COLORS.teal : player.color}} />
    </div>
  </div>;
}
