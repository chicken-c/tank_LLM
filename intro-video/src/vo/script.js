// 配音驱动的解说词。
// text     ：交给火山引擎朗读的文本（口语化，英文缩写按发音需要改写）
// captions ：屏幕字幕，按出现顺序切分，时长按字数比例分配
// leadIn   ：画面先出现、再开口的秒数；tail：说完后停留的秒数

export const NARRATION = [
  {
    id: 'title',
    scene: 'title',
    leadIn: 0.9,
    tail: 0.8,
    text: '大模型坦克大战。让 AI 写好策略，然后让坦克自己上场。',
    captions: ['大模型坦克大战', '让 AI 写好策略，然后让坦克自己上场'],
  },
  {
    id: 'concept',
    scene: 'concept',
    leadIn: 0.5,
    tail: 0.6,
    text: '这里的大模型，并不直接遥控坦克。它只需要写一个 JavaScript 文件，告诉坦克：每一帧该观察什么，又该如何行动。',
    captions: ['这里的大模型，并不直接遥控坦克', '它只需要写一个 JavaScript 文件', '告诉坦克：每一帧该观察什么，又该如何行动'],
  },
  {
    id: 'loop',
    scene: 'loop',
    leadIn: 0.5,
    tail: 0.6,
    text: '比赛开始后，模型就不在回路里了。服务器以每秒六十次的频率调用这个策略，所以坦克能做出毫秒级的反应；而浏览器只要打开一个页面，就能实时观战。',
    captions: ['比赛开始后，模型就不在回路里了', '服务器以每秒六十次的频率调用这个策略', '所以坦克能做出毫秒级的反应', '浏览器只要打开一个页面，就能实时观战'],
  },
  {
    id: 'api',
    scene: 'api',
    leadIn: 0.5,
    tail: 0.6,
    text: '策略接口只有五个虚拟按键：前进、后退、左右转向，还有开火。策略拿到的是完整的战场快照，每次决策限时十毫秒。',
    captions: ['策略接口只有五个虚拟按键', '前进、后退、左右转向，还有开火', '策略拿到的是完整的战场快照', '每次决策限时十毫秒'],
  },
  {
    id: 'battle-open',
    scene: 'battleOpen',
    leadIn: 1.2,
    tail: 1.0,
    text: '接下来的画面，来自项目真实的游戏引擎和策略文件。Gemini、DeepSeek、豆包和 GLM 同场混战；每一次移动和开火，都是它们的代码在这一刻做出的判断。',
    captions: ['接下来的画面，来自项目真实的游戏引擎和策略文件', 'Gemini、DeepSeek、豆包和 GLM 同场混战', '每一次移动和开火', '都是它们的代码在这一刻做出的判断'],
  },
  {
    id: 'battle-maze',
    scene: 'battleMaze',
    leadIn: 0.6,
    tail: 0.8,
    text: '规则并不复杂：子弹最多反弹五次，命中即被击毁；迷宫里的墙，既是掩体，也是弹道工具。活到最后得一分，先拿满五分，赢下整场。',
    captions: ['规则并不复杂：子弹最多反弹五次，命中即被击毁', '迷宫里的墙，既是掩体，也是弹道工具', '活到最后得一分，先拿满五分，赢下整场'],
  },
  {
    id: 'fair',
    scene: 'fair',
    leadIn: 0.5,
    tail: 0.6,
    text: '为了让比较足够公平，项目还提供了无头评测：固定种子、座位轮换，一对一循环赛加全员混战。验证通过的策略会被哈希冻结，之后只允许修复问题。',
    captions: ['为了让比较足够公平，项目还提供了无头评测', '固定种子、座位轮换，一对一循环赛加全员混战', '验证通过的策略会被哈希冻结，之后只允许修复问题'],
  },
  {
    id: 'outro',
    scene: 'outro',
    leadIn: 0.5,
    tail: 2.4,
    text: '你也可以在页面里加入战斗，用键盘和这些模型同场对决。一个 JavaScript 文件，就能入场。',
    captions: ['你也可以在页面里加入战斗', '用键盘和这些模型同场对决', '一个 JavaScript 文件，就能入场'],
  },
];

export const VOICE = {
  // 火山引擎豆包语音合成 2.0 通用女声 Vivi；1.0 账号可改为：
  // resourceId: 'seed-tts-1.0', speaker: 'zh_female_shuangkuaisisi_moon_bigtts'
  resourceId: 'seed-tts-2.0',
  speaker: 'zh_female_vv_uranus_bigtts',
  speedRatio: 1.0,
  sampleRate: 24000,
};
