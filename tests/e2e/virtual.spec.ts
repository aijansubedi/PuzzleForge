import { test, expect, type Page } from '@playwright/test';
import * as THREE from 'three';

test.describe.configure({ mode: 'serial' });

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  return errors;
}

async function boot(page: Page, puzzle: string): Promise<void> {
  await page.goto(`/?puzzle=${puzzle}`, { waitUntil: 'networkidle' });
  await expect(page.locator('[data-testid="tabpanel-solve"]')).toBeVisible();
  await expect(page.locator('[data-testid="tabpanel-solve"] canvas').first()).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-testid="stage-status"]')).toContainText('Strictly solved');
}

/**
 * Dispatch DOM clicks for heavy 3D scenes: under software WebGL the continuous
 * canvas loop can stall Playwright's pointer-actionability handshake.
 */
async function tap(page: Page, testId: string): Promise<void> {
  await page.locator(`[data-testid="${testId}"]`).evaluate((el) => (el as HTMLElement).click());
}

async function openVirtual(page: Page): Promise<void> {
  await page.locator('[data-testid="tab-virtual"]').click();
  await expect(page.locator('[data-testid="tabpanel-virtual"]')).toBeVisible();
  await expect(page.locator('[data-testid="virtual-viewer"] canvas').first()).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-testid="virtual-viewer"]')).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Strictly solved');
}

type Rect = { x: number; y: number; width: number; height: number };
type SPoint = { x: number; y: number };

/**
 * Reproduces the viewer camera: fov 40, looking at the origin from
 * normalize(cameraDir) * cameraDistance * 0.82 (cameraDir [1.25, 1, 1.6] for
 * every cube puzzle, cameraDistance 11.2 for 3×3 and 8.3 for 2×2).
 */
function makeProjector(
  rect: Rect,
  cameraDistance = 11.2,
  cameraDir: [number, number, number] = [1.25, 1, 1.6],
): (p: [number, number, number]) => SPoint {
  const camera = new THREE.PerspectiveCamera(40, rect.width / rect.height, 0.1, 200);
  camera.position.set(...cameraDir).normalize().multiplyScalar(cameraDistance * 0.82);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return (p) => {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(camera);
    return {
      x: rect.x + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.y + (-v.y * 0.5 + 0.5) * rect.height,
    };
  };
}

function rotateAboutX(p: [number, number, number], angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
}

function rotateAboutZ(p: [number, number, number], angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
}

/**
 * A straight-down drag starting on the front-top-right sticker. The R layer's
 * positive move rotates by -π/2 about +x; we measure its initial on-screen arc
 * length and size the downward drag to turn the layer by `progress` moves
 * (downward is the negative / R' direction). Matches the viewer's 1:1 tangent
 * mapping where one move equals the local screen arc length.
 */
function rightLayerDownDrag(
  rect: Rect,
  progress: number,
  opts: { cameraDistance?: number; sticker?: [number, number, number] } = {},
): { start: SPoint; downDistance: number; end: SPoint } {
  const project = makeProjector(rect, opts.cameraDistance ?? 11.2);
  const sticker = opts.sticker ?? ([1, 1, 1.5] as [number, number, number]);
  const start = project(sticker);
  const eps = 0.01;
  const ahead = project(rotateAboutX(sticker, -eps));
  const stepX = ahead.x - start.x;
  const stepY = ahead.y - start.y;
  const stepLen = Math.hypot(stepX, stepY);
  const fullLength = (stepLen / eps) * (Math.PI / 2);
  const verticalAlign = Math.abs(stepY) / stepLen;
  const downDistance = (progress * fullLength) / verticalAlign;
  return { start, downDistance, end: { x: start.x, y: start.y + downDistance } };
}

/**
 * A clockwise F-face drag starting on the F top-right sticker (world [1, 1, 1.5])
 * along the face's on-screen tangent, sized to turn the face by `progress` moves.
 */
function frontFaceSpinDrag(rect: Rect, progress: number): { start: SPoint; end: SPoint } {
  const project = makeProjector(rect);
  const sticker: [number, number, number] = [1, 1, 1.5];
  const start = project(sticker);
  const eps = 0.01;
  const ahead = project(rotateAboutZ(sticker, -eps));
  const stepX = ahead.x - start.x;
  const stepY = ahead.y - start.y;
  const stepLen = Math.hypot(stepX, stepY);
  const fullLength = (stepLen / eps) * (Math.PI / 2);
  const length = progress * fullLength;
  return {
    start,
    end: { x: start.x + (stepX / stepLen) * length, y: start.y + (stepY / stepLen) * length },
  };
}

