import React from 'react';
import {Composition} from 'remotion';
import {Cover34, Cover43, CoverLandscape, CoverPortrait} from './cover/Cover.jsx';
import {FPS} from './config.js';

// 视频封面：16:9 / 9:16 / 4:3 / 3:4，各 1 帧即可（用 remotion still 输出）。
export function RemotionRootCover() {
  return <>
    <Composition id="TankCover169" component={CoverLandscape} durationInFrames={30} fps={FPS} width={1920} height={1080} />
    <Composition id="TankCover916" component={CoverPortrait} durationInFrames={30} fps={FPS} width={1080} height={1920} />
    <Composition id="TankCover43" component={Cover43} durationInFrames={30} fps={FPS} width={1440} height={1080} />
    <Composition id="TankCover34" component={Cover34} durationInFrames={30} fps={FPS} width={1080} height={1440} />
  </>;
}
