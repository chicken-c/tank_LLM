import React from 'react';
import {AbsoluteFill, Audio, Sequence, staticFile} from 'remotion';
import {Backdrop} from '../components/Theme.jsx';
import timeline from '../data/timeline.json';
import {CaptionBar} from './CaptionBar.jsx';
import {TitleScene} from './scenes/TitleScene.jsx';
import {ConceptScene} from './scenes/ConceptScene.jsx';
import {LoopScene} from './scenes/LoopScene.jsx';
import {ApiScene} from './scenes/ApiScene.jsx';
import {BattleOpenScene} from './scenes/BattleOpenScene.jsx';
import {BattleMazeScene} from './scenes/BattleMazeScene.jsx';
import {FairScene} from './scenes/FairScene.jsx';
import {OutroScene} from './scenes/OutroScene.jsx';

const COMPONENTS = {
  title: TitleScene,
  concept: ConceptScene,
  loop: LoopScene,
  api: ApiScene,
  battleOpen: BattleOpenScene,
  battleMaze: BattleMazeScene,
  fair: FairScene,
  outro: OutroScene,
};

// 相邻场景交叉叠化的帧数；场景内的字幕时间会相应换算到 Sequence 的起点。
const OVERLAP = 12;
const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

export function TankIntroVO() {
  const {fps, scenes} = timeline;
  const allCaptions = scenes.flatMap((scene) => scene.captions);
  return <AbsoluteFill style={{fontFamily: FONT, background: COLORS_BG}}>
    <Backdrop />
    <Audio src={staticFile('soundtrack-vo.wav')} volume={0.9} />
    {!timeline.estimated ? scenes.map((scene) => <Sequence
      key={`voice-${scene.id}`}
      from={Math.round(scene.voiceStart * fps)}
      durationInFrames={Math.ceil(scene.voiceDuration * fps) + 12}
      name={`voice · ${scene.id}`}
    >
      <Audio src={staticFile(scene.audio)} volume={1} />
    </Sequence>) : null}

    {scenes.map((scene, index) => {
      const Component = COMPONENTS[scene.scene];
      const lead = index === 0 ? 0 : OVERLAP;
      const from = Math.round(scene.from * fps) - lead;
      const durationInFrames = Math.round(scene.duration * fps) + lead + (index < scenes.length - 1 ? OVERLAP : 0);
      const startSeconds = from / fps;
      const captions = scene.captions.map((caption) => ({
        text: caption.text,
        start: caption.start - startSeconds,
        end: caption.end - startSeconds,
      }));
      return <Sequence key={scene.id} from={from} durationInFrames={durationInFrames} name={scene.id}>
        <Component duration={durationInFrames} captions={captions} scene={scene} />
      </Sequence>;
    })}

    <CaptionBar captions={allCaptions} />
  </AbsoluteFill>;
}

const COLORS_BG = '#070b14';