test('virtual cube: tab placement, direct moves, undo/redo/reset, scramble and Solve & watch', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectErrors(page);
  await boot(page, '3x3');

  // The Virtual tab sits between Scanner and Guide.
  const lefts = await page.evaluate(() =>
    ['tab-scanner', 'tab-virtual', 'tab-guide'].map((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el ? el.getBoundingClientRect().left : Number.NaN;
    }),
  );
  expect(lefts[0]).toBeLessThan(lefts[1]);
  expect(lefts[1]).toBeLessThan(lefts[2]);

  await openVirtual(page);
  await expect(page.locator('[data-testid="current-puzzle-name"]')).toHaveText('3×3×3 Rubik’s Cube');
  const status = page.locator('[data-testid="virtual-status"]');
  const undo = page.locator('[data-testid="virtual-undo-btn"]');
  const redo = page.locator('[data-testid="virtual-redo-btn"]');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();

  // Move pad: outer face R turn, undo, redo, reset.
  await tap(page, 'virtual-move-R');
  await expect(status).toContainText('Scrambled');
  await expect(status).toContainText(/stickers? off/);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await tap(page, 'virtual-undo-btn');
  await expect(status).toContainText('Strictly solved');
  await expect(redo).toBeEnabled();
  await tap(page, 'virtual-redo-btn');
  await expect(status).toContainText('Scrambled');
  await tap(page, 'virtual-reset-btn');
  await expect(status).toContainText('Strictly solved');

  // The 3×3 has only outer face moves, so there is no "More moves" section.
  await expect(page.locator('[data-testid="virtual-more-moves"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="virtual-move-pad"] button')).toHaveCount(18);

  // Animated scramble: shows its algorithm and leaves the puzzle scrambled.
  await tap(page, 'virtual-scramble-btn');
  const alg = page.locator('[data-testid="virtual-scramble-alg"]');
  await expect(alg).not.toBeEmpty();
  const scrambleMoves = (await alg.innerText()).trim().split(/\s+/);
  expect(scrambleMoves.length).toBeGreaterThan(3);
  await expect(page.locator('[data-testid="virtual-scramble-btn"]')).toBeEnabled({ timeout: 30_000 });
  await expect(status).toContainText('Scrambled');
  await expect(page.locator('[data-testid="virtual-move-R"]')).toBeEnabled();

  // Solve & watch: verified worker solution auto-plays to completion without pressing Play.
  await tap(page, 'virtual-solve-btn');
  await expect(
    page.locator('[data-testid="virtual-solution-summary"], [data-testid="virtual-solve-error"]'),
  ).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('[data-testid="virtual-solve-error"]')).toHaveCount(0);
  const summary = page.locator('[data-testid="virtual-solution-summary"]');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('Verified');
  const solutionLength = Number.parseInt((await summary.innerText()).replace(/[^\d]/g, ''), 10);
  expect(Number.isFinite(solutionLength) && solutionLength > 0).toBe(true);

  await expect(page.locator('[data-testid="playback-bar"]')).toBeVisible();
  await page.locator('[data-testid="pb-speed"]').fill('3');
  await expect(page.locator('[data-testid="pb-speed"]')).toHaveValue('3');
  await expect(page.locator('[data-testid="pb-done"]')).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('[data-testid="pb-progress-text"]')).toHaveText(`${solutionLength} / ${solutionLength}`);
  await expect(status).toContainText('Strictly solved');

  expect(errors).toEqual([]);
});

