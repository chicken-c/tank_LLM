// 全局常量：所有可调数值集中在此，方便与 spec.md 对照。
export const ARENA = { width: 1280, height: 800 };

export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

export const WALL_THICKNESS = 8;
export const WALL_HALF = WALL_THICKNESS / 2;

export const TANK = {
  radius: 14,
  speed: 110, // px/s
  turnSpeed: 150, // deg/s
  fireCooldown: 0.5, // s
  bodySize: 26,
  muzzleOffset: 20,
};

export const BULLET = {
  speed: 320, // px/s
  radius: 4,
  maxBounces: 5,
};

// 评测用「近距离对峙」统计阈值：射线通且距离 ≤ range 视为近距；
// 炮管误差 ≤ aimFrac × asin(命中半径/距离) 视为已对准。只用于报告，不影响模拟。
export const STANDOFF = { range: 200, aimFrac: 0.5 };

export const SPAWNS = [
  { x: 90, y: 90, angleDeg: 45 }, // P0 左上
  { x: 1190, y: 90, angleDeg: 135 }, // P1 右上
  { x: 90, y: 710, angleDeg: -45 }, // P2 左下
];

const SPAWN_MARGIN = 90;

/**
 * 前 3 席沿用固定出生点；第 4 席补右下角；更多席位沿场地四周等距分布并朝向中心。
 * 这样旧地图（≤3 席）的墙体与种子完全不变。
 */
export function buildSpawns(count) {
  const n = Math.max(2, Math.floor(Number(count) || 0));
  if (n <= SPAWNS.length) return SPAWNS.slice(0, n);
  if (n === 4) {
    return [
      ...SPAWNS,
      { x: ARENA.width - SPAWN_MARGIN, y: ARENA.height - SPAWN_MARGIN, angleDeg: 225 },
    ];
  }

  const w = ARENA.width - SPAWN_MARGIN * 2;
  const h = ARENA.height - SPAWN_MARGIN * 2;
  const perimeter = 2 * (w + h);
  return Array.from({ length: n }, (_, i) => {
    let d = (i * perimeter) / n;
    let x;
    let y;
    if (d < w) {
      x = SPAWN_MARGIN + d;
      y = SPAWN_MARGIN;
    } else if ((d -= w) < h) {
      x = ARENA.width - SPAWN_MARGIN;
      y = SPAWN_MARGIN + d;
    } else if ((d -= h) < w) {
      x = ARENA.width - SPAWN_MARGIN - d;
      y = ARENA.height - SPAWN_MARGIN;
    } else {
      d -= w;
      x = SPAWN_MARGIN;
      y = ARENA.height - SPAWN_MARGIN - d;
    }
    const angleDeg =
      Math.atan2(ARENA.height / 2 - y, ARENA.width / 2 - x) * (180 / Math.PI);
    return {
      x: Math.round(x),
      y: Math.round(y),
      angleDeg: Math.round(angleDeg * 10) / 10,
    };
  });
}

export const SEAT_COLORS = [
  '#e63946',
  '#2a9d5c',
  '#3b6fe0',
  '#c77dff',
  '#f4a261',
  '#00b4d8',
  '#e9c46a',
  '#8ac926',
];

function hslToHex(h, s, l) {
  const sat = s / 100;
  const light = l / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = light - c / 2;
  const rgb =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return `#${rgb
    .map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0'))
    .join('')}`;
}

// 开阔地图出生点：围绕场地中心的椭圆等距分布并朝向中心，开局即进入混战距离
export const OPEN_SPAWN = { rx: 360, ry: 230, startDeg: -135 };

export function buildOpenSpawns(count) {
  const n = Math.max(2, Math.floor(Number(count) || 0));
  const cx = ARENA.width / 2;
  const cy = ARENA.height / 2;
  return Array.from({ length: n }, (_, i) => {
    const t = ((OPEN_SPAWN.startDeg + (i * 360) / n) * Math.PI) / 180;
    const x = Math.round(cx + OPEN_SPAWN.rx * Math.cos(t));
    const y = Math.round(cy + OPEN_SPAWN.ry * Math.sin(t));
    const angleDeg = Math.atan2(cy - y, cx - x) * (180 / Math.PI);
    return { x, y, angleDeg: Math.round(angleDeg * 10) / 10 };
  });
}

/** 按地图风格取出生点：maze 用角落/四周；open 集中在中心椭圆上。 */
export function spawnsFor(style, count) {
  return style === 'maze'
    ? buildSpawns(Math.max(SPAWNS.length, count))
    : buildOpenSpawns(count);
}

/** 席位配色：前 8 席用固定调色板，更多席位按黄金角生成。 */
export function seatColor(seat) {
  if (seat < SEAT_COLORS.length) return SEAT_COLORS[seat];
  return hslToHex((seat * 137.508) % 360, 62, 52);
}

export const SPAWN_CLEARANCE = 100; // 出生点禁墙半径

// 地图风格：
//   maze  递归分割迷宫 + 角落出生点（默认）
//   open  开阔混战（镜像短墙掩体 + 中心出生点）
export const MAP_STYLES = ['maze', 'open'];
export const MAP_STYLE = 'maze';

/** 日志/CLI 用的地图风格中文名。 */
export const MAP_LABELS = {
  maze: '迷宫（默认）',
  open: '开阔混战',
};

// 迷宫风格墙体参数
export const MAZE_MAP = {
  minSplitDim: 300, // 区域在切分轴上至少这么长才继续分割
  splitMargin: 120, // 切分线距离区域两端的最小距离
  minOtherDim: 200, // 另一轴至少这么长，墙才有意义
  doorWidth: 110, // 门洞宽度
  maxDepth: 8,
};

// 开阔地图：短墙作掩体，按两条中线镜像，彼此不相连，不形成房间
export const OPEN_MAP = {
  coverGroups: 10, // 掩体组数，每组镜像成 4 段（最多 40 段）
  minLength: 50,
  maxLength: 160,
  borderLane: 70, // 掩体离边界的最小距离
  centerLane: 45, // 掩体离中线的最小距离（中央十字通道 ≥ 90px）
  minSpacing: 60, // 掩体之间最小间距，保证坦克可通过
};

export const PHASE = {
  WAITING: 'waiting',
  COUNTDOWN: 'countdown',
  PLAYING: 'playing',
  ROUND_OVER: 'round_over',
  MATCH_OVER: 'match_over',
};

export const COUNTDOWN_SECONDS = 3;
export const ROUND_OVER_SECONDS = 2;

export const EVENT_HISTORY = 40;

// 策略沙箱与观测。
export const STRATEGY = {
  timeoutMs: 10, // 单次 decide 的硬超时（推荐策略平均 <0.5ms）
  initTimeoutMs: 100, // 单次 init 的硬超时
  maxBytes: 64 * 1024, // 单个策略文件大小上限
  maxConsecutiveErrors: 30, // 连续错误达到此值，本回合停用
  eventCount: 12, // obs.events 的条数
  logEntries: 20, // 策略 log() 的保留条数
};

export const THROTTLES = ['forward', 'backward', 'stop'];
export const TURNS = ['left', 'right', 'none'];

// 人类席位：浏览器通过 /api/input 刷新按键状态；超过 inputStaleMs 没有刷新就停车（失联保护）。
export const HUMAN = {
  inputStaleMs: 1000,
  maxNameLength: 20,
};
