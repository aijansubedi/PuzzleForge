import { useMemo, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import type { MoveDef, PuzzleDef } from '../core/puzzles/types';
import { countMismatchedStickers, isStrictlySolved } from '../core/state';
import { solverSupports } from '../core/solver/registry';
import { VirtualCubeViewer, type VirtualTurnMode } from '../viewer/VirtualCubeViewer';
import { PlaybackBar } from './PlaybackBar';
import { METHOD_LABEL } from './SolvePanel';
import { Icon } from './Icon';

type MoveGroup = { base: string; moves: MoveDef[] };

function groupMoves(puzzle: PuzzleDef): { primary: MoveGroup[]; extra: MoveGroup[] } {
  const map = new Map<string, MoveDef[]>();
  for (const m of puzzle.moves) {
    const list = map.get(m.base);
    if (list) list.push(m);
    else map.set(m.base, [m]);
  }
  const primary: MoveGroup[] = [];
  const extra: MoveGroup[] = [];
  for (const [base, moves] of map) {
    const isOuterLayer = moves.some((m) => !m.wide && !m.slice);
    (isOuterLayer ? primary : extra).push({ base, moves });
  }
  return { primary, extra };
}

function MoveRow({
  group,
  disabled,
  onMove,
}: {
  group: MoveGroup;
  disabled: boolean;
  onMove: (name: string) => void;
}) {
  return (
    <div className="flex items-center gap-1.5" data-testid={`virtual-moves-${group.base}`}>
      <span className="mono w-10 shrink-0 text-right text-[11px] font-bold text-slate-400" aria-hidden="true">
        {group.base}
      </span>
      <div className="flex flex-wrap gap-1">
        {group.moves.map((m) => (
          <button
            key={m.name}
            type="button"
            className="btn btn-sm mono !px-2.5 !py-1 !text-[12px]"
            onClick={() => onMove(m.name)}
            disabled={disabled}
            data-testid={`virtual-move-${m.name}`}
            title={`Turn ${m.name}`}
          >
            {m.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const modeButtonClass = (active: boolean) =>
  `inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
    active ? 'bg-cyan-300 text-slate-950' : 'text-slate-300 hover:bg-white/10 hover:text-white'
  }`;

/**
 * Virtual cube workspace: the same authoritative puzzle state as Solve/Editor,
 * with direct manipulation (drag a sticker to turn its layer), orbit/zoom camera,
 * animated turns, scramble, undo/redo and "solve & watch" playback.
 */
export function VirtualTab() {
  const puzzle = useAppStore((s) => s.currentPuzzle());
  const state = useAppStore((s) => s.state);
  const anim = useAppStore((s) => s.anim);
  const finishAnim = useAppStore((s) => s.finishAnim);
  const performMove = useAppStore((s) => s.performMove);
  const scrambleAnimated = useAppStore((s) => s.scrambleAnimated);
  const solve = useAppStore((s) => s.solve);
  const resetBoard = useAppStore((s) => s.resetBoard);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const undoStack = useAppStore((s) => s.undoStack);
  const redoStack = useAppStore((s) => s.redoStack);
  const solveStatus = useAppStore((s) => s.solveStatus);
  const solveError = useAppStore((s) => s.solveError);
  const solveProgress = useAppStore((s) => s.solveProgress);
  const lastScramble = useAppStore((s) => s.lastScramble);
  const sequence = useAppStore((s) => s.sequence);
  const solution = useAppStore((s) => s.solution);

  const [mode, setMode] = useState<VirtualTurnMode>('turn');
  const [resetToken, setResetToken] = useState(0);

  const groups = useMemo(() => groupMoves(puzzle), [puzzle]);
  const extraMoveCount = useMemo(() => groups.extra.reduce((n, g) => n + g.moves.length, 0), [groups]);

  const solved = isStrictlySolved(puzzle, state);
  const off = solved ? 0 : countMismatchedStickers(puzzle, state);
  const supported = solverSupports(puzzle.id);
  const running = solveStatus === 'running';
  const busy = !!anim;
  const locked = busy || running;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(330px,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <section className="panel relative overflow-hidden">
          <VirtualCubeViewer
            puzzle={puzzle}
            state={state}
            anim={anim}
            onFinishAnim={finishAnim}
            onTurn={performMove}
            mode={mode}
            resetToken={resetToken}
            className="stage-bg h-[min(58vh,540px)] min-h-[300px] w-full"
            overlay={
              <>
                <div className="absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2 sm:inset-x-4 sm:top-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-xl border border-white/10 bg-slate-950/55 px-3 py-1.5 text-sm font-bold text-slate-100 backdrop-blur-md">
                      {puzzle.name}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold backdrop-blur-md ${
                        solved
                          ? 'border-emerald-400/35 bg-emerald-400/15 text-emerald-200'
                          : 'border-amber-300/30 bg-amber-300/10 text-amber-100'
                      }`}
                      data-testid="virtual-status"
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${solved ? 'bg-emerald-300' : 'bg-amber-300'}`} />
                      {solved ? 'Strictly solved' : `Scrambled · ${off} sticker${off === 1 ? '' : 's'} off`}
                    </span>
                  </div>
                  <div
                    className="pointer-events-auto flex items-center gap-1 rounded-xl border border-white/10 bg-slate-950/60 p-1 backdrop-blur-md"
                    role="group"
                    aria-label="Cube view controls"
                  >
                    <button
                      type="button"
                      className={modeButtonClass(mode === 'turn')}
                      onClick={() => setMode('turn')}
                      aria-pressed={mode === 'turn'}
                      title="Drag stickers — the layer follows your finger"
                      data-testid="virtual-mode-turn"
                    >
                      <Icon name="layers" className="h-3.5 w-3.5" />
                      Turn
                    </button>
                    <button
                      type="button"
                      className={modeButtonClass(mode === 'orbit')}
                      onClick={() => setMode('orbit')}
                      aria-pressed={mode === 'orbit'}
                      title="Drag anywhere to orbit the camera"
                      data-testid="virtual-mode-orbit"
                    >
                      <Icon name="rotate3d" className="h-3.5 w-3.5" />
                      Orbit
                    </button>
                    <span className="mx-0.5 h-4 w-px bg-white/10" aria-hidden="true" />
                    <button
                      type="button"
                      className="grid h-7 w-7 place-items-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"
                      onClick={() => setResetToken((t) => t + 1)}
                      title="Reset camera angle"
                      aria-label="Reset camera angle"
                      data-testid="virtual-reset-view"
                    >
                      <Icon name="reset" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between gap-2 sm:bottom-4 sm:left-4 sm:right-4">
                  <span
                    className="pointer-events-none hidden items-center gap-1.5 rounded-lg border border-white/10 bg-slate-950/50 px-2.5 py-1.5 text-[11px] text-slate-300 backdrop-blur-md sm:inline-flex"
                    data-testid="virtual-hint"
                  >
                    <Icon name={mode === 'turn' ? 'layers' : 'rotate3d'} className="h-3.5 w-3.5 text-cyan-300" />
                    {mode === 'turn'
                      ? 'Drag a sticker — its layer follows your finger · drag background to orbit'
                      : 'Drag to orbit · scroll / pinch to zoom'}
                  </span>
                </div>
              </>
            }
          />
          {running && (
            <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center pt-16">
              <span className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-cyan-300/30 bg-slate-950/80 px-3.5 py-1.5 text-xs font-semibold text-cyan-100 shadow-xl backdrop-blur-md">
                <span className="spin-slow inline-block h-3.5 w-3.5 rounded-full border-2 border-cyan-300/30 border-t-cyan-300" />
                {solveProgress?.detail ?? 'Solving…'}
              </span>
            </div>
          )}
          {busy && (
            <div className="pointer-events-none absolute inset-0 rounded-[20px] ring-1 ring-inset ring-cyan-300/15" />
          )}
        </section>

        {sequence && <PlaybackBar />}
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <section className="panel p-4 sm:p-5" data-testid="virtual-card">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-100">
              <span className="grid h-8 w-8 place-items-center rounded-xl bg-cyan-400/15 text-cyan-300 ring-1 ring-cyan-300/25">
                <Icon name="rotate3d" className="h-4 w-4" />
              </span>
              Virtual cube
            </h2>
            <span
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                solved ? 'bg-emerald-400/15 text-emerald-200' : 'bg-amber-300/10 text-amber-200'
              }`}
            >
              {solved ? 'Solved' : 'Scrambled'}
            </span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            No physical cube needed — turn, scramble and solve {puzzle.shortName} right here.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => scrambleAnimated()}
              disabled={locked}
              data-testid="virtual-scramble-btn"
              title="Reset to solved and play a random scramble"
            >
              <Icon name="shuffle" />
              Scramble
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={resetBoard}
              disabled={locked}
              data-testid="virtual-reset-btn"
              title="Reset to the solved state"
            >
              <Icon name="reset" />
              Reset
            </button>
            <button
              type="button"
              className="btn btn-primary col-span-2 !py-3 text-[15px]"
              onClick={() => void solve({ autoPlay: true })}
              disabled={locked || !supported}
              data-testid="virtual-solve-btn"
              title={
                supported
                  ? 'Solve the current state with a verified solver and replay the solution'
                  : 'No verified solver for this puzzle'
              }
            >
              {running ? (
                <>
                  <span className="spin-slow inline-block h-4 w-4 rounded-full border-2 border-slate-900/30 border-t-slate-900" />
                  Solving…
                </>
              ) : (
                <>
                  <Icon name="sparkles" className="h-[18px] w-[18px]" />
                  Solve &amp; watch
                </>
              )}
            </button>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <div className="flex gap-1.5">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={undo}
                disabled={locked || !undoStack.length}
                data-testid="virtual-undo-btn"
                title="Undo the last turn"
              >
                <Icon name="undo" />
                Undo
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={redo}
                disabled={locked || !redoStack.length}
                data-testid="virtual-redo-btn"
                title="Redo the next turn"
              >
                <Icon name="redo" />
                Redo
              </button>
            </div>
            {lastScramble && lastScramble.length > 0 && (
              <span className="rounded-full bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-slate-400">
                Scramble · {lastScramble.length} moves
              </span>
            )}
          </div>

          {lastScramble && lastScramble.length > 0 && (
            <div
              className="mono mt-3 max-h-16 overflow-y-auto rounded-lg border border-white/5 bg-slate-950/50 px-3 py-2 text-[11px] leading-relaxed text-slate-400 scroll-thin"
              data-testid="virtual-scramble-alg"
            >
              {lastScramble.join(' ')}
            </div>
          )}

          {!supported && (
            <div className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs leading-relaxed text-amber-100">
              No verified solver is registered for {puzzle.name}, but you can still turn, scramble and reset it here.
            </div>
          )}

          {running && (
            <div
              className="mt-3 rounded-xl border border-cyan-300/25 bg-cyan-400/10 p-3 text-xs leading-relaxed text-cyan-100"
              data-testid="virtual-solving"
            >
              <div className="flex items-center gap-2 font-semibold">
                <span className="spin-slow inline-block h-3.5 w-3.5 rounded-full border-2 border-cyan-300/30 border-t-cyan-300" />
                {solveProgress?.stage === 'table' ? 'Building distance table' : 'Searching for a solution'} — running in a Web Worker
              </div>
              <div className="mt-1 text-[11px] text-cyan-200/80">{solveProgress?.detail ?? 'Starting…'}</div>
            </div>
          )}

          {solveStatus === 'error' && solveError && (
            <div
              className="mt-3 rounded-xl border border-rose-400/35 bg-rose-500/10 p-3 text-xs leading-relaxed text-rose-100"
              data-testid="virtual-solve-error"
              role="alert"
            >
              <div className="flex items-start gap-2">
                <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-semibold">Solve failed</div>
                  <div className="mt-0.5 opacity-90">{solveError}</div>
                </div>
              </div>
            </div>
          )}

          {solveStatus === 'done' && solution && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] fade-up" data-testid="virtual-solution-summary">
              <span className="mono rounded-lg bg-cyan-400/15 px-2.5 py-1 font-bold text-cyan-200">
                {solution.moves.length} moves
              </span>
              <span className="rounded-lg bg-violet-400/15 px-2.5 py-1 font-semibold text-violet-200 ring-1 ring-violet-300/20">
                {METHOD_LABEL[solution.method] ?? solution.method}
              </span>
              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-400/10 px-2.5 py-1 font-semibold text-emerald-200 ring-1 ring-emerald-300/20">
                <Icon name="check" className="h-3.5 w-3.5" />
                Verified
              </span>
            </div>
          )}
        </section>

        <section className="panel p-4 sm:p-5" data-testid="virtual-move-pad">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-100">
              <span className="grid h-8 w-8 place-items-center rounded-xl bg-cyan-400/15 text-cyan-300 ring-1 ring-cyan-300/25">
                <Icon name="layers" className="h-4 w-4" />
              </span>
              Turn layers
            </h2>
            <span className="text-[11px] text-slate-500">Tap a move — or drag the cube directly</span>
          </div>

          <div className="scroll-thin mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1" data-testid="virtual-move-list">
            {groups.primary.map((g) => (
              <MoveRow key={g.base} group={g} disabled={locked} onMove={performMove} />
            ))}
          </div>

          {groups.extra.length > 0 && (
            <details className="mt-3" data-testid="virtual-more-moves">
              <summary className="cursor-pointer select-none text-xs font-semibold text-slate-300 transition-colors hover:text-cyan-200">
                More moves — wide &amp; inner slices{' '}
                <span className="font-normal text-slate-500">({extraMoveCount})</span>
              </summary>
              <div className="scroll-thin mt-2 max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {groups.extra.map((g) => (
                  <MoveRow key={g.base} group={g} disabled={locked} onMove={performMove} />
                ))}
              </div>
            </details>
          )}
        </section>

        <div className="panel-soft p-4 text-xs leading-relaxed text-slate-400" data-testid="virtual-help">
          <div className="font-semibold text-slate-200">How to play</div>
          <p className="mt-1">
            Drag any sticker and its layer follows your finger in real time — release past halfway to snap the turn
            into place, or let go early and it springs back. Drag empty space (or right-drag anywhere) to look around
            from any angle, and scroll or pinch to zoom. Scramble shuffles the puzzle; Solve &amp; watch finds a
            verified solution and replays it on the cube.
          </p>
        </div>
      </div>
    </div>
  );
}
