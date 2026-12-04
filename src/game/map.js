// 地图生成与几何工具。
// 默认 maze：递归分割迷宫 + 角落出生点；open 为开阔混战（镜像短墙掩体 + 中心出生点）。
// 墙用中心线段 [x1,y1,x2,y2] 表示，碰撞时按半厚 4px 计算。
import {
  ARENA,
  MAP_STYLE,
  MAP_STYLES,
  MAZE_MAP,
  OPEN_MAP,
  SPAWN_CLEARANCE,
  SPAWNS,
  TANK,
  WALL_HALF,
} from './constants.js';

const { minSplitDim: MIN_SPLIT_DIM, splitMargin: SPLIT_MARGIN, minOtherDim: MIN_OTHER_DIM } =
  MAZE_MAP;
const { doorWidth: DOOR_WIDTH, maxDepth: MAX_DEPTH } = MAZE_MAP;
const MIN_WALL_PIECE = 30; // 修剪后短于此长度的墙段直接丢弃

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function borderWalls() {
  const { width: w, height: h } = ARENA;
  return [
    [0, 0, w, 0],
    [w, 0, w, h],
    [w, h, 0, h],
    [0, h, 0, 0],
  ];
}

/**
 * 生成地图墙体。相同 seed 生成相同地图。
 * 递归分割偶尔会把某个出生点封进封闭房间（出生点的禁墙椭圆把门洞吃掉），
 * 此时用同一 rng 续跑下一张图，直到所有出生点互相可达；仍由 seed 唯一决定。
 * @param {{seed?: string, clearance?: number, spawns?: {x: number, y: number}[]}} [options]
 * @returns {number[][]} 墙线段数组
 */
export function generateWalls(options = {}) {
  const seed = options.seed ?? 'tank-trouble';
  const clearance = options.clearance ?? SPAWN_CLEARANCE;
  const rng = mulberry32(hashSeed(String(seed)));
  const spawns = Array.isArray(options.spawns) && options.spawns.length > 0 ? options.spawns : SPAWNS;
  const keepouts = spawns.map((s) => ({ x: s.x, y: s.y, r: clearance }));

  let best = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const walls = borderWalls();

    function addWall(x1, y1, x2, y2) {
      // 统一方向，便于修剪
      if (x1 > x2) [x1, x2] = [x2, x1];
      if (y1 > y2) [y1, y2] = [y2, y1];
      for (const piece of subtractKeepouts([x1, y1, x2, y2], keepouts)) {
        walls.push(piece);
      }
    }

    function divide(x, y, w, h, depth) {
      if (depth >= MAX_DEPTH) return;
      const vertical = w >= h;
      const splitDim = vertical ? w : h;
      const otherDim = vertical ? h : w;
      if (splitDim < MIN_SPLIT_DIM || otherDim < MIN_OTHER_DIM) return;

      const gap = Math.min(DOOR_WIDTH, otherDim - 90);
      const gapMargin = gap / 2 + 45;

      if (vertical) {
        const xSplit = Math.round(x + SPLIT_MARGIN + rng() * (w - 2 * SPLIT_MARGIN));
        const gapCenter = y + gapMargin + rng() * (h - 2 * gapMargin);
        const gapStart = gapCenter - gap / 2;
        const gapEnd = gapCenter + gap / 2;
        addWall(xSplit, y, xSplit, gapStart);
        addWall(xSplit, gapEnd, xSplit, y + h);
        divide(x, y, xSplit - x, h, depth + 1);
        divide(xSplit, y, x + w - xSplit, h, depth + 1);
      } else {
        const ySplit = Math.round(y + SPLIT_MARGIN + rng() * (h - 2 * SPLIT_MARGIN));
        const gapCenter = x + gapMargin + rng() * (w - 2 * gapMargin);
        const gapStart = gapCenter - gap / 2;
        const gapEnd = gapCenter + gap / 2;
        addWall(x, ySplit, gapStart, ySplit);
        addWall(gapEnd, ySplit, x + w, ySplit);
        divide(x, y, w, ySplit - y, depth + 1);
        divide(x, ySplit, w, y + h - ySplit, depth + 1);
      }
    }

    divide(0, 0, ARENA.width, ARENA.height, 0);
    if (!best) best = walls;
    const nav = buildNavGrid(walls);
    if (allSpawnsReachable(nav, spawns)) return walls;
  }
  // 极端情况下退回第一张（保证确定性，不无限循环）
  return best;
}

/** 所有出生点是否落在同一连通区域内。 */
function allSpawnsReachable(nav, spawns) {
  const first = spawns[0];
  for (let i = 1; i < spawns.length; i++) {
    if (!findNavPath(nav, first.x, first.y, spawns[i].x, spawns[i].y)) return false;
  }
  return true;
}

