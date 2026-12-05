// 人类席位管理：token ↔ 玩家映射，供 HTTP 路由调用；不依赖 IO，便于测试。
import { randomBytes } from 'node:crypto';

/**
 * @param {import('./game/engine.js').GameEngine} engine
 */
export function createHumanSeats(engine) {
  // token -> playerId；只有持 token 的页面可以刷新按键 / 退出
  const tokens = new Map();

  function playerOf(token) {
    if (typeof token !== 'string' || !token) return null;
    const id = tokens.get(token);
    if (id === undefined) return null;
    const player = engine.playerById(id);
    if (!player) {
      tokens.delete(token);
      return null;
    }
    return player;
  }

  function seatInfo(player, token) {
    return { ok: true, token, seat: player.seat, name: player.name, color: player.color };
  }

  return {
    /** 加入并（可选）重置对局；名称非法 / 重名 / 席位满时返回 409，不改对局。 */
    join(name, { reset = false } = {}) {
      const joined = engine.join({ name, human: true });
      if (!joined.ok) return { ok: false, status: 409, error: joined.error };
      const token = randomBytes(16).toString('hex');
      tokens.set(token, joined.player.id);
      if (reset) engine.reset();
      return seatInfo(joined.player, token);
    },

    /** 页面刷新后凭 token 重新附着。 */
    attach(token) {
      const player = playerOf(token);
      return player
        ? seatInfo(player, token)
        : { ok: false, status: 401, error: '加入状态已失效，请重新加入' };
    },

    input(token, keys, now = Date.now()) {
      const player = playerOf(token);
      if (!player) return { ok: false, status: 401, error: '未加入对战' };
      return engine.setInput(player, keys, now);
    },

    leave(token) {
      const player = playerOf(token);
      if (!player) return { ok: false, status: 401, error: '未加入对战' };
      tokens.delete(token);
      engine.leave(player);
      return { ok: true };
    },

    size() {
      return tokens.size;
    },
  };
}