test('virtual cube: drag follows the finger live, commits on release, snaps back early and orbits without turning', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectErrors(page);
  await boot(page, '3x3');
  await openVirtual(page);

  const viewer = page.locator('[data-testid="virtual-viewer"]');
  const canvas = viewer.locator('canvas').first();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const rect = box!;
  const status = page.locator('[data-testid="virtual-status"]');
  const preview = page.locator('[data-testid="virtual-drag-preview"]');
  const undo = page.locator('[data-testid="virtual-undo-btn"]');
  const redo = page.locator('[data-testid="virtual-redo-btn"]');

  // Under-threshold drag on the front top-right sticker: the R layer follows the
  // finger downward (R' direction) live, but no badge or turn appears yet.
  const small = rightLayerDownDrag(rect, 0.25);
  await page.mouse.move(small.start.x, small.start.y);
  await page.mouse.down();
  await page.mouse.move(small.end.x, small.end.y, { steps: 6 });
  await expect(viewer).toHaveAttribute('data-dragging', 'true');
  await expect(viewer).toHaveAttribute('data-drag-layer', 'R');
  await expect.poll(async () => Number(await viewer.getAttribute('data-drag-angle'))).toBeGreaterThan(0.1);
  const heldAngle = Number(await viewer.getAttribute('data-drag-angle'));
  expect(heldAngle).toBeLessThan(Math.PI / 2);
  await expect(preview).toHaveCount(0);
  await expect(status).toContainText('Strictly solved');
  await expect(undo).toBeDisabled();

  // Releasing early springs the layer back without changing the puzzle state.
  await page.mouse.up();
  await expect(viewer).not.toHaveAttribute('data-dragging', 'true');
  await expect(viewer).not.toHaveAttribute('data-drag-angle', /.+/);
  await expect(status).toContainText('Strictly solved');
  await expect(undo).toBeDisabled();
  await expect(preview).toHaveCount(0);

  // Live reversal: dragging up turns R (positive), then dragging back down
  // reverses the same layer and previews R' without any automatic movement.
  const big = rightLayerDownDrag(rect, 0.65);
  await page.mouse.move(big.start.x, big.start.y);
  await page.mouse.down();
  await page.mouse.move(big.start.x, big.start.y - big.downDistance, { steps: 10 });
  await expect.poll(async () => Number(await viewer.getAttribute('data-drag-angle'))).toBeLessThan(-0.1);
  const upAngle = Number(await viewer.getAttribute('data-drag-angle'));
  expect(upAngle).toBeLessThan(-0.5);
  await expect(preview).toContainText(/Release to turn\s+R$/);
  await expect(status).toContainText('Strictly solved');

  await page.mouse.move(big.end.x, big.end.y, { steps: 14 });
  await expect.poll(async () => Number(await viewer.getAttribute('data-drag-angle'))).toBeGreaterThan(0.5);
  await expect(preview).toContainText(/Release to turn\s+R'$/);
  await expect(status).toContainText('Strictly solved');
  await expect(undo).toBeDisabled();

  await page.mouse.up();
  await expect(status).toContainText('Scrambled');
  await expect(preview).toHaveCount(0);
  await expect(viewer).not.toHaveAttribute('data-dragging', 'true');
  await expect(undo).toBeEnabled();

  // The committed drag is a normal undoable turn.
  await tap(page, 'virtual-undo-btn');
  await expect(status).toContainText('Strictly solved');

  // Face spin: a diagonal drag along the front face tangent still turns F.
  const face = frontFaceSpinDrag(rect, 0.65);
  await page.mouse.move(face.start.x, face.start.y);
  await page.mouse.down();
  await page.mouse.move(face.end.x, face.end.y, { steps: 12 });
  await expect(viewer).toHaveAttribute('data-drag-layer', 'F');
  await expect(preview).toContainText(/Release to turn\s+F$/);
  await expect(status).toContainText('Strictly solved');
  await page.mouse.up();
  await expect(status).toContainText('Scrambled');
  await expect(preview).toHaveCount(0);

  // Undo / redo / reset still work on dragged turns.
  await tap(page, 'virtual-undo-btn');
  await expect(status).toContainText('Strictly solved');
  await tap(page, 'virtual-redo-btn');
  await expect(status).toContainText('Scrambled');
  await tap(page, 'virtual-reset-btn');
  await expect(status).toContainText('Strictly solved');
  // Reset is itself an undoable action, so the redo branch is cleared.
  await expect(redo).toBeDisabled();
  await expect(undo).toBeEnabled();

  // Orbit mode: the same gesture orbits the camera and never turns the cube.
  await tap(page, 'virtual-mode-orbit');
  await expect(viewer).toHaveAttribute('data-mode', 'orbit');
  await page.mouse.move(face.start.x, face.start.y);
  await page.mouse.down();
  await page.mouse.move(face.start.x + 70, face.start.y + 25, { steps: 8 });
  await expect(preview).toHaveCount(0);
  await expect(viewer).not.toHaveAttribute('data-dragging', 'true');
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(status).toContainText('Strictly solved');

  // Back to Turn mode; resetting the view leaves the puzzle untouched.
  await tap(page, 'virtual-mode-turn');
  await expect(viewer).toHaveAttribute('data-mode', 'turn');
  await tap(page, 'virtual-reset-view');
  await expect(status).toContainText('Strictly solved');

  expect(errors).toEqual([]);
});