/** 轴对齐线段间最短距离（相交为 0）。 */
export function segmentDistance(a, b) {
  const aH = a[1] === a[3];
  const bH = b[1] === b[3];
  if (aH !== bH) {
    const [h, v] = aH ? [a, b] : [b, a];
    if (v[0] >= h[0] && v[0] <= h[2] && h[1] >= v[1] && h[1] <= v[3]) return 0;
  }
  return Math.min(
    pointSegmentDistance(a[0], a[1], ...b),
    pointSegmentDistance(a[2], a[3], ...b),
    pointSegmentDistance(b[0], b[1], ...a),
    pointSegmentDistance(b[2], b[3], ...a),
  );
}

function mirrorGroup([x1, y1, x2, y2]) {
  const { width: W, height: H } = ARENA;
  const norm = ([a, b, c, d]) => [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
  return [
    [x1, y1, x2, y2],
    norm([W - x1, y1, W - x2, y2]),
    norm([x1, H - y1, x2, H - y2]),
    norm([W - x1, H - y1, W - x2, H - y2]),
  ];
}

/**
 * 开阔混战地图：边界墙 + 稀疏短墙掩体。
 * 掩体在左上象限生成后按两条中线镜像；彼此、与边界都保持通道，不会隔开玩家。
 * 相同 seed + 出生点生成相同地图。
 * @param {{seed?: string, clearance?: number, spawns?: {x: number, y: number}[]}} [options]
 */
export function generateOpenWalls(options = {}) {
  const seed = options.seed ?? 'tank-trouble';
  const clearance = options.clearance ?? SPAWN_CLEARANCE;
  const spawns = Array.isArray(options.spawns) && options.spawns.length > 0 ? options.spawns : SPAWNS;
  const rng = mulberry32(hashSeed(`open:${seed}`));
  const { minLength, maxLength, borderLane, centerLane, minSpacing, coverGroups } = OPEN_MAP;
  const cx = ARENA.width / 2;
  const cy = ARENA.height / 2;

  // 单次放置常常凑不满组数：放不满就整图重来（rng 连续推进，结果仍由 seed 唯一决定）。
  let cover = [];
  for (let round = 0; round < 40; round++) {
    const attempt = [];
    for (let propose = 0, groups = 0; groups < coverGroups && propose < 600; propose++) {
      const len = Math.round(minLength + rng() * (maxLength - minLength));
      const horizontal = rng() < 0.5;
      const w = horizontal ? len : 0;
      const h = horizontal ? 0 : len;
      const maxX = cx - centerLane - w;
      const maxY = cy - centerLane - h;
      const x = Math.round(borderLane + rng() * Math.max(0, maxX - borderLane));
      const y = Math.round(borderLane + rng() * Math.max(0, maxY - borderLane));
      if (x > maxX || y > maxY) continue;

      const group = mirrorGroup([x, y, x + w, y + h]);
      const nearSpawn = group.some((s) =>
        spawns.some((sp) => pointSegmentDistance(sp.x, sp.y, ...s) < clearance),
      );
      if (nearSpawn) continue;
      if (group.some((s) => attempt.some((c) => segmentDistance(s, c) < minSpacing))) continue;
      attempt.push(...group);
      groups += 1;
    }
    if (attempt.length > cover.length) cover = attempt;
    if (cover.length / 4 >= coverGroups) break;
  }
  return [...borderWalls(), ...cover];
}

/**
 * 按风格生成地图；未知风格回退到默认。
 * maze 用递归分割迷宫，open 用镜像短墙掩体。
 */
export function generateMap(options = {}) {
  const style = MAP_STYLES.includes(options.style) ? options.style : MAP_STYLE;
  return style === 'maze' ? generateWalls(options) : generateOpenWalls(options);
}

/** 从线段中扣除与出生点禁墙圆相交的部分。 */
function subtractKeepouts(seg, keepouts) {
  const [x1, y1, x2, y2] = seg;
  const horizontal = y1 === y2;
  const base = horizontal ? x1 : y1;
  const length = horizontal ? x2 - x1 : y2 - y1;
  if (length <= 0) return [];

  let intervals = [[0, length]];
  for (const c of keepouts) {
    const perp = horizontal ? Math.abs(y1 - c.y) : Math.abs(x1 - c.x);
    if (perp >= c.r) continue;
    const half = Math.sqrt(c.r * c.r - perp * perp);
    const along = horizontal ? c.x : c.y;
    intervals = subtractInterval(intervals, along - half - base, along + half - base);
    if (intervals.length === 0) break;
  }

  const pieces = [];
  for (const [s, e] of intervals) {
    if (e - s < MIN_WALL_PIECE) continue;
    if (horizontal) {
      pieces.push([x1 + s, y1, x1 + e, y1]);
    } else {
      pieces.push([x1, y1 + s, x1, y1 + e]);
    }
  }
  return pieces;
}

function subtractInterval(intervals, a, b) {
  if (b <= a) return intervals;
  const out = [];
  for (const [s, e] of intervals) {
    if (b <= s || a >= e) {
      out.push([s, e]);
      continue;
    }
    if (a > s) out.push([s, a]);
    if (b < e) out.push([b, e]);
  }
  return out;
}

/** 点到线段的最短距离。 */
export function pointSegmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** 圆心到墙体表面的距离（负数表示已重叠）。 */
export function circleWallDistance(cx, cy, wall) {
  return pointSegmentDistance(cx, cy, wall[0], wall[1], wall[2], wall[3]) - WALL_HALF;
}

/** 圆是否与任意墙相交。 */
export function circleHitsWalls(cx, cy, radius, walls) {
  for (const wall of walls) {
    if (pointSegmentDistance(cx, cy, wall[0], wall[1], wall[2], wall[3]) < radius + WALL_HALF) {
      return wall;
    }
  }
  return null;
}

/** 两点之间是否被墙挡住（采样检测，供机器人使用）。 */
export function lineBlocked(x1, y1, x2, y2, walls, margin = 6) {
  const dist = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(dist / 12));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;
    if (circleHitsWalls(x, y, margin, walls)) return true;
  }
  return false;
}

