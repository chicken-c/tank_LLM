// 回放片段的时间对齐（Remotion 场景与配乐脚本共用，保证音效与画面对齐）。
// 目标：回放结尾（击毁 / 回合终结）出现在场景结束前约 1.2 秒；若回放没有胜者（未打完），
// 则让回放恰好在场景结束时播完，避免最后一帧定格。若第一次击毁发生在开口之后，则不去掉它。
export function replayOffset(replay, sceneSeconds) {
  const firstKill = replay.events.find((event) => event.type === 'kill')?.time ?? 0;
  const hold = replay.winner ? 1.2 : 0;
  const desired = replay.duration - (sceneSeconds - hold);
  const keepFirst = firstKill >= 3 ? Math.max(0, firstKill - 0.8) : Infinity;
  return Math.min(Math.max(0, desired), keepFirst);
}

export function replayIndexAt(replay, sceneSeconds, sceneFrame, fps) {
  const offset = replayOffset(replay, sceneSeconds);
  return Math.min(replay.frames.length - 1, Math.max(0, Math.floor(sceneFrame + offset * fps)));
}
