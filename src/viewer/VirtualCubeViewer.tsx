import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { PuzzleDef } from '../core/puzzles/types';
import type { Vec3 } from '../core/geom';
import { getBodyGeometries, getStickerGeometries, getStickerTileGeometries } from './geometry';
import { AnimatedGroup, type ViewerAnim } from './PuzzleViewer';
import {
  clampProgress,
  dragProgress,
  liveDragAngle,
  pickDragLayer,
  progressToTurn,
  type DragLayer,
  type ProjectFn,
} from '../core/virtualTurn';
import { UNPAINTED } from '../store/useAppStore';

export type VirtualTurnMode = 'turn' | 'orbit';

export type VirtualTurnHandoff = { from?: number; angle?: number };

export type VirtualCubeViewerProps = {
  puzzle: PuzzleDef;
  state: Uint8Array;
  anim?: ViewerAnim | null;
  onFinishAnim?: (token: number) => void;
  /**
   * Called with a legal move name when a drag commits. `from`/`angle` describe
   * how far the layer already followed the finger so the snap animation can
   * continue from the held position instead of restarting from zero.
   */
  onTurn: (moveName: string, opts?: VirtualTurnHandoff) => void;
  /** `turn`: dragging a sticker turns its layer; `orbit`: drags always orbit. */
  mode: VirtualTurnMode;
  /** Increment to snap the camera back to the puzzle's default framing. */
  resetToken?: number;
  className?: string;
  overlay?: React.ReactNode;
};

const UNPAINTED_COLOR = '#3f4c66';
const DRAG_START = 8;
const SNAP_BACK_MS = 150;

type OrbitControlsRef = ComponentRef<typeof OrbitControls>;

type Gesture = {
  pointerId: number;
  sticker: number;
  startX: number;
  startY: number;
  /** True once the pointer moved past the small touch/click slop. */
  active: boolean;
  /** Layer locked for this drag (stays fixed until release). */
  layer: DragLayer | null;
  /** Latest signed progress along the locked layer's positive direction. */
  progress: number;
  preview: string | null;
};

type SnapBack = {
  start: number;
  from: number;
  duration: number;
};