test('virtual cube: other puzzles, non-cube playback and mobile layout', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectErrors(page);

  // 2×2: outer moves only, no "More moves"; Solve & watch auto-plays its solution.
  await boot(page, '2x2');
  await openVirtual(page);
  await expect(page.locator('[data-testid="virtual-more-moves"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="virtual-move-pad"]')).toContainText('Turn layers');
  await tap(page, 'virtual-move-U');
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Scrambled');
  await tap(page, 'virtual-solve-btn');
  await expect(
    page.locator('[data-testid="virtual-solution-summary"], [data-testid="virtual-solve-error"]'),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-testid="virtual-solve-error"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="virtual-solution-summary"]')).toContainText('Verified');
  await expect(page.locator('[data-testid="pb-done"]')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Strictly solved');

  // Pyraminx: non-cube move pad (layers and tips) and solver playback.
  await boot(page, 'pyraminx');
  await openVirtual(page);
  await expect(page.locator('[data-testid="virtual-moves-U"]')).toBeVisible();
  await expect(page.locator('[data-testid="virtual-moves-u"]')).toBeVisible();
  await expect(page.locator('[data-testid="virtual-more-moves"]')).toHaveCount(0);
  await tap(page, 'virtual-move-U');
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Scrambled');
  await tap(page, 'virtual-solve-btn');
  await expect(
    page.locator('[data-testid="virtual-solution-summary"], [data-testid="virtual-solve-error"]'),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-testid="virtual-solve-error"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="pb-done"]')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Strictly solved');

  // 4×4: wide moves are available and playable under "More moves".
  await boot(page, '4x4');
  await openVirtual(page);
  await expect(page.locator('[data-testid="virtual-more-moves"]')).toHaveCount(1);
  await page.locator('[data-testid="virtual-more-moves"] summary').evaluate((el) => (el as HTMLElement).click());
  await expect(page.locator('[data-testid="virtual-move-Rw"]')).toBeVisible();
  await tap(page, 'virtual-move-Rw');
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Scrambled');

  // Mobile: the virtual workspace fits without horizontal page overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?puzzle=2x2', { waitUntil: 'networkidle' });
  await expect(page.locator('[data-testid="tabpanel-solve"] canvas').first()).toBeVisible({ timeout: 25_000 });
  await page.locator('[data-testid="tab-virtual"]').evaluate((el) => (el as HTMLElement).click());
  await expect(page.locator('[data-testid="tabpanel-virtual"]')).toBeVisible();
  await expect(page.locator('[data-testid="virtual-viewer"] canvas').first()).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-testid="virtual-viewer"]')).toHaveAttribute('data-ready', 'true', { timeout: 25_000 });
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Strictly solved');
  await expect(page.locator('[data-testid="virtual-move-R"]')).toBeAttached();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // Mobile touch swipe: dragging the front top-right sticker down turns R'
  // live with the finger (touch pointer events, not just a mouse).
  const mobileViewer = page.locator('[data-testid="virtual-viewer"]');
  const mobileCanvas = mobileViewer.locator('canvas').first();
  const mobileBox = await mobileCanvas.boundingBox();
  expect(mobileBox).not.toBeNull();
  const touchDrag = rightLayerDownDrag(mobileBox!, 0.65, { cameraDistance: 8.3, sticker: [0.5, 0.5, 1] });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touchPoint = (x: number, y: number) => [
    { x: Math.round(x), y: Math.round(y), id: 1, radiusX: 5, radiusY: 5, force: 1 },
  ];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: touchPoint(touchDrag.start.x, touchDrag.start.y),
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: touchPoint(touchDrag.start.x, touchDrag.start.y + touchDrag.downDistance * 0.35),
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: touchPoint(touchDrag.end.x, touchDrag.end.y),
  });
  await expect(mobileViewer).toHaveAttribute('data-dragging', 'true');
  await expect(mobileViewer).toHaveAttribute('data-drag-layer', 'R');
  await expect(page.locator('[data-testid="virtual-drag-preview"]')).toContainText(/Release to turn\s+R'$/);
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Strictly solved');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('[data-testid="virtual-status"]')).toContainText('Scrambled');
  await expect(mobileViewer).not.toHaveAttribute('data-dragging', 'true');
  await cdp.detach();

  expect(errors).toEqual([]);
});
