# 大模型坦克大战 · 代码介绍视频

两套合成共用同一个 Remotion 工程、同一批真实引擎回放：

- **配音版 `TankIntroVO`**（推荐）：解说词驱动，火山引擎逐句合成配音，画面元素随字幕出现，配乐在人声处自动闪避。成片约 1 分 40 秒。
- **纯代码版 `TankIntro`**：60 秒、无配音、代码合成背景乐。

## 配音版：一键生成

```bash
cd intro-video
cp .env.example .env        # 填入 VOLC_TTS_API_KEY（或旧版的 APP_ID + ACCESS_KEY）
npm install
npm run build:vo            # replay → tts → audio:vo → render:vo
```

成品输出到 `out/tank-intro-vo.mp4`。分步执行：

```bash
npm run replay              # 用真实引擎 + strategies/*.js 录制对战回放（gemini/deepseek/doubao/glm）
npm run tts                 # 逐句合成配音 → public/vo/*.wav + src/data/timeline.json（已合成的句子会缓存）
npm run audio:vo            # 按 timeline 长度合成配乐，人声处闪避；对战音效对齐回放
npm run render:vo           # 渲染 H.264 MP4
npm run studio:vo           # Remotion Studio 预览
```

没有 API Key 时可以先 `npm run tts:dry && npm run audio:vo`，用估算时长预览画面。

### 改解说词 / 换音色

- `src/vo/script.js`：每句 `text`（朗读）、`captions`（字幕）、`leadIn` / `tail`（开口前、说完后的停留秒数）。改完后重跑 `npm run tts`，时间线会按新音频长度自动重排。
- 音色与资源在 `.env` 里改 `VOLC_TTS_SPEAKER` / `VOLC_TTS_RESOURCE_ID`（2.0 音色配 `seed-tts-2.0`，1.0 音色配 `seed-tts-1.0`），改完用 `npm run tts -- --test "测试一句话"` 验证。
- `src/vo/scenes/`：各场景排版；入场动画都以对应字幕的开始时间为锚点（`useReveal(captions[n].start)`）。

## 纯代码版

60 秒、1080p、30fps 的项目介绍片。所有视觉元素由 React / SVG 代码绘制；对战片段来自项目真实 `GameEngine` 与 `strategies/*.js`，背景乐和对战音效由 Node.js 直接合成为 WAV。

## 环境

- Node.js 20+（推荐 22）
- macOS / Linux / Windows
- Remotion 渲染所需浏览器；`scripts/render-vo.mjs` 会自动寻找本机 Chrome / Chromium / Edge，也可用 `REMOTION_BROWSER` 指定：

```bash
npx remotion render src/index.jsx TankIntro out/tank-intro.mp4 \
  --browser-executable="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

## 纯代码版：一键重新生成

```bash
cd intro-video
npm install
npm run build
```

成品输出到 `out/tank-intro.mp4`。

## 分步运行（纯代码版）

```bash
npm run replay   # 用真实引擎与策略重新生成对战回放 JSON
npm run audio    # 根据回放中的开火与击毁事件合成音轨
npm run studio   # 打开 Remotion Studio 预览和修改
npm run render   # 渲染 H.264 MP4
```

## 修改入口

- `STORYBOARD.md`：完整分镜与时间线（含配音版解说词）。
- `src/vo/script.js`：配音版解说词与音色默认值。
- `src/vo/`：配音版场景、字幕、时间线驱动的合成入口（`src/index-vo.jsx`）。
- `public/live/arena-live.png`：开场浏览器窗口里的真实对局截图（1920×1080）。换图方法：在项目根目录 `STRATEGY_ROSTER=gemini,deepseek,doubao,glm HUMAN_SEATS=0 MAP_STYLE=open npm start`，浏览器打开 http://127.0.0.1:3000 等对局进行中截 1920×1080 全页图，覆盖该文件后 `npm run render:vo`。
- `src/config.js` / `src/scenes/`：纯代码版的时长、文案与场景。
- `src/cover/Cover.jsx`：视频封面（横版 `TankCover169` 1920×1080、竖版 `TankCover916` 1080×1920），与开场同一套视觉。重新导出：`npx remotion still src/index-cover.jsx TankCover169 out/cover-1920x1080.png`（需带 `--browser-executable` 指向本机 Chrome）。
- `scripts/generate-replay.mjs`：地图、种子、参赛策略、回放时长。
- `scripts/tts.mjs`：火山引擎 TTS（v3 API Key / v1 AppID+Token），输出配音与 `timeline.json`。
- `scripts/generate-audio.mjs` / `generate-audio-vo.mjs`：背景乐与对战音效合成参数。

修改配音版解说词后不需要手动调时长：`timeline.json` 由音频长度生成，Remotion 合成的总帧数也随之变化。
