import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {COLORS} from '../../config.js';
import {Panel, Scene} from '../../components/Theme.jsx';
import {Headline, Kicker, Reveal, FONT_MONO} from '../ui.jsx';

const commands = [
  {
    at: 0,
    run: 'npm run validate -- --strategy strategies/glm.js --games 10',
    out: [['ok', 'vs 冻结基准 gemini · 10 局 · 固定种子 · 每局换出生位'], ['muted', '胜率 / 击杀 / 错误 / 最大耗时 → validation/glm.json']],
  },
  {
    at: 1,
    run: 'npm run tournament -- --games 20',
    out: [['ok', '1v1 循环赛：每对策略交换座位'], ['ok', '全员混战：20 局 · 座位轮换']],
  },
  {
    at: 2,
    run: 'npm run freeze -- --check',
    out: [['ok', 'SHA-256 ✓ 6 个策略文件与冻结清单一致'], ['muted', '验证之后只允许修 bug，改动需重新验证并重新冻结']],
  },
];

const cards = [
  {at: 1, title: '固定种子 · 座位轮换', body: '减少出生位置带来的偶然性，结果可以复现。', color: COLORS.cyan},
  {at: 1, delay: 0.8, title: '完整比赛报告', body: '胜负、击杀、自杀、错误与策略耗时统一统计。', color: COLORS.teal},
  {at: 2, title: '源码哈希冻结', body: '验证后检查策略是否被改动，让提交边界清晰。', color: COLORS.violet},
];

export function FairScene({duration, captions}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return <Scene duration={duration}>
    <div style={{position: 'absolute', left: 96, top: 64}}>
      <Kicker>FAIR &amp; REPRODUCIBLE</Kicker>
      <Headline size={58} style={{marginTop: 14}}>不只好看，也能认真比赛</Headline>
    </div>

    <Reveal at={captions[0]?.start ?? 0.5} style={{position: 'absolute', left: 96, top: 236}}>
      <Panel style={{width: 1010, height: 640, overflow: 'hidden'}}>
        <div style={{height: 58, display: 'flex', alignItems: 'center', padding: '0 24px', borderBottom: `1px solid ${COLORS.line}`, background: '#0a111d'}}>
          <span style={{color: COLORS.teal, marginRight: 14}}>●</span>
          <span style={{fontSize: 19, color: COLORS.muted, fontFamily: FONT_MONO}}>tank — zsh</span>
        </div>
        <div style={{padding: '30px 36px', fontFamily: FONT_MONO, fontSize: 24, lineHeight: 1.75}}>
          {commands.map((command) => {
            const start = (captions[command.at]?.start ?? 0) * fps;
            const typed = Math.floor(interpolate(frame, [start + 4, start + 4 + command.run.length * 0.9], [0, command.run.length], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));
            const visible = frame >= start;
            return <div key={command.run} style={{marginBottom: 22, opacity: visible ? 1 : 0}}>
              <div><span style={{color: COLORS.teal}}>$</span> <span style={{color: '#e4edf8'}}>{command.run.slice(0, typed)}</span>{typed < command.run.length && visible ? <span style={{color: COLORS.teal}}>|</span> : null}</div>
              {command.out.map(([tone, text], index) => {
                const shownAt = start + 4 + command.run.length * 0.9 + 10 + index * 12;
                const opacity = interpolate(frame, [shownAt, shownAt + 8], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
                return <div key={text} style={{color: tone === 'ok' ? COLORS.teal : COLORS.muted, fontSize: 21, opacity, paddingLeft: 26}}>{tone === 'ok' ? '✓ ' : '  '}{text}</div>;
              })}
            </div>;
          })}
        </div>
      </Panel>
    </Reveal>

    <div style={{position: 'absolute', left: 1130, top: 236, width: 690, display: 'grid', gap: 18}}>
      {cards.map((card) => {
        const at = (captions[card.at]?.start ?? 0) + (card.delay ?? 0);
        return <Reveal key={card.title} at={at}>
          <Panel style={{padding: '26px 28px', borderLeft: `4px solid ${card.color}`}}>
            <div style={{fontSize: 29, fontWeight: 740, color: COLORS.text}}>{card.title}</div>
            <div style={{fontSize: 20, color: COLORS.muted, lineHeight: 1.5, marginTop: 10}}>{card.body}</div>
          </Panel>
        </Reveal>;
      })}
      <Reveal at={(captions[2]?.start ?? 8) + 1.2}>
        <div style={{padding: '4px 6px', color: COLORS.muted, fontSize: 18, fontFamily: FONT_MONO, lineHeight: 1.6}}>
          无头评测不经过 HTTP，<br />直接用同一个 GameEngine 跑完整比赛。
        </div>
      </Reveal>
    </div>
  </Scene>;
}
