import React from 'react';
import {Composition} from 'remotion';
import {TankIntro} from './TankIntro.jsx';
import {DURATION_IN_FRAMES, FPS, HEIGHT, WIDTH} from './config.js';

export function RemotionRoot() {
  return <Composition
    id="TankIntro"
    component={TankIntro}
    durationInFrames={DURATION_IN_FRAMES}
    fps={FPS}
    width={WIDTH}
    height={HEIGHT}
  />;
}
