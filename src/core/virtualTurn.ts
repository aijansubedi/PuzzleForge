import { add, cross, dot, norm, rotAxis, type Vec3 } from './geom';
import type { MoveDef, PuzzleDef } from './puzzles/types';

/**
 * Direct-manipulation gesture model for the virtual cube.
 *
 * A drag starts on a sticker and should move the layer under the finger just
 * like a real twisty puzzle:
 *
 * - Every non-wide layer family carrying the sticker is a candidate (outer
 *   faces, inner slices, corner/edge layers...). For each candidate we measure
 *   the on-screen direction the grabbed sticker would initially travel if that
 *   layer rotated in its positive direction. The candidate whose tangent line
 *   lines up best with the drag wins; the sign of the drag then picks direction.
 * - A sticker on a face centre sits on the rotation axis and cannot give a
 *   tangent, so face turns use the face plane itself as a dial.
 * - When several layers move the sticker along the same line (e.g. a front
 *   face top-row sticker can move sideways with either the front face or the
 *   top layer), side/row/column layers are preferred over spinning the face in
 *   its own plane. That is what makes "swipe the top row right" turn U rather
 *   than F, matching how people push layers on a physical cube.
 *
 * Progress is reported in "moves": 1 is one full positive quarter/third/...
 * turn (or one half turn on order-2 families), negative values mean the
 * opposite direction, and magnitude is clamped to half the move order so the
 * layer can be dragged up to a half turn either way. The viewer rotates the
 * layer live by `progress * layer.angle` and commits the nearest legal move on
 * release when `progressToTurn` returns one.
 */

export type ScreenPoint = [number, number];
export type ProjectFn = (point: Vec3) => ScreenPoint;

export type DragVector = { dx: number; dy: number };

/** Face-local screen basis used to map centre-cap drags onto face rotations. */
export type DialBasis = {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  det: number;
};

/** A single physical layer family that can follow the finger. */
export type DragLayer = {
  family: string;
  /** Amount-1 (or only half-turn) move defining the layer and positive progress. */
  positiveMove: MoveDef;
  /** Normalized rotation axis. */
  axis: Vec3;
  /** Shortest signed rotation angle for one positive move (radians). */
  angle: number;
  order: number;
  /** Sticker indices carried by this layer. */
  stickers: number[];
  /** How the grabbed sticker's screen motion is evaluated. */
  kind: 'move' | 'dial';
  /** Unit screen direction of positive progress at the grabbed sticker. */
  ux: number;
  uy: number;
  /**
   * Initial on-screen travel of the grabbed sticker for one full positive move
   * (arc length at the start, only for kind === 'move'). Using the local
   * tangent speed keeps the sticker tracking the finger 1:1 when the drag begins.
   */
  fullLength: number;
  /** Face-plane basis for centre-cap dials (only for kind === 'dial'). */
  dial?: DialBasis;
};

export type TurnCommit = {
  move: string;
  /** Fraction of the move already completed by the drag (usually 0.5..1.5). */
  from: number;
  /** Signed rotation angle of the commit move about `layer.axis`. */
  angle: number;
};

const FACE_PARALLEL = 0.995;
const MIN_ALIGNMENT = 0.5;
const FACE_PENALTY = 0.26;
const AXIS_EPS = 1e-6;
const TANGENT_EPS = 1e-7;
const DIFF_STEP = 0.01;

/** Wrap an angle into (-π, π]; half turns normalize to +π. */
export function shortestAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

function isOnAxis(axis: Vec3, pos: Vec3): boolean {
  const c = cross(axis, pos);
  return Math.hypot(c[0], c[1], c[2]) < AXIS_EPS * Math.max(1, Math.hypot(pos[0], pos[1], pos[2]));
}

function buildDragLayer(
  puzzle: PuzzleDef,
  stickerIndex: number,
  positiveMove: MoveDef,
  project: ProjectFn,
): DragLayer | null {
  const sticker = puzzle.stickers[stickerIndex];
  if (!sticker) return null;
  const axis = norm(positiveMove.axis);
  const angle = shortestAngle(positiveMove.angle);
  if (!Number.isFinite(angle) || Math.abs(angle) < 1e-9 || !Number.isFinite(axis[0])) return null;
  const sign = angle < 0 ? -1 : 1;
  const pos = sticker.pos;
  const base: Omit<DragLayer, 'kind' | 'ux' | 'uy' | 'fullLength' | 'dial'> = {
    family: positiveMove.family,
    positiveMove,
    axis,
    angle,
    order: positiveMove.order,
    stickers: positiveMove.stickers.slice(),
  };

  // Moving stickers: screen-space tangent at the grabbed sticker. The screen
  // speed (px per radian) times the move angle gives the arc length the sticker
  // covers at the start of one full positive move, so the layer tracks the
  // finger 1:1 right where it was grabbed.
  if (!isOnAxis(axis, pos)) {
    const [x0, y0] = project(pos);
    const [x1, y1] = project(rotAxis(pos, axis, sign * DIFF_STEP));
    const tx = x1 - x0;
    const ty = y1 - y0;
    const stepLen = Math.hypot(tx, ty);
    if (stepLen > TANGENT_EPS) {
      const hasAngle = Math.abs(angle) > 1e-9;
      const fullLength = (stepLen / DIFF_STEP) * Math.abs(angle);
      if (hasAngle && Number.isFinite(fullLength) && fullLength > TANGENT_EPS) {
        return {
          ...base,
          kind: 'move',
          ux: tx / stepLen,
          uy: ty / stepLen,
          fullLength,
        };
      }
    }
  }

  // Centre caps / stickers on the rotation axis: only face-plane dials make sense.
  const face = puzzle.faces.find((f) => f.name === sticker.face);
  if (!face || Math.abs(dot(axis, norm(sticker.normal))) <= FACE_PARALLEL) return null;
  const [ox, oy] = project(face.origin);
  const [ux, uy] = project(add(face.origin, face.u));
  const [vx, vy] = project(add(face.origin, face.v));
  const ax = ux - ox;
  const ay = uy - oy;
  const bx = vx - ox;
  const by = vy - oy;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-9) return null;
  // The dial reference point sits at face-local +u; a positive face rotation
  // moves it along +v when angle > 0 and along -v when angle < 0.
  const tx = bx * sign;
  const ty = by * sign;
  const tlen = Math.hypot(tx, ty);
  if (tlen < TANGENT_EPS) return null;
  return {
    ...base,
    kind: 'dial',
    ux: tx / tlen,
    uy: ty / tlen,
    fullLength: 0,
    dial: { ax, ay, bx, by, det },
  };
}

