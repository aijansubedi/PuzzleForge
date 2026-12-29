import { describe, expect, it } from 'vitest';
import { PUZZLE_CATALOG, getPuzzle } from '../src/core/puzzles/index';
import { cross, dot, norm, rotAxis, type Vec3 } from '../src/core/geom';
import {
  COMMIT_THRESHOLD,
  clampProgress,
  dragProgress,
  getDragLayers,
  liveDragAngle,
  pickDragLayer,
  progressToTurn,
  shortestAngle,
  type DragLayer,
  type DragVector,
  type ProjectFn,
} from '../src/core/virtualTurn';
import type { PuzzleDef } from '../src/core/puzzles/types';

/**
 * Orthographic-style projection looking down the puzzle's default camera
 * direction. Mirrors the screen orientation used by the real viewer (y down).
 */
function makeProject(puzzle: PuzzleDef, focal = 600): ProjectFn {
  const f = norm(puzzle.cameraDir as Vec3);
  const right = norm(cross([0, 1, 0], f));
  const up = norm(cross(f, right));
  return (p) => [dot(p, right) * focal, -dot(p, up) * focal];
}

function unitDrag(dx: number, dy: number): DragVector {
  const len = Math.hypot(dx, dy) || 1;
  return { dx: dx / len, dy: dy / len };
}

/** Drag vector that yields `progress` moves of a known layer along its tangent. */
function dragAlong(layer: DragLayer, progress: number): DragVector {
  const len = Math.abs(progress) * layer.fullLength;
  const sign = progress < 0 ? -1 : 1;
  return { dx: layer.ux * len * sign, dy: layer.uy * len * sign };
}

/**
 * Pick the layer for a screen direction and stretch the drag so the chosen
 * layer reaches 0.7 moves (past the commit threshold, well before a half turn).
 */
function pickFor(puzzle: PuzzleDef, sticker: number, dx: number, dy: number, project: ProjectFn) {
  const dir = unitDrag(dx, dy);
  const layer = pickDragLayer(puzzle, sticker, dir, project);
  if (!layer) return null;
  const perUnit = dragProgress(layer, dir);
  if (!Number.isFinite(perUnit) || Math.abs(perUnit) < 1e-9) return null;
  const drag = { dx: dir.dx * (0.7 / Math.abs(perUnit)), dy: dir.dy * (0.7 / Math.abs(perUnit)) };
  const progress = clampProgress(layer, dragProgress(layer, drag));
  return { layer, drag, progress, commit: progressToTurn(puzzle, layer, progress) };
}

/** True when rotating the grabbed sticker by its live angle initially follows the drag. */
function screenTracksDrag(
  puzzle: PuzzleDef,
  sticker: number,
  layer: DragLayer,
  drag: DragVector,
  angle: number,
  project: ProjectFn,
): boolean {
  const pos = puzzle.stickers[sticker].pos;
  const [x0, y0] = project(pos);
  const [x1, y1] = project(rotAxis(pos, layer.axis, angle * 0.05));
  const movedX = x1 - x0;
  const movedY = y1 - y0;
  const dragLen = Math.hypot(drag.dx, drag.dy) || 1;
  return (movedX * drag.dx + movedY * drag.dy) / dragLen > 0;
}

function firstLayer(puzzle: PuzzleDef, project: ProjectFn, pred: (layer: DragLayer) => boolean): DragLayer {
  for (let i = 0; i < puzzle.stickers.length; i++) {
    for (const layer of getDragLayers(puzzle, i, project)) {
      if (pred(layer)) return layer;
    }
  }
  throw new Error(`No matching layer in ${puzzle.id}`);
}