// ---------- 机器人寻路网格 ----------

/**
 * 预计算可通行网格：单元格中心到墙的距离足够放下坦克即视为可走。
 * @param {number[][]} walls
 * @param {{cell?: number, radius?: number}} [options]
 */
export function buildNavGrid(walls, options = {}) {
  const cell = options.cell ?? 24;
  const radius = options.radius ?? TANK.radius + 3;
  const cols = Math.ceil(ARENA.width / cell);
  const rows = Math.ceil(ARENA.height / cell);
  const walkable = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = col * cell + cell / 2;
      const cy = row * cell + cell / 2;
      walkable[row * cols + col] = circleHitsWalls(cx, cy, radius, walls) ? 0 : 1;
    }
  }
  return { cell, cols, rows, walkable };
}

function nearestWalkableCell(nav, x, y) {
  const col0 = Math.max(0, Math.min(nav.cols - 1, Math.floor(x / nav.cell)));
  const row0 = Math.max(0, Math.min(nav.rows - 1, Math.floor(y / nav.cell)));
  if (nav.walkable[row0 * nav.cols + col0]) return [col0, row0];

  for (let r = 1; r <= 6; r++) {
    for (let dc = -r; dc <= r; dc++) {
      for (let dr = -r; dr <= r; dr++) {
        if (Math.max(Math.abs(dc), Math.abs(dr)) !== r) continue;
        const col = col0 + dc;
        const row = row0 + dr;
        if (col < 0 || row < 0 || col >= nav.cols || row >= nav.rows) continue;
        if (nav.walkable[row * nav.cols + col]) return [col, row];
      }
    }
  }
  return null;
}

/**
 * BFS 寻路，返回从起点到终点的单元格中心序列（末尾附精确目标点）。
 * @returns {{x:number,y:number}[] | null}
 */
export function findNavPath(nav, startX, startY, targetX, targetY) {
  const start = nearestWalkableCell(nav, startX, startY);
  const goal = nearestWalkableCell(nav, targetX, targetY);
  if (!start || !goal) return null;

  const startIdx = start[1] * nav.cols + start[0];
  const goalIdx = goal[1] * nav.cols + goal[0];
  if (startIdx === goalIdx) return [{ x: targetX, y: targetY }];

  const size = nav.walkable.length;
  const visited = new Uint8Array(size);
  const prev = new Int32Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;
  visited[startIdx] = 1;

  let found = false;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goalIdx) {
      found = true;
      break;
    }
    const col = cur % nav.cols;
    const row = (cur - col) / nav.cols;
    const neighbours = [
      [col + 1, row],
      [col - 1, row],
      [col, row + 1],
      [col, row - 1],
    ];
    for (const [nc, nr] of neighbours) {
      if (nc < 0 || nr < 0 || nc >= nav.cols || nr >= nav.rows) continue;
      const ni = nr * nav.cols + nc;
      if (visited[ni] || !nav.walkable[ni]) continue;
      visited[ni] = 1;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (!found) return null;

  const cells = [];
  for (let cur = goalIdx; cur !== -1; cur = prev[cur]) cells.push(cur);
  cells.reverse();

  const points = cells.map((idx) => {
    const col = idx % nav.cols;
    const row = (idx - col) / nav.cols;
    return { x: col * nav.cell + nav.cell / 2, y: row * nav.cell + nav.cell / 2 };
  });
  points.push({ x: targetX, y: targetY });
  return points;
}

