import React from 'react';
import {Composition} from 'remotion';
import {TankIntroVO} from './vo/TankIntroVO.jsx';
import timeline from './data/timeline.json';
import {FPS, HEIGHT, WIDTH} from './config.js';

export function RemotionRootVO() {
  return <Composition
    id="TankIntroVO"
    component={TankIntroVO}
    durationInFrames={timeline.totalFrames}
    fps={FPS}
    width={WIDTH}
    height={HEIGHT}
  />;
}