describe('virtual turn: direct layer following', () => {
  const cube = getPuzzle('3x3');
  const project = makeProject(cube);
  const fTopRight = cube.stickers.findIndex((s) => s.face === 'F' && s.pos[0] > 0 && s.pos[1] > 0);
  const fTopMid = cube.stickers.findIndex((s) => s.face === 'F' && Math.abs(s.pos[0]) < 1e-6 && s.pos[1] > 0);
  const fBottomMid = cube.stickers.findIndex((s) => s.face === 'F' && Math.abs(s.pos[0]) < 1e-6 && s.pos[1] < 0);
  const fBottomRight = cube.stickers.findIndex((s) => s.face === 'F' && s.pos[0] > 0 && s.pos[1] < 0);
  const fCenter = cube.stickers.findIndex((s) => s.face === 'F' && Math.hypot(s.pos[0], s.pos[1]) < 1e-6);

  it('turns the row / column layer under the finger for the 3×3 examples', () => {
    // Top-right sticker pulled downward moves the right layer down = R'.
    const down = pickFor(cube, fTopRight, 0, 1, project)!;
    expect(down.layer.family).toBe('R');
    expect(down.progress).toBeCloseTo(-0.7, 6);
    expect(down.commit?.move).toBe("R'");
    expect(down.commit?.from).toBeCloseTo(0.7, 6);
    expect(down.commit?.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(liveDragAngle(down.layer, down.progress)).toBeCloseTo(0.35 * Math.PI, 6);
    expect(down.commit!.from * down.commit!.angle).toBeCloseTo(
      liveDragAngle(down.layer, down.progress),
      6,
    );
    expect(screenTracksDrag(cube, fTopRight, down.layer, down.drag, liveDragAngle(down.layer, down.progress), project)).toBe(true);

    const up = pickFor(cube, fTopRight, 0, -1, project)!;
    expect(up.layer.family).toBe('R');
    expect(up.commit?.move).toBe('R');
    expect(up.commit?.angle).toBeCloseTo(-Math.PI / 2, 6);
    expect(screenTracksDrag(cube, fTopRight, up.layer, up.drag, liveDragAngle(up.layer, up.progress), project)).toBe(true);

    // Front bottom row dragged left moves that same bottom layer left = D'.
    for (const sticker of [fBottomMid, fBottomRight]) {
      const left = pickFor(cube, sticker, -1, 0, project)!;
      expect(left.layer.family).toBe('D');
      expect(left.progress).toBeCloseTo(-0.7, 6);
      expect(left.commit?.move).toBe("D'");
      expect(screenTracksDrag(cube, sticker, left.layer, left.drag, liveDragAngle(left.layer, left.progress), project)).toBe(true);

      const right = pickFor(cube, sticker, 1, 0, project)!;
      expect(right.layer.family).toBe('D');
      expect(right.commit?.move).toBe('D');
      expect(screenTracksDrag(cube, sticker, right.layer, right.drag, liveDragAngle(right.layer, right.progress), project)).toBe(true);
    }

    // The top row follows horizontal swipes with the U layer, not a front-face spin.
    for (const sticker of [fTopMid, fTopRight]) {
      const left = pickFor(cube, sticker, -1, 0, project)!;
      expect(left.layer.family).toBe('U');
      expect(left.commit?.move).toBe('U');
      expect(screenTracksDrag(cube, sticker, left.layer, left.drag, liveDragAngle(left.layer, left.progress), project)).toBe(true);

      const right = pickFor(cube, sticker, 1, 0, project)!;
      expect(right.layer.family).toBe('U');
      expect(right.commit?.move).toBe("U'");
      expect(screenTracksDrag(cube, sticker, right.layer, right.drag, liveDragAngle(right.layer, right.progress), project)).toBe(true);
    }
  });

  it('prefers row / column layers over a face spin when both move the sticker along the same line', () => {
    const topRightLayers = getDragLayers(cube, fTopRight, project).map((l) => l.family);
    expect(topRightLayers).toEqual(expect.arrayContaining(['R', 'F']));
    expect(pickFor(cube, fTopRight, 0, 1, project)?.layer.family).toBe('R');

    const topMidLayers = getDragLayers(cube, fTopMid, project).map((l) => l.family);
    expect(topMidLayers).toEqual(expect.arrayContaining(['U', 'F']));
    expect(pickFor(cube, fTopMid, 1, 0, project)?.layer.family).toBe('U');

    const bottomMidLayers = getDragLayers(cube, fBottomMid, project).map((l) => l.family);
    expect(bottomMidLayers).toEqual(expect.arrayContaining(['D', 'F']));
    expect(pickFor(cube, fBottomMid, -1, 0, project)?.layer.family).toBe('D');
  });

  it('spins a face when the drag follows the face diagonal around its centre', () => {
    const cw = pickFor(cube, fTopRight, 0.56, 0.83, project)!;
    expect(cw.layer.family).toBe('F');
    expect(cw.commit?.move).toBe('F');
    expect(cw.commit?.angle).toBeCloseTo(-Math.PI / 2, 6);
    expect(screenTracksDrag(cube, fTopRight, cw.layer, cw.drag, liveDragAngle(cw.layer, cw.progress), project)).toBe(true);

    const ccw = pickFor(cube, fTopRight, -0.56, -0.83, project)!;
    expect(ccw.layer.family).toBe('F');
    expect(ccw.commit?.move).toBe("F'");
  });

  it('treats face centre caps as face-plane dials', () => {
    const layers = getDragLayers(cube, fCenter, project);
    expect(layers).toHaveLength(1);
    expect(layers[0].family).toBe('F');
    expect(layers[0].kind).toBe('dial');

    const down = pickFor(cube, fCenter, 0, 1, project)!;
    expect(down.layer.kind).toBe('dial');
    expect(down.commit?.move).toBe('F');
    expect(down.commit?.from).toBeCloseTo(0.7, 6);
    expect(down.commit!.from * down.commit!.angle).toBeCloseTo(liveDragAngle(down.layer, down.progress), 6);

    const up = pickFor(cube, fCenter, 0, -1, project)!;
    expect(up.commit?.move).toBe("F'");

    // A drag with no rotational component around the cap is rejected.
    expect(pickDragLayer(cube, fCenter, { dx: 100, dy: 0 }, project)).toBeNull();
  });

  it('reverses live rotation with the finger and clamps at a half turn', () => {
    const layer = pickDragLayer(cube, fTopRight, unitDrag(0, 1), project)!;
    const down = { dx: 0, dy: 50 };
    const up = { dx: 0, dy: -50 };
    const pDown = clampProgress(layer, dragProgress(layer, down));
    const pUp = clampProgress(layer, dragProgress(layer, up));
    expect(pDown).toBeLessThan(0);
    expect(pUp).toBeGreaterThan(0);
    expect(pUp).toBeCloseTo(-pDown, 6);
    expect(liveDragAngle(layer, pDown)).toBeCloseTo(-liveDragAngle(layer, pUp), 6);

    // Dragging past a half turn is clamped so the layer never wraps more than 180°.
    expect(liveDragAngle(layer, 99)).toBeCloseTo(2 * layer.angle, 6);
    expect(liveDragAngle(layer, -99)).toBeCloseTo(-2 * layer.angle, 6);
    expect(clampProgress(layer, Number.NaN)).toBe(0);
  });

  it('does not turn or commit without a real drag, and rejects invalid input', () => {
    expect(COMMIT_THRESHOLD).toBe(0.5);
    expect(pickDragLayer(cube, fTopRight, { dx: 0, dy: 0 }, project)).toBeNull();
    expect(pickDragLayer(cube, fTopRight, { dx: Number.NaN, dy: 20 }, project)).toBeNull();
    expect(pickDragLayer(cube, fTopRight, { dx: 1e-9, dy: -1e-9 }, project)).toBeNull();
    expect(pickDragLayer(cube, -1, { dx: 40, dy: 20 }, project)).toBeNull();
    expect(pickDragLayer(cube, 9999, { dx: 40, dy: 20 }, project)).toBeNull();
    expect(pickDragLayer(cube, 1.5, { dx: 40, dy: 20 }, project)).toBeNull();

    const layer = pickDragLayer(cube, fTopRight, unitDrag(0, 1), project)!;
    for (const p of [0, 0.2, -0.2, 0.49, -0.49]) {
      expect(progressToTurn(cube, layer, p)).toBeNull();
    }
    expect(clampProgress(layer, Number.NaN)).toBe(0);
    expect(liveDragAngle(layer, Number.NaN)).toBe(0);

    // Skewb fixed centres carry no turnable layer.
    const skewb = getPuzzle('skewb');
    const skewbProject = makeProject(skewb);
    const fixed = skewb.stickers
      .map((_, i) => i)
      .filter((i) => !skewb.moves.some((m) => !m.wide && m.stickers.includes(i)));
    expect(fixed.length).toBe(3);
    for (const i of fixed) {
      expect(pickDragLayer(skewb, i, { dx: 60, dy: -25 }, skewbProject)).toBeNull();
    }
  });
});

describe('virtual turn: snapping, orders and half turns', () => {
  it('wraps angles to the shortest signed turn', () => {
    expect(shortestAngle((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 9);
    expect(shortestAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 9);
    expect(shortestAngle((-3 * Math.PI) / 2)).toBeCloseTo(Math.PI / 2, 9);
    expect(shortestAngle(Math.PI)).toBeCloseTo(Math.PI, 9);
    expect(shortestAngle(-Math.PI)).toBeCloseTo(Math.PI, 9);
  });

  it('snaps 3×3 drags to the nearest legal amount and preserves the live angle at handoff', () => {
    const cube = getPuzzle('3x3');
    const project = makeProject(cube);
    const layer = firstLayer(cube, project, (l) => l.family === 'R');
    for (const p of [0.5, 0.75, 1.4, 1.6, -0.5, -0.75, -1.6, 2, -2]) {
      const commit = progressToTurn(cube, layer, p)!;
      expect(commit).not.toBeNull();
      expect(cube.moveByName[commit.move].family).toBe('R');
      expect(commit.from * commit.angle).toBeCloseTo(liveDragAngle(layer, p), 6);
      const k = Math.sign(p) * Math.round(Math.abs(p));
      expect(commit.angle).toBeCloseTo(k * layer.angle, 6);
    }
    expect(progressToTurn(cube, layer, 0.75)?.move).toBe('R');
    expect(progressToTurn(cube, layer, 1.4)?.move).toBe('R');
    expect(progressToTurn(cube, layer, 1.6)?.move).toBe('R2');
    expect(progressToTurn(cube, layer, 1.6)?.from).toBeCloseTo(0.8, 6);
    expect(progressToTurn(cube, layer, -0.75)?.move).toBe("R'");
    expect(progressToTurn(cube, layer, -1.6)?.move).toBe('R2');
    expect(progressToTurn(cube, layer, -1.6)?.angle).toBeCloseTo(Math.PI, 6);
  });

  it('handles Tower half-turn layers with either drag direction', () => {
    const tower = getPuzzle('tower');
    const project = makeProject(tower);
    const sticker = tower.stickers.findIndex((_, i) =>
      getDragLayers(tower, i, project).some((l) => l.family === 'R2'),
    );
    expect(sticker).toBeGreaterThanOrEqual(0);
    const r2Layer = getDragLayers(tower, sticker, project).find((l) => l.family === 'R2')!;
    expect(r2Layer.order).toBe(2);
    expect(r2Layer.angle).toBeCloseTo(Math.PI, 6);

    for (const sign of [1, -1] as const) {
      const drag = dragAlong(r2Layer, 0.7 * sign);
      const picked = pickDragLayer(tower, sticker, drag, project)!;
      expect(picked.family).toBe('R2');
      const progress = clampProgress(picked, dragProgress(picked, drag));
      expect(progress).toBeCloseTo(0.7 * sign, 6);
      const commit = progressToTurn(tower, picked, progress)!;
      expect(commit.move).toBe('R2');
      expect(commit.from).toBeCloseTo(0.7, 6);
      expect(commit.angle).toBeCloseTo(Math.PI * sign, 6);
      expect(commit.from * commit.angle).toBeCloseTo(liveDragAngle(picked, progress), 6);
      expect(screenTracksDrag(tower, sticker, picked, drag, liveDragAngle(picked, progress), project)).toBe(true);
      expect(progressToTurn(tower, picked, 0.4 * sign)).toBeNull();
    }
  });

  it('supports order-3 and order-5 puzzles through their legal amounts', () => {
    const pyra = getPuzzle('pyraminx');
    const pyraProject = makeProject(pyra);
    const pyraLayer = firstLayer(pyra, pyraProject, (l) => l.order === 3 && l.kind === 'move');
    const pyraBase = progressToTurn(pyra, pyraLayer, 0.7)!;
    const pyraInv = progressToTurn(pyra, pyraLayer, -0.7)!;
    expect(pyra.moveByName[pyraBase.move].amount).toBe(1);
    expect(pyra.moveByName[pyraInv.move].amount).toBe(2);
    expect(pyraBase.from * pyraBase.angle).toBeCloseTo(liveDragAngle(pyraLayer, 0.7), 6);
    expect(pyraInv.from * pyraInv.angle).toBeCloseTo(liveDragAngle(pyraLayer, -0.7), 6);
    expect(clampProgress(pyraLayer, 5)).toBe(1);
    expect(clampProgress(pyraLayer, -5)).toBe(-1);

    const minx = getPuzzle('megaminx');
    const minxProject = makeProject(minx);
    const minxLayer = firstLayer(minx, minxProject, (l) => l.order === 5 && l.kind === 'move');
    const minxBase = progressToTurn(minx, minxLayer, 1.6)!;
    const minxInv = progressToTurn(minx, minxLayer, -1.4)!;
    expect(minx.moveByName[minxBase.move].amount).toBe(2);
    expect(minx.moveByName[minxInv.move].amount).toBe(4);
    expect(minxBase.from * minxBase.angle).toBeCloseTo(liveDragAngle(minxLayer, 1.6), 6);
    expect(minxInv.from * minxInv.angle).toBeCloseTo(liveDragAngle(minxLayer, -1.4), 6);
    expect(clampProgress(minxLayer, 99)).toBe(2);
    expect(clampProgress(minxLayer, -99)).toBe(-2);
  });
});

describe('virtual turn: every puzzle has reachable layers', () => {
  it('picks an aligned layer for every layer tangent and reaches every non-wide move family', () => {
    let totalFamilies = 0;
    let totalPicked = 0;
    for (const entry of PUZZLE_CATALOG) {
      const puzzle = getPuzzle(entry.id);
      const project = makeProject(puzzle);
      const families = new Set(puzzle.moves.filter((m) => !m.wide).map((m) => m.family));
      const reached = new Set<string>();

      for (let i = 0; i < puzzle.stickers.length; i++) {
        for (const layer of getDragLayers(puzzle, i, project)) {
          expect(layer.positiveMove.wide).not.toBe(true);
          expect(Number.isFinite(layer.ux)).toBe(true);
          expect(Number.isFinite(layer.uy)).toBe(true);
          if (layer.kind === 'move') expect(layer.fullLength).toBeGreaterThan(0);

          for (const sign of [1, -1] as const) {
            // Dials have no chord length; a fixed tangent drag is enough to
            // exercise their face-plane sweep.
            const drag: DragVector =
              layer.kind === 'dial'
                ? { dx: layer.ux * 300 * sign, dy: layer.uy * 300 * sign }
                : dragAlong(layer, 0.7 * sign);
            const picked = pickDragLayer(puzzle, i, drag, project);
            expect(picked, `${entry.id} sticker ${i} ${layer.family} sign ${sign}`).not.toBeNull();
            if (!picked) continue;
            totalPicked++;
            const dragLen = Math.hypot(drag.dx, drag.dy);
            const align = Math.abs((picked.ux * drag.dx + picked.uy * drag.dy) / dragLen);
            expect(align).toBeGreaterThanOrEqual(0.5);
            const progress = clampProgress(picked, dragProgress(picked, drag));
            const commit = progressToTurn(puzzle, picked, progress);
            if (commit) reached.add(puzzle.moveByName[commit.move].family);
          }
        }
      }

      expect(reached.size, `${entry.id} reached ${[...reached].join(',')}`).toBe(families.size);
      totalFamilies += families.size;
    }
    expect(totalPicked).toBeGreaterThan(3000);
    expect(totalFamilies).toBeGreaterThanOrEqual(100);
  });

  it('never includes wide moves as direct drag layers', () => {
    for (const id of ['4x4', '6x6']) {
      const puzzle = getPuzzle(id);
      const project = makeProject(puzzle);
      for (let i = 0; i < puzzle.stickers.length; i++) {
        for (const layer of getDragLayers(puzzle, i, project)) {
          expect(layer.positiveMove.wide).not.toBe(true);
        }
      }
    }
  });
});