/** All non-wide layer families carrying `stickerIndex`, with screen tangents. */
export function getDragLayers(puzzle: PuzzleDef, stickerIndex: number, project: ProjectFn): DragLayer[] {
  if (!Number.isInteger(stickerIndex) || stickerIndex < 0 || stickerIndex >= puzzle.stickers.length) return [];
  const families = new Map<string, MoveDef[]>();
  for (const m of puzzle.moves) {
    if (m.wide) continue;
    const list = families.get(m.family);
    if (list) list.push(m);
    else families.set(m.family, [m]);
  }
  const out: DragLayer[] = [];
  for (const moves of families.values()) {
    const positive = moves.find((m) => m.amount === 1) ?? moves[0];
    if (!positive || !positive.stickers.includes(stickerIndex)) continue;
    const layer = buildDragLayer(puzzle, stickerIndex, positive, project);
    if (layer) out.push(layer);
  }
  return out;
}

/**
 * Pick the layer that best follows the drag from `stickerIndex`, or `null` when
 * the drag is too small/ambiguous or the sticker has no turnable layer.
 */
export function pickDragLayer(
  puzzle: PuzzleDef,
  stickerIndex: number,
  drag: DragVector,
  project: ProjectFn,
): DragLayer | null {
  const dragLen = Math.hypot(drag.dx, drag.dy);
  if (!Number.isFinite(dragLen) || dragLen < 1e-6) return null;
  const layers = getDragLayers(puzzle, stickerIndex, project);
  if (layers.length === 0) return null;
  const sticker = puzzle.stickers[stickerIndex];
  const dn = norm(sticker.normal);
  const scored = layers.map((layer) => {
    const align = Math.abs((layer.ux * drag.dx + layer.uy * drag.dy) / dragLen);
    const faceLayer = Math.abs(dot(layer.axis, dn)) > FACE_PARALLEL;
    return { layer, align, score: align - (faceLayer ? FACE_PENALTY : 0) };
  });
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  return best && best.align >= MIN_ALIGNMENT ? best.layer : null;
}

/** Signed drag progress in moves (1 = one positive move of the chosen layer). */
export function dragProgress(layer: DragLayer, drag: DragVector): number {
  if (layer.kind === 'dial' && layer.dial) {
    const { ax, ay, bx, by, det } = layer.dial;
    const dv = (ax * drag.dy - ay * drag.dx) / det;
    return dv / layer.angle;
  }
  return (drag.dx * layer.ux + drag.dy * layer.uy) / layer.fullLength;
}

/** Maximum progress magnitude: half the move order (up to a half turn). */
export function maxProgress(layer: DragLayer): number {
  return Math.max(1, Math.floor(layer.order / 2));
}

export function clampProgress(layer: DragLayer, progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  const max = maxProgress(layer);
  return Math.max(-max, Math.min(max, progress));
}

/** Live rotation angle for the grabbed layer. */
export function liveDragAngle(layer: DragLayer, progress: number): number {
  const angle = clampProgress(layer, progress) * layer.angle;
  return angle === 0 ? 0 : angle;
}

/** Commit threshold in moves (half of one positive move). */
export const COMMIT_THRESHOLD = 0.5;

/**
 * Nearest legal move for the current drag progress, or null when releasing
 * should snap the layer back without changing the puzzle state.
 */
export function progressToTurn(puzzle: PuzzleDef, layer: DragLayer, progress: number): TurnCommit | null {
  const p = clampProgress(layer, progress);
  const k = Math.sign(p) * Math.round(Math.abs(p));
  if (k === 0) return null;
  const amount = ((k % layer.order) + layer.order) % layer.order;
  const move = puzzle.moves.find((m) => m.family === layer.family && m.amount === amount);
  if (!move) return null;
  return {
    move: move.name,
    from: p / k,
    angle: k * layer.angle,
  };
}
