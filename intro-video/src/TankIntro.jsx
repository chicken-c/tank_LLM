import React from 'react';
import {AbsoluteFill, Audio, Sequence, staticFile} from 'remotion';
import {Backdrop} from './components/Theme.jsx';
import {SCENES} from './config.js';
import {IntroScene} from './scenes/IntroScene.jsx';
import {ConceptScene} from './scenes/ConceptScene.jsx';
import {StrategyScene} from './scenes/StrategyScene.jsx';
import {GameplayScene} from './scenes/GameplayScene.jsx';
import {RulesScene} from './scenes/RulesScene.jsx';
import {CompetitionScene} from './scenes/CompetitionScene.jsx';
import {OutroScene} from './scenes/OutroScene.jsx';

const sceneComponents = [
  ['intro', IntroScene],
  ['concept', ConceptScene],
  ['strategy', StrategyScene],
  ['gameplay', GameplayScene],
  ['rules', RulesScene],
  ['competition', CompetitionScene],
  ['outro', OutroScene],
];

export function TankIntro() {
  return <AbsoluteFill style={{fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif'}}>
    <Backdrop />
    <Audio src={staticFile('soundtrack.wav')} volume={0.72} />
    {sceneComponents.map(([key, Component]) => <Sequence key={key} from={SCENES[key].from} durationInFrames={SCENES[key].duration} name={key}>
      <Component />
    </Sequence>)}
  </AbsoluteFill>;
}