function VirtualScene({
  puzzle,
  state,
  anim,
  onFinishAnim,
  onTurn,
  mode,
  resetToken,
  previewMove,
  onPreview,
  hovered,
  onHover,
  onReady,
  rootRef,
}: {
  puzzle: PuzzleDef;
  state: Uint8Array;
  anim: ViewerAnim | null;
  onFinishAnim?: (token: number) => void;
  onTurn: (moveName: string, opts?: VirtualTurnHandoff) => void;
  mode: VirtualTurnMode;
  resetToken: number;
  previewMove: string | null;
  onPreview: (move: string | null) => void;
  hovered: number | null;
  onHover: (index: number | null) => void;
  onReady: () => void;
  rootRef: { current: HTMLDivElement | null };
}) {
  const stickerGeos = useMemo(() => getStickerGeometries(puzzle), [puzzle]);
  const tileGeos = useMemo(() => getStickerTileGeometries(puzzle), [puzzle]);
  const bodyGeos = useMemo(() => getBodyGeometries(puzzle), [puzzle]);
  const hasTiles = tileGeos.length > 0;
  const bodyMat = useMemo(
    () => new THREE.MeshStandardMaterial({ color: '#0c1224', roughness: 0.52, metalness: 0.28 }),
    [puzzle],
  );
  const animGroupRef = useRef<THREE.Group>(null);
  const dragGroupRef = useRef<THREE.Group>(null);
  const controlsRef = useRef<OrbitControlsRef | null>(null);
  const dragRef = useRef<Gesture | null>(null);
  const dragLayerRef = useRef<DragLayer | null>(null);
  const dragAngleRef = useRef(0);
  const snapRef = useRef<SnapBack | null>(null);
  const [dragLayer, setDragLayer] = useState<DragLayer | null>(null);
  const tmpVec = useRef(new THREE.Vector3());
  const tmpAxis = useRef(new THREE.Vector3());
  const cameraReadyRef = useRef(false);
  const readySentRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const camera = useThree((s) => s.camera);
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  const invalidate = useThree((s) => s.invalidate);

  // Latest values for the long-lived window pointer listeners.
  const puzzleRef = useRef(puzzle);
  puzzleRef.current = puzzle;
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;
  const projectRef = useRef<ProjectFn>(() => [0, 0]);
  projectRef.current = (p: Vec3) => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.updateMatrixWorld();
    const v = tmpVec.current.set(p[0], p[1], p[2]).project(cam);
    return [(v.x * 0.5 + 0.5) * width, (-v.y * 0.5 + 0.5) * height];
  };

  const clearDragDom = () => {
    const root = rootRef.current;
    if (!root) return;
    delete root.dataset.dragging;
    delete root.dataset.dragLayer;
    delete root.dataset.dragAngle;
  };

  const animMove = anim ? puzzle.moveByName[anim.move] : null;
  const movingSet = useMemo(() => new Set<number>(animMove ? animMove.stickers : []), [animMove]);
  const dragSet = useMemo(() => new Set<number>(dragLayer ? dragLayer.stickers : []), [dragLayer]);
  const previewSet = useMemo(() => {
    const mv = previewMove ? puzzle.moveByName[previewMove] : null;
    return new Set<number>(mv ? mv.stickers : []);
  }, [previewMove, puzzle]);

  const applyDragRotation = (angle: number) => {
    const grp = dragGroupRef.current;
    const layer = dragLayerRef.current;
    if (!grp || !layer) return;
    const axis = tmpAxis.current.set(layer.axis[0], layer.axis[1], layer.axis[2]);
    if (axis.lengthSq() < 1e-12) axis.set(0, 1, 0);
    axis.normalize();
    grp.quaternion.setFromAxisAngle(axis, angle);
  };

  // Snap back to the default framing whenever the reset token changes (and once on mount).
  useEffect(() => {
    const d = puzzle.cameraDir;
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    const dist = puzzle.cameraDistance * 0.82;
    camera.position.set((d[0] / l) * dist, (d[1] / l) * dist, (d[2] / l) * dist);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    const controls = controlsRef.current;
    if (controls) {
      controls.target.set(0, 0, 0);
      controls.update();
    }
    camera.updateMatrixWorld();
    cameraReadyRef.current = true;
    invalidate();
  }, [resetToken, puzzle, camera, invalidate]);

  // Signal the first frame drawn with the final camera framing. Pointer raycasts
  // before that frame can miss stickers, so the wrapper exposes this as data-ready.
  // Also drive the live drag group rotation and snap-back animation.
  useFrame(() => {
    if (cameraReadyRef.current && !readySentRef.current) {
      readySentRef.current = true;
      onReadyRef.current();
    }

    const snap = snapRef.current;
    if (snap) {
      const t = Math.min(1, (performance.now() - snap.start) / snap.duration);
      const ease = 1 - (1 - t) * (1 - t);
      const angle = snap.from * (1 - ease);
      dragAngleRef.current = angle;
      applyDragRotation(angle);
      const root = rootRef.current;
      if (root) root.dataset.dragAngle = angle.toFixed(4);
      if (t >= 1) {
        snapRef.current = null;
        dragRef.current = null;
        dragLayerRef.current = null;
        dragAngleRef.current = 0;
        setDragLayer(null);
        clearDragDom();
        invalidate();
      } else {
        invalidate();
      }
      return;
    }

    if (dragLayerRef.current) {
      applyDragRotation(dragAngleRef.current);
    }
  });

  // Cancel an in-flight local drag if an external animation takes over
  // (e.g. a keyboard undo or move-pad click while holding a sticker).
  useEffect(() => {
    if (!anim) return;
    if (!dragRef.current && !snapRef.current && !dragLayerRef.current) return;
    dragRef.current = null;
    snapRef.current = null;
    dragLayerRef.current = null;
    dragAngleRef.current = 0;
    setDragLayer(null);
    clearDragDom();
    onPreviewRef.current(null);
    const controls = controlsRef.current;
    if (controls) controls.enabled = true;
    // clearDragDom / setDragLayer are stable enough for this rare path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anim]);

  // Window-level drag tracking so releasing outside the sticker (or canvas) still works.
  useEffect(() => {
    const finish = (ev: PointerEvent, cancelled: boolean) => {
      const g = dragRef.current;
      if (!g || ev.pointerId !== g.pointerId) return;
      dragRef.current = null;
      const controls = controlsRef.current;
      if (controls) controls.enabled = true;
      const puzzleNow = puzzleRef.current;

      // Recompute from the final pointer position (pointerup can carry the last delta).
      let progress = g.progress;
      if (g.layer && !cancelled) {
        const dx = ev.clientX - g.startX;
        const dy = ev.clientY - g.startY;
        progress = clampProgress(g.layer, dragProgress(g.layer, { dx, dy }));
        g.progress = progress;
      }

      g.preview = null;
      onPreviewRef.current(null);

      const commit = g.layer && !cancelled ? progressToTurn(puzzleNow, g.layer, progress) : null;
      if (commit) {
        // Hand the layer over to the store animation at exactly the held angle,
        // so it keeps moving from where the finger left it.
        dragLayerRef.current = null;
        dragAngleRef.current = 0;
        setDragLayer(null);
        clearDragDom();
        onTurnRef.current(commit.move, { from: commit.from, angle: commit.angle });
        invalidate();
        return;
      }

      // No commit: let the layer spring back under its own steam.
      const angle = dragAngleRef.current;
      if (g.layer && Math.abs(angle) > 1e-4) {
        snapRef.current = { start: performance.now(), from: angle, duration: SNAP_BACK_MS };
        invalidate();
      } else {
        dragLayerRef.current = null;
        dragAngleRef.current = 0;
        setDragLayer(null);
        clearDragDom();
        invalidate();
      }
    };

    const onMove = (ev: PointerEvent) => {
      const g = dragRef.current;
      if (!g || ev.pointerId !== g.pointerId) return;
      if (snapRef.current) return;
      const dx = ev.clientX - g.startX;
      const dy = ev.clientY - g.startY;
      const dist = Math.hypot(dx, dy);
      if (!g.active && dist < DRAG_START) return;
      const puzzleNow = puzzleRef.current;

      if (!g.layer) {
        const layer = pickDragLayer(puzzleNow, g.sticker, { dx, dy }, projectRef.current);
        if (!layer) return;
        g.active = true;
        g.layer = layer;
        dragLayerRef.current = layer;
        setDragLayer(layer);
        const root = rootRef.current;
        if (root) {
          root.dataset.dragging = 'true';
          root.dataset.dragLayer = layer.family;
        }
      }
      g.active = true;
      const layer = g.layer;
      const progress = clampProgress(layer, dragProgress(layer, { dx, dy }));
      g.progress = progress;
      const angle = liveDragAngle(layer, progress);
      dragAngleRef.current = angle;
      const root = rootRef.current;
      if (root) root.dataset.dragAngle = angle.toFixed(4);

      const commit = progressToTurn(puzzleNow, layer, progress);
      const preview = commit ? commit.move : null;
      if (preview !== g.preview) {
        g.preview = preview;
        onPreviewRef.current(preview);
      }
      invalidate();
    };

    const onUp = (ev: PointerEvent) => finish(ev, false);
    const onCancel = (ev: PointerEvent) => finish(ev, true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragRef.current = null;
      snapRef.current = null;
      dragLayerRef.current = null;
      const controls = controlsRef.current;
      if (controls) controls.enabled = true;
      clearDragDom();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDown = (i: number, e: ThreeEvent<PointerEvent>) => {
    const ne = e.nativeEvent;
    if (ne.button !== 0) return;
    if (mode !== 'turn') return;
    if (anim || snapRef.current) return;
    if (dragRef.current) return;
    e.stopPropagation();
    const controls = controlsRef.current;
    if (controls) controls.enabled = false;
    dragRef.current = {
      pointerId: ne.pointerId,
      sticker: i,
      startX: ne.clientX,
      startY: ne.clientY,
      active: false,
      layer: null,
      progress: 0,
      preview: null,
    };
    onHover(null);
    onPreview(null);
  };

  const handleOver = (i: number) => {
    if (!anim && !dragRef.current && !snapRef.current && mode === 'turn') onHover(i);
  };
  const handleOut = () => onHover(null);

  const renderSticker = (i: number, keyPrefix: string) => {
    const c = state[i];
    const unpainted = c === undefined || c >= puzzle.colors.length || c === UNPAINTED;
    const hex = unpainted ? UNPAINTED_COLOR : puzzle.colors[c].hex;
    const draggingLayer = dragLayer !== null && dragSet.has(i);
    const isPreview = previewSet.has(i) || draggingLayer;
    const isHover = mode === 'turn' && !anim && !dragLayer && hovered === i;
    const emissive = isPreview ? '#38bdf8' : isHover ? '#38bdf8' : unpainted ? '#0f172a' : '#000000';
    const intensity = isPreview ? 0.62 : isHover ? 0.34 : unpainted ? 0.35 : 0;
    return (
      <mesh
        key={`${keyPrefix}-${i}`}
        geometry={stickerGeos[i]}
        userData={{ sticker: i }}
        onPointerDown={(e) => handleDown(i, e)}
        onPointerOver={(e) => {
          e.stopPropagation();
          handleOver(i);
        }}
        onPointerOut={handleOut}
      >
        <meshStandardMaterial
          color={hex}
          emissive={emissive}
          emissiveIntensity={intensity}
          roughness={0.46}
          metalness={0.06}
          transparent={unpainted}
          opacity={unpainted ? 0.82 : 1}
        />
      </mesh>
    );
  };

  const renderTile = (i: number, keyPrefix: string) =>
    hasTiles ? <mesh key={`${keyPrefix}-tile-${i}`} geometry={tileGeos[i]} material={bodyMat} /> : null;

  const animIndices: number[] = [];
  const dragIndices: number[] = [];
  const staticIndices: number[] = [];
  for (let i = 0; i < puzzle.stickers.length; i++) {
    if (movingSet.has(i)) animIndices.push(i);
    else if (dragSet.has(i)) dragIndices.push(i);
    else staticIndices.push(i);
  }

  return (
    <>
      <ambientLight intensity={0.85} />
      <hemisphereLight args={['#dbeafe', '#0b1020', 0.55]} />
      <directionalLight position={[7, 11, 9]} intensity={2.1} />
      <directionalLight position={[-8, -5, -7]} intensity={0.55} color="#93c5fd" />
      <directionalLight position={[-4, 3, 8]} intensity={0.5} color="#c4b5fd" />

      {bodyGeos.map((g, i) => (
        <mesh key={`body-${i}`} geometry={g} material={bodyMat} />
      ))}

      <AnimatedGroup puzzle={puzzle} anim={anim} groupRef={animGroupRef} onFinish={onFinishAnim}>
        {animIndices.map((i) => renderTile(i, 'a'))}
        {animIndices.map((i) => renderSticker(i, 'a'))}
      </AnimatedGroup>
      {dragLayer && (
        <group ref={dragGroupRef}>
          {dragIndices.map((i) => renderTile(i, 'd'))}
          {dragIndices.map((i) => renderSticker(i, 'd'))}
        </group>
      )}
      <group>
        {staticIndices.map((i) => renderTile(i, 's'))}
        {staticIndices.map((i) => renderSticker(i, 's'))}
      </group>

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={0.1}
        enablePan={false}
        rotateSpeed={0.85}
        zoomSpeed={0.9}
        minDistance={puzzle.cameraDistance * 0.45}
        maxDistance={puzzle.cameraDistance * 2.4}
        mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }}
        touches={{ ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE }}
      />
    </>
  );
}

/**
 * Interactive virtual cube: drag a sticker and its layer follows your finger
 * live, then snaps to the next turn on release (or springs back if you let go
 * early). Drag the background (or right-drag anywhere) to orbit, wheel / pinch
 * to zoom. Reuses the same geometry, sticker state and animation engine as the
 * rest of the app.
 */
export function VirtualCubeViewer(props: VirtualCubeViewerProps) {
  const { puzzle, state, anim, onFinishAnim, onTurn, mode, resetToken = 0, className, overlay } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [previewMove, setPreviewMove] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
  }, [puzzle.id]);

  useEffect(() => {
    if (anim) {
      setPreviewMove(null);
      setHover(null);
    }
  }, [anim]);

  useEffect(() => {
    setHover(null);
    setPreviewMove(null);
  }, [puzzle, mode]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    el.style.cursor = mode === 'orbit' ? 'grab' : hover !== null ? 'pointer' : 'grab';
  }, [hover, mode]);

  const camera = useMemo(() => {
    const d = puzzle.cameraDir;
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    const dist = puzzle.cameraDistance * 0.82;
    return {
      position: [(d[0] / l) * dist, (d[1] / l) * dist, (d[2] / l) * dist] as [number, number, number],
      fov: 40,
      near: 0.1,
      far: 200,
    };
  }, [puzzle]);

  return (
    <div
      ref={wrapRef}
      className={`viewer-canvas virtual-viewer relative overflow-hidden ${className ?? ''}`}
      data-testid="virtual-viewer"
      data-mode={mode}
      data-ready={ready ? 'true' : 'false'}
      style={{ touchAction: 'none', cursor: 'grab' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {overlay && <div className="pointer-events-none absolute inset-0 z-10">{overlay}</div>}
      {previewMove && (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-14 z-20 flex justify-center"
          data-testid="virtual-drag-preview"
        >
          <span className="rounded-full border border-cyan-300/40 bg-slate-950/80 px-3 py-1.5 text-xs font-semibold text-cyan-50 shadow-xl backdrop-blur-md">
            Release to turn <span className="mono ml-1 text-cyan-200">{previewMove}</span>
          </span>
        </div>
      )}
      <Canvas
        frameloop={anim ? 'always' : 'demand'}
        key={puzzle.id}
        dpr={[1, 2]}
        camera={camera}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x000000, 0);
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
        }}
        style={{ position: 'absolute', inset: 0 }}
      >
        <VirtualScene
          puzzle={puzzle}
          state={state}
          anim={anim ?? null}
          onFinishAnim={onFinishAnim}
          onTurn={onTurn}
          mode={mode}
          resetToken={resetToken}
          previewMove={previewMove}
          onPreview={setPreviewMove}
          hovered={hover}
          onHover={setHover}
          onReady={() => setReady(true)}
          rootRef={wrapRef}
        />
      </Canvas>
    </div>
  );
}
