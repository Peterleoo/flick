import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_ID } from '../src/build.mjs';
import {
  buildDrawPixelsBGRA,
  computeDrawBounds,
  computeDrawTextLineHeight,
  computePersistPromptLayout,
  computeSaveCropBounds,
  computeShapeBounds,
  createDrawManager,
  DEFAULT_DRAW_ALPHA,
  DEFAULT_DRAW_COLOR_RGB,
  DEFAULT_DRAW_SAVES_DIR,
  DEFAULT_DRAW_TTL_MS,
  DEFAULT_PERSIST_PROMPT_TIMEOUT_MS,
  DEFAULT_RECT_LABEL_PADDING,
  DRAW_ANIMATE_FRAME_MS,
  DrawValidationError,
  estimateTextBox,
  fitCatmullRomPath,
  formatSaveTimestamp,
  hitTestPersistPromptButton,
  MAX_DRAW_ANIMATE_MS,
  MAX_DRAW_GROUPS,
  MAX_DRAW_TTL_MS,
  MAX_PATH_POINTS,
  MAX_SHAPES_PER_GROUP,
  measureDrawText,
  measureFallbackDrawText,
  normalizeDrawShape,
  normalizeDrawTextMaskHeight,
  parseDrawColor,
  PERSIST_PROMPT_ACTIONS,
  PERSIST_PROMPT_TITLE,
  rasterizeFallbackDrawTextMask,
  slicePathByProgress,
  summarizeDrawShape,
  validateDrawRequest,
} from '../src/draw.mjs';
import {
  createIndicator,
  INTERACTIVE_OVERLAY_EX_STYLE,
  OVERLAY_EX_STYLE,
  WS_EX,
} from '../src/indicator.mjs';
import {
  computeMaskInkRatio,
  createDrawTextFontGDI,
  DRAW_TEXT_DT,
  DRAW_TEXT_FONT_FAMILIES,
  DRAW_TEXT_MIN_INK_RATIO,
  getDrawTextLineHeightGDI,
  hasNonAsciiText,
  measureDrawTextGDI,
  measureDrawTextWithDCGDI,
  rasterizeDrawTextMaskGDI,
} from '../src/native.mjs';
import { SafetyManager, VK_ESCAPE } from '../src/safety.mjs';
import { createDaemonServer, listenDaemonServer } from '../src/server.mjs';

function createFakeTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    tasks,
    setTimeoutFn(fn, delay) {
      const id = nextId++;
      tasks.set(id, { id, fn, delay });
      return id;
    },
    clearTimeoutFn(id) {
      tasks.delete(id);
    },
    fireById(id) {
      const task = tasks.get(id);
      if (!task) return false;
      tasks.delete(id);
      task.fn();
      return true;
    },
    fireOldest() {
      const first = tasks.values().next().value;
      if (!first) return false;
      tasks.delete(first.id);
      first.fn();
      return true;
    },
    fireAll() {
      const list = Array.from(tasks.values());
      tasks.clear();
      for (const t of list) t.fn();
      return list.length;
    },
    pendingCount() {
      return tasks.size;
    },
  };
}

function createDrawNativeStub({ throwOn = new Set() } = {}) {
  const calls = [];
  let nextHwnd = 2000;

  function maybeThrow(op) {
    if (throwOn.has(op) || throwOn.has('*')) {
      throw new Error(`mock win32 error: ${op}`);
    }
  }

  const native = {
    getPrimaryScreenInfo() {
      calls.push({ op: 'getPrimaryScreenInfo' });
      maybeThrow('getPrimaryScreenInfo');
      return {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      };
    },
    getVirtualScreenRect() {
      calls.push({ op: 'getVirtualScreenRect' });
      maybeThrow('getVirtualScreenRect');
      return { x: 0, y: 0, width: 1920, height: 1080 };
    },
    getCursorPos() {
      return { x: 500, y: 300 };
    },
    createTrayIcon(opts) {
      calls.push({ op: 'createTrayIcon', opts });
      maybeThrow('createTrayIcon');
      return { hwnd: ++nextHwnd, id: opts.id, hIcon: 9001, ownedIcon: true };
    },
    updateTrayIcon(handle, opts) {
      calls.push({ op: 'updateTrayIcon', handleId: handle.id, opts });
      maybeThrow('updateTrayIcon');
      return true;
    },
    removeTrayIcon(handle) {
      calls.push({ op: 'removeTrayIcon', handleId: handle.id });
      maybeThrow('removeTrayIcon');
      return true;
    },
    createOverlayWindow(opts) {
      const hwnd = ++nextHwnd;
      calls.push({ op: 'createOverlayWindow', hwnd, opts });
      maybeThrow('createOverlayWindow');
      return hwnd;
    },
    renderSolidOverlay(hwnd, opts) {
      calls.push({ op: 'renderSolidOverlay', hwnd, opts });
      maybeThrow('renderSolidOverlay');
      return true;
    },
    renderRingOverlay(hwnd, opts) {
      calls.push({ op: 'renderRingOverlay', hwnd, opts });
      maybeThrow('renderRingOverlay');
      return true;
    },
    renderBadgeOverlay(hwnd, opts) {
      calls.push({ op: 'renderBadgeOverlay', hwnd, opts });
      maybeThrow('renderBadgeOverlay');
      return true;
    },
    renderBannerOverlay(hwnd, opts) {
      calls.push({ op: 'renderBannerOverlay', hwnd, opts });
      maybeThrow('renderBannerOverlay');
      return true;
    },
    renderPersistPromptOverlay(hwnd, opts) {
      calls.push({ op: 'renderPersistPromptOverlay', hwnd, opts });
      maybeThrow('renderPersistPromptOverlay');
      return true;
    },
    captureBitmapBGRA({ x, y, width, height }) {
      calls.push({ op: 'captureBitmapBGRA', x, y, width, height });
      maybeThrow('captureBitmapBGRA');
      const w = Math.floor(width);
      const h = Math.floor(height);
      const bgra = Buffer.alloc(w * h * 4);
      // 填充可识别的背景像素（BGR = 40, 80, 120, A = 255）
      for (let i = 0; i < w * h; i++) {
        bgra[i * 4] = 40;
        bgra[i * 4 + 1] = 80;
        bgra[i * 4 + 2] = 120;
        bgra[i * 4 + 3] = 255;
      }
      return { width: w, height: h, bgra };
    },
    renderDrawOverlay(hwnd, opts) {
      const pixels = typeof opts.renderPixels === 'function' ? opts.renderPixels(null) : opts.pixels;
      calls.push({
        op: 'renderDrawOverlay',
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
        shapeCount: opts.shapes?.length ?? 0,
        shapes: opts.shapes,
        pixels,
      });
      maybeThrow('renderDrawOverlay');
      return true;
    },
    moveOverlayWindow(hwnd, opts) {
      calls.push({ op: 'moveOverlayWindow', hwnd, opts });
      maybeThrow('moveOverlayWindow');
      return true;
    },
    hideOverlayWindow(hwnd) {
      calls.push({ op: 'hideOverlayWindow', hwnd });
      maybeThrow('hideOverlayWindow');
      return true;
    },
    destroyOverlayWindow(hwnd) {
      calls.push({ op: 'destroyOverlayWindow', hwnd });
      maybeThrow('destroyOverlayWindow');
      return true;
    },
    pumpMessages() {
      calls.push({ op: 'pumpMessages' });
      maybeThrow('pumpMessages');
      return 0;
    },
  };

  return { native, calls };
}

function countNonEmptyPixels(bgra, width, height) {
  let count = 0;
  let blueDominant = 0;
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    const b = bgra[off];
    const g = bgra[off + 1];
    const r = bgra[off + 2];
    const a = bgra[off + 3];
    // 严格校验预乘 Alpha 约束
    assert.ok(b <= a && g <= a && r <= a, `预乘 BGRA 越界: b=${b},g=${g},r=${r},a=${a}`);
    if (a > 0) {
      count++;
      if (b > r) blueDominant++;
    }
  }
  return { count, blueDominant };
}

test('纯逻辑：各图形像素非空（text/rect/circle/ellipse/arrow/line）、默认蓝色、颜色与粗细可调', () => {
  // 默认颜色为蓝色
  assert.deepEqual(parseDrawColor(undefined).colorRgb, DEFAULT_DRAW_COLOR_RGB);
  assert.deepEqual(parseDrawColor('#ff0000').colorRgb, [255, 0, 0]);
  assert.deepEqual(parseDrawColor('red').colorRgb, [239, 68, 68]);
  assert.deepEqual(parseDrawColor('rgb(10, 20, 30)').colorRgb, [10, 20, 30]);
  assert.throws(() => parseDrawColor('not-a-color'), DrawValidationError);

  const testCases = [
    {
      label: 'text(ASCII)',
      shape: { type: 'text', x: 100, y: 100, text: 'Click Here', fontSize: 20 },
    },
    {
      label: 'text(中文)',
      shape: { type: 'text', x: 120, y: 140, text: '点击此处', fontSize: 22, color: '#2563eb' },
    },
    {
      label: 'rect',
      shape: { type: 'rect', x: 200, y: 150, width: 120, height: 60 },
    },
    {
      label: 'circle(rx/ry)',
      shape: { type: 'circle', cx: 300, cy: 250, rx: 35, ry: 35 },
    },
    {
      label: 'circle(r)',
      shape: { type: 'circle', cx: 300, cy: 250, r: 30 },
    },
    {
      label: 'ellipse',
      shape: { type: 'ellipse', cx: 400, cy: 300, rx: 60, ry: 25 },
    },
    {
      label: 'arrow',
      shape: { type: 'arrow', x1: 100, y1: 200, x2: 240, y2: 260 },
    },
    {
      label: 'line',
      shape: { type: 'line', x1: 100, y1: 200, x2: 240, y2: 260 },
    },
  ];

  const pixelCounts = new Map();
  for (const tc of testCases) {
    const normalized = normalizeDrawShape(tc.shape, 0);
    const bounds = computeDrawBounds([normalized]);
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0, `${tc.label} 包围盒应非空`);

    const bgra = buildDrawPixelsBGRA({ bounds, shapes: [normalized] });
    assert.equal(bgra.length, bounds.width * bounds.height * 4);

    const { count, blueDominant } = countNonEmptyPixels(bgra, bounds.width, bounds.height);
    assert.ok(count > 20, `${tc.label} 非空像素数应充足（实际 ${count}）`);
    assert.ok(blueDominant > 10, `${tc.label} 默认蓝色通道应占优（实际 ${blueDominant}）`);
    pixelCounts.set(tc.label, count);
  }

  // 同起止点的 arrow 因含实心三角形箭头，像素数应大于 line
  assert.ok(
    pixelCounts.get('arrow') > pixelCounts.get('line'),
    `arrow 像素(${pixelCounts.get('arrow')})应大于 line(${pixelCounts.get('line')})`
  );

  // 粗细可调：strokeWidth=8 像素数明显多于 strokeWidth=2
  const thinLine = normalizeDrawShape({ type: 'line', x1: 10, y1: 10, x2: 110, y2: 10, strokeWidth: 2 }, 0);
  const thickLine = normalizeDrawShape({ type: 'line', x1: 10, y1: 10, x2: 110, y2: 10, strokeWidth: 8 }, 0);
  const thinBounds = computeDrawBounds([thinLine]);
  const thickBounds = computeDrawBounds([thickLine]);
  const thinCount = countNonEmptyPixels(
    buildDrawPixelsBGRA({ bounds: thinBounds, shapes: [thinLine] }),
    thinBounds.width,
    thinBounds.height
  ).count;
  const thickCount = countNonEmptyPixels(
    buildDrawPixelsBGRA({ bounds: thickBounds, shapes: [thickLine] }),
    thickBounds.width,
    thickBounds.height
  ).count;
  assert.ok(thickCount > thinCount * 2, `加粗后像素数应显著增加 (${thickCount} vs ${thinCount})`);

  // 自定义红色生效
  const redRect = normalizeDrawShape(
    { type: 'rect', x: 50, y: 50, width: 60, height: 40, color: '#ef4444' },
    0
  );
  const redBounds = computeDrawBounds([redRect]);
  const redBuf = buildDrawPixelsBGRA({ bounds: redBounds, shapes: [redRect] });
  let redDominant = 0;
  for (let i = 0; i < redBounds.width * redBounds.height; i++) {
    const off = i * 4;
    if (redBuf[off + 3] > 0 && redBuf[off + 2] > redBuf[off]) redDominant++;
  }
  assert.ok(redDominant > 50, '自定义红色 rect 应以 R 通道为主');
});

function readPixelBGRA(bgra, width, x, y) {
  const off = (y * width + x) * 4;
  return {
    b: bgra[off],
    g: bgra[off + 1],
    r: bgra[off + 2],
    a: bgra[off + 3],
  };
}

function assertPremulColor(px, rgb, alpha, label) {
  assert.equal(px.a, alpha, `${label}: alpha 应为 ${alpha}，实际 ${px.a}`);
  const expR = Math.min(alpha, Math.round((rgb[0] * alpha) / 255));
  const expG = Math.min(alpha, Math.round((rgb[1] * alpha) / 255));
  const expB = Math.min(alpha, Math.round((rgb[2] * alpha) / 255));
  assert.ok(
    Math.abs(px.r - expR) <= 1 && Math.abs(px.g - expG) <= 1 && Math.abs(px.b - expB) <= 1,
    `${label}: 预期预乘 RGB≈(${expR},${expG},${expB})，实际 (${px.r},${px.g},${px.b})`
  );
}

test('fill 填充：填充像素实心、仅填充无描边、填充+描边（rect / circle / ellipse）', () => {
  const greenHex = '#22c55e';
  const greenRgb = [34, 197, 94];
  const redHex = '#ef4444';
  const redRgb = [239, 68, 68];

  // 1. 仅填充无描边 + 填充像素实心（rect / circle / ellipse）
  const fillOnlyCases = [
    {
      label: 'rect',
      shape: { type: 'rect', x: 100, y: 100, width: 60, height: 40, fill: greenHex },
      interiorPoints: [
        [100, 100],
        [130, 120],
        [159, 139],
      ],
      outsidePoints: [
        [99, 120],
        [160, 120],
        [130, 99],
        [130, 140],
      ],
      hollowShape: { type: 'rect', x: 100, y: 100, width: 60, height: 40, color: greenHex },
    },
    {
      label: 'circle',
      shape: { type: 'circle', cx: 200, cy: 200, r: 24, fill: greenHex },
      interiorPoints: [
        [200, 200],
        [208, 200],
        [200, 210],
        [190, 192],
      ],
      outsidePoints: [
        [225, 200],
        [174, 200],
        [200, 225],
        [200, 174],
      ],
      hollowShape: { type: 'circle', cx: 200, cy: 200, r: 24, color: greenHex },
    },
    {
      label: 'ellipse',
      shape: { type: 'ellipse', cx: 300, cy: 200, rx: 40, ry: 20, fill: greenHex },
      interiorPoints: [
        [300, 200],
        [320, 200],
        [300, 210],
        [280, 195],
      ],
      outsidePoints: [
        [341, 200],
        [258, 200],
        [300, 221],
        [300, 178],
      ],
      hollowShape: { type: 'ellipse', cx: 300, cy: 200, rx: 40, ry: 20, color: greenHex },
    },
  ];

  for (const tc of fillOnlyCases) {
    const normalized = normalizeDrawShape(tc.shape, 0);
    assert.deepEqual(normalized.fillRgb, greenRgb, `${tc.label} 应记录 fillRgb`);
    assert.equal(normalized.fillAlpha, DEFAULT_DRAW_ALPHA);
    assert.equal(normalized.strokeRgb, null, `${tc.label} 仅传 fill 时应无描边`);
    assert.equal(normalized.strokeAlpha, 0);

    const bounds = computeDrawBounds([normalized]);
    const bgra = buildDrawPixelsBGRA({ bounds, shapes: [normalized] });
    const { count: solidCount } = countNonEmptyPixels(bgra, bounds.width, bounds.height);

    // 内部每个采样点必须是实心填充像素
    for (const [sx, sy] of tc.interiorPoints) {
      const px = readPixelBGRA(bgra, bounds.width, sx - bounds.x, sy - bounds.y);
      assertPremulColor(px, greenRgb, DEFAULT_DRAW_ALPHA, `${tc.label} interior(${sx},${sy})`);
    }

    // 图形外缘紧邻像素必须全透明（证明无描边溢出）
    for (const [sx, sy] of tc.outsidePoints) {
      const px = readPixelBGRA(bgra, bounds.width, sx - bounds.x, sy - bounds.y);
      assert.equal(px.a, 0, `${tc.label} 仅填充无描边时外部点(${sx},${sy})应透明，实际 a=${px.a}`);
    }

    // 与同尺寸空心描边图形对比：实心填充中心非空且总像素远大于空心描边
    const hollow = normalizeDrawShape(tc.hollowShape, 0);
    const hollowBounds = computeDrawBounds([hollow]);
    const hollowBuf = buildDrawPixelsBGRA({ bounds: hollowBounds, shapes: [hollow] });
    const [cx, cy] = tc.interiorPoints[0];
    if (tc.label !== 'rect') {
      assert.equal(
        readPixelBGRA(hollowBuf, hollowBounds.width, cx - hollowBounds.x, cy - hollowBounds.y).a,
        0,
        `${tc.label} 空心描边中心应透明`
      );
    } else {
      assert.equal(
        readPixelBGRA(hollowBuf, hollowBounds.width, 130 - hollowBounds.x, 120 - hollowBounds.y).a,
        0,
        'rect 空心描边中心应透明'
      );
    }
    const { count: hollowCount } = countNonEmptyPixels(
      hollowBuf,
      hollowBounds.width,
      hollowBounds.height
    );
    assert.ok(
      solidCount > hollowCount * 2,
      `${tc.label} 实心像素(${solidCount})应显著多于空心描边(${hollowCount})`
    );
  }

  // 半透明实心填充（rgba）
  const semiRect = normalizeDrawShape(
    { type: 'rect', x: 20, y: 20, width: 40, height: 30, fill: 'rgba(239, 68, 68, 0.5)' },
    0
  );
  const semiBounds = computeDrawBounds([semiRect]);
  const semiBuf = buildDrawPixelsBGRA({ bounds: semiBounds, shapes: [semiRect] });
  countNonEmptyPixels(semiBuf, semiBounds.width, semiBounds.height);
  const semiCenter = readPixelBGRA(
    semiBuf,
    semiBounds.width,
    40 - semiBounds.x,
    35 - semiBounds.y
  );
  assertPremulColor(semiCenter, redRgb, 128, '半透明 rect 中心像素');

  // 2. 填充 + 描边（stroke 与兼容 color）
  const fillAndStrokeCases = [
    {
      label: 'rect(fill+stroke)',
      shape: {
        type: 'rect',
        x: 100,
        y: 100,
        width: 60,
        height: 40,
        fill: greenHex,
        stroke: redHex,
        strokeWidth: 4,
      },
      centerPoint: [130, 120],
      borderPoints: [
        [99, 120], // 左边外侧描边
        [160, 120], // 右边外侧描边
        [130, 99], // 顶边外侧描边
        [130, 140], // 底边外侧描边
      ],
    },
    {
      label: 'circle(fill+color兼容)',
      shape: {
        type: 'circle',
        cx: 200,
        cy: 200,
        r: 26,
        fill: greenHex,
        color: redHex,
        strokeWidth: 4,
      },
      centerPoint: [200, 200],
      borderPoints: [
        [226, 200],
        [174, 200],
        [200, 226],
        [200, 174],
      ],
    },
    {
      label: 'ellipse(fill+stroke)',
      shape: {
        type: 'ellipse',
        cx: 300,
        cy: 200,
        rx: 40,
        ry: 24,
        fill: greenHex,
        stroke: redHex,
        strokeWidth: 4,
      },
      centerPoint: [300, 200],
      borderPoints: [
        [340, 200],
        [260, 200],
        [300, 224],
        [300, 176],
      ],
    },
  ];

  for (const tc of fillAndStrokeCases) {
    const normalized = normalizeDrawShape(tc.shape, 0);
    assert.deepEqual(normalized.fillRgb, greenRgb);
    assert.deepEqual(normalized.strokeRgb, redRgb);

    const bounds = computeDrawBounds([normalized]);
    const bgra = buildDrawPixelsBGRA({ bounds, shapes: [normalized] });
    countNonEmptyPixels(bgra, bounds.width, bounds.height);

    // 中心为纯绿色填充
    const [cx, cy] = tc.centerPoint;
    const centerPx = readPixelBGRA(bgra, bounds.width, cx - bounds.x, cy - bounds.y);
    assertPremulColor(centerPx, greenRgb, DEFAULT_DRAW_ALPHA, `${tc.label} 中心应为绿色填充`);

    // 边缘处为红色描边（R 通道明显占优）
    for (const [bx, by] of tc.borderPoints) {
      const borderPx = readPixelBGRA(bgra, bounds.width, bx - bounds.x, by - bounds.y);
      assert.ok(
        borderPx.a > 150 && borderPx.r > borderPx.g && borderPx.r > borderPx.b,
        `${tc.label} 边缘点(${bx},${by})应为红色描边，实际 rgba=(${borderPx.r},${borderPx.g},${borderPx.b},${borderPx.a})`
      );
    }
  }

  // 3. stroke 优先于 color、组级 fill/stroke 继承与 stroke:"none" 禁用描边
  const strokeWins = normalizeDrawShape(
    {
      type: 'rect',
      x: 10,
      y: 10,
      width: 40,
      height: 40,
      fill: greenHex,
      stroke: '#000000',
      color: redHex,
    },
    0
  );
  assert.deepEqual(strokeWins.strokeRgb, [0, 0, 0]);
  assert.deepEqual(strokeWins.fillRgb, greenRgb);

  // 仅组级 fill：图形自动实心填充且无描边
  const groupFillOnly = validateDrawRequest({
    fill: greenHex,
    shapes: [{ type: 'rect', x: 10, y: 10, width: 30, height: 30 }],
  });
  assert.deepEqual(groupFillOnly.shapes[0].fillRgb, greenRgb);
  assert.equal(groupFillOnly.shapes[0].strokeRgb, null);

  // 组级 fill + stroke 同时生效；单图形传 stroke:"none" 可取消描边
  const groupFillAndStroke = validateDrawRequest({
    fill: greenHex,
    stroke: redHex,
    shapes: [
      { type: 'circle', cx: 50, cy: 50, r: 20 },
      { type: 'ellipse', cx: 120, cy: 50, rx: 30, ry: 15, stroke: 'none' },
    ],
  });
  assert.deepEqual(groupFillAndStroke.shapes[0].fillRgb, greenRgb);
  assert.deepEqual(groupFillAndStroke.shapes[0].strokeRgb, redRgb);
  assert.deepEqual(groupFillAndStroke.shapes[1].fillRgb, greenRgb);
  assert.equal(groupFillAndStroke.shapes[1].strokeRgb, null);

  // 非法 fill / stroke 或无填充又显式禁描边均报错
  assert.throws(
    () =>
      validateDrawRequest({
        shapes: [{ type: 'rect', x: 0, y: 0, width: 20, height: 20, fill: 'not-a-color' }],
      }),
    DrawValidationError
  );
  assert.throws(
    () =>
      validateDrawRequest({
        shapes: [{ type: 'rect', x: 0, y: 0, width: 20, height: 20, stroke: 'not-a-color' }],
      }),
    DrawValidationError
  );
  assert.throws(
    () =>
      validateDrawRequest({
        shapes: [{ type: 'rect', x: 0, y: 0, width: 20, height: 20, stroke: 'none' }],
      }),
    DrawValidationError
  );
});

test('参数校验与日志摘要：TTL 默认 5000 上限 60000，日志只记类型/坐标/文字长度不记原文', () => {
  const def = validateDrawRequest({
    shapes: [{ type: 'rect', x: 10, y: 20, width: 30, height: 40 }],
  });
  assert.equal(def.ttlMs, DEFAULT_DRAW_TTL_MS);

  const clamped = validateDrawRequest({
    ttlMs: 999_999,
    shapes: [{ type: 'line', x1: 0, y1: 0, x2: 10, y2: 10 }],
  });
  assert.equal(clamped.ttlMs, MAX_DRAW_TTL_MS);

  assert.throws(() => validateDrawRequest({ shapes: [] }), DrawValidationError);
  assert.throws(
    () => validateDrawRequest({ ttlMs: 0, shapes: [{ type: 'rect', x: 0, y: 0, width: 10, height: 10 }] }),
    DrawValidationError
  );
  assert.throws(
    () => validateDrawRequest({ shapes: [{ type: 'unknown', x: 0, y: 0 }] }),
    DrawValidationError
  );
  assert.throws(
    () => validateDrawRequest({ shapes: [{ type: 'text', x: 10, y: 20, text: '' }] }),
    DrawValidationError
  );

  const textSummary = summarizeDrawShape(
    normalizeDrawShape({ type: 'text', x: 12, y: 34, text: '绝密文字内容Secret123' }, 0)
  );
  assert.deepEqual(textSummary, { type: 'text', x: 12, y: 34, textLength: 15 });
  assert.equal(JSON.stringify(textSummary).includes('绝密'), false);
  assert.equal(JSON.stringify(textSummary).includes('Secret123'), false);
});

test('TTL 过期自动消失与 POST /v1/draw/clear（按 id 与全清）', () => {
  const timers = createFakeTimers();
  const { native, calls } = createDrawNativeStub();
  let now = 1_700_000_000_000;
  const drawManager = createDrawManager({
    native,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    nowFn: () => now,
  });

  try {
    // 1. 绘制两组标注，验证使用 click-through 分层窗口样式
    const r1 = drawManager.draw({
      id: 'grp_a',
      ttlMs: 3000,
      shapes: [{ type: 'rect', x: 100, y: 100, width: 80, height: 40 }],
    });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.body.id, 'grp_a');
    assert.equal(r1.body.ttlMs, 3000);
    assert.equal(r1.body.activeCount, 1);

    const createdWins = calls.filter((c) => c.op === 'createOverlayWindow');
    assert.equal(createdWins.length, 1);
    assert.equal(createdWins[0].opts.exStyle, OVERLAY_EX_STYLE);

    const r2 = drawManager.draw({
      id: 'grp_b',
      ttlMs: 8000,
      shapes: [{ type: 'circle', cx: 300, cy: 200, rx: 25, ry: 25 }],
    });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.activeCount, 2);
    assert.equal(timers.pendingCount(), 2);

    // 2. 第一组 TTL 到期 -> 自动移除并仅重绘剩余组 grp_b
    assert.equal(timers.fireOldest(), true);
    assert.equal(drawManager.activeCount(), 1);
    assert.deepEqual(
      drawManager.getActiveGroups().map((g) => g.id),
      ['grp_b']
    );
    const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
    assert.equal(lastRender.shapeCount, 1);
    assert.equal(lastRender.shapes[0].type, 'circle');

    // 3. 第二组 TTL 到期 -> 全部消失并隐藏 overlay 窗口
    const hidesBefore = calls.filter((c) => c.op === 'hideOverlayWindow').length;
    assert.equal(timers.fireOldest(), true);
    assert.equal(drawManager.activeCount(), 0);
    assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBefore + 1);

    // 4. clear 按 id 与全清
    drawManager.draw({
      id: 'c_1',
      shapes: [{ type: 'line', x1: 10, y1: 10, x2: 100, y2: 100 }],
    });
    drawManager.draw({
      id: 'c_2',
      shapes: [{ type: 'arrow', x1: 50, y1: 50, x2: 150, y2: 50 }],
    });
    assert.equal(drawManager.activeCount(), 2);

    const clrOne = drawManager.clear({ id: 'c_1' });
    assert.equal(clrOne.statusCode, 200);
    assert.equal(clrOne.body.cleared, 1);
    assert.deepEqual(clrOne.body.clearedIds, ['c_1']);
    assert.equal(clrOne.body.activeCount, 1);
    assert.equal(timers.pendingCount(), 1);

    // 清除不存在的 id 返回 cleared: 0 不报错
    const clrMiss = drawManager.clear({ id: 'non_existent' });
    assert.equal(clrMiss.body.cleared, 0);
    assert.equal(clrMiss.body.activeCount, 1);

    // 全清隐藏窗口并取消所有定时器
    const hidesBeforeClearAll = calls.filter((c) => c.op === 'hideOverlayWindow').length;
    const clrAll = drawManager.clear({});
    assert.equal(clrAll.body.cleared, 1);
    assert.deepEqual(clrAll.body.clearedIds, ['c_2']);
    assert.equal(clrAll.body.activeCount, 0);
    assert.equal(timers.pendingCount(), 0);
    assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBeforeClearAll + 1);
  } finally {
    drawManager.dispose();
  }
});

test('真实短 TTL 自动到期消失', async () => {
  const { native, calls } = createDrawNativeStub();
  const drawManager = createDrawManager({ native });
  try {
    drawManager.draw({
      id: 'short_ttl',
      ttlMs: 35,
      shapes: [{ type: 'rect', x: 20, y: 20, width: 50, height: 50 }],
    });
    assert.equal(drawManager.activeCount(), 1);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(drawManager.activeCount(), 0);
    assert.ok(calls.some((c) => c.op === 'hideOverlayWindow'));
  } finally {
    drawManager.dispose();
  }
});

test('数量上限淘汰：最多同时 20 组，第 21 组淘汰最旧组，同 ID 覆盖不误淘汰', () => {
  const timers = createFakeTimers();
  const { native } = createDrawNativeStub();
  const drawManager = createDrawManager({
    native,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  try {
    for (let i = 1; i <= MAX_DRAW_GROUPS; i++) {
      const res = drawManager.draw({
        id: `g_${i}`,
        shapes: [{ type: 'rect', x: i * 10, y: 10, width: 20, height: 20 }],
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.activeCount, i);
      assert.deepEqual(res.body.evictedIds, []);
    }
    assert.equal(drawManager.activeCount(), 20);
    assert.equal(timers.pendingCount(), 20);

    // 覆盖已有 g_1：刷新为最新，不淘汰任何组，总数仍为 20
    const upd = drawManager.draw({
      id: 'g_1',
      shapes: [{ type: 'rect', x: 5, y: 5, width: 30, height: 30 }],
    });
    assert.equal(upd.body.activeCount, 20);
    assert.deepEqual(upd.body.evictedIds, []);
    assert.equal(timers.pendingCount(), 20);

    // 此时最旧组是 g_2，新增 g_21 应淘汰 g_2
    const res21 = drawManager.draw({
      id: 'g_21',
      shapes: [{ type: 'circle', cx: 100, cy: 100, rx: 10, ry: 10 }],
    });
    assert.equal(res21.body.activeCount, 20);
    assert.deepEqual(res21.body.evictedIds, ['g_2']);
    assert.equal(timers.pendingCount(), 20);

    // 新增 g_22 应淘汰 g_3
    const res22 = drawManager.draw({
      id: 'g_22',
      shapes: [{ type: 'line', x1: 0, y1: 0, x2: 50, y2: 50 }],
    });
    assert.equal(res22.body.activeCount, 20);
    assert.deepEqual(res22.body.evictedIds, ['g_3']);

    const ids = drawManager.getActiveGroups().map((g) => g.id);
    assert.equal(ids.length, 20);
    assert.equal(ids.includes('g_2'), false);
    assert.equal(ids.includes('g_3'), false);
    assert.equal(ids.includes('g_1'), true);
    assert.equal(ids.includes('g_21'), true);
    assert.equal(ids.includes('g_22'), true);
  } finally {
    drawManager.dispose();
  }
});

test('端到端 HTTP：退让（yielding）连同边框/圆环/名牌一起清除标注、Esc 急停清除标注、身份头与日志脱敏', async () => {
  const token = 'draw-e2e-token-0123456789abcdef';
  const logs = [];
  let tick = 50000;
  let lastInput = 1000;
  let escPressed = false;
  const timers = createFakeTimers();

  const { native: uiNative, calls } = createDrawNativeStub();
  const native = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
    isKeyDown: (vk) => vk === VK_ESCAPE && escPressed,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escPressed;
      escPressed = false;
      return hit;
    },
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const safety = new SafetyManager({
    native,
    indicator,
    logSink: (entry) => logs.push(entry),
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });
  const drawManager = createDrawManager({
    native,
    indicator,
    safety,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const server = createDaemonServer({
    token,
    safety,
    drawManager,
    indicator,
  });

  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const makeHeaders = (controller) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(controller !== undefined ? { 'X-Flick-Controller': controller } : {}),
  });

  try {
    // 1. 无 token 返回 401
    const unauth = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flick-Controller': 'muse' },
      body: JSON.stringify({ shapes: [{ type: 'rect', x: 10, y: 10, width: 20, height: 20 }] }),
    });
    assert.equal(unauth.status, 401);

    // 2. POST /v1/draw 绘制所有 6 种图形并携带身份头 muse
    const secretAnnotationText = '隐私标签SensitiveNote999';
    const drawRes = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({
        id: 'demo_all',
        ttlMs: 10000,
        shapes: [
          { type: 'text', x: 100, y: 80, text: secretAnnotationText, fontSize: 18 },
          { type: 'rect', x: 100, y: 110, width: 140, height: 50 },
          { type: 'circle', cx: 300, cy: 135, rx: 25, ry: 25 },
          { type: 'ellipse', cx: 380, cy: 135, rx: 40, ry: 20 },
          { type: 'arrow', x1: 50, y1: 50, x2: 100, y2: 110 },
          { type: 'line', x1: 100, y1: 170, x2: 240, y2: 170 },
        ],
      }),
    });
    assert.equal(drawRes.status, 200);
    const drawBody = await drawRes.json();
    assert.equal(drawBody.ok, true);
    assert.equal(drawBody.id, 'demo_all');
    assert.equal(drawBody.shapeCount, 6);
    assert.equal(drawBody.activeCount, 1);

    // 身份头生效，边框/圆环/名牌与标注全部显示
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().controller, 'muse');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(drawManager.activeCount(), 1);

    // 验证日志只记类型/坐标/文字长度，绝不含原文与 token
    const drawLog = logs.find((e) => e.tool === 'draw' && e.id === 'demo_all');
    assert.ok(drawLog);
    assert.equal(drawLog.shapes.length, 6);
    assert.deepEqual(drawLog.shapes[0], {
      type: 'text',
      x: 100,
      y: 80,
      textLength: secretAnnotationText.length,
    });
    assert.deepEqual(drawLog.shapes[1], { type: 'rect', x: 100, y: 110, width: 140, height: 50 });
    const allLogJson = JSON.stringify(logs);
    assert.equal(allLogJson.includes(secretAnnotationText), false);
    assert.equal(allLogJson.includes('SensitiveNote999'), false);
    assert.equal(allLogJson.includes(token), false);

    // 3. 用户介入退让（yielding）-> 边框/圆环/名牌与标注一起全部消失
    tick = 52000;
    lastInput = 51950;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);
    assert.equal(drawManager.activeCount(), 0, '退让时标注必须全部清除');

    // yielding 期间用户仍在操作 -> /v1/draw 让行返回 busy:true 且不重绘
    const busyDraw = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: JSON.stringify({ shapes: [{ type: 'rect', x: 10, y: 10, width: 30, height: 30 }] }),
    });
    assert.equal(busyDraw.status, 200);
    const busyBody = await busyDraw.json();
    assert.equal(busyBody.ok, false);
    assert.equal(busyBody.busy, true);
    assert.equal(drawManager.activeCount(), 0);

    // 4. 用户停手空闲后再次绘制 -> 正常恢复显示并切名牌 antigravity
    tick = 56000; // idleMs = 4050 >= 1500
    const drawAgain = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: JSON.stringify({
        id: 'before_esc',
        shapes: [{ type: 'circle', cx: 200, cy: 200, rx: 30, ry: 30 }],
      }),
    });
    assert.equal(drawAgain.status, 200);
    assert.equal(drawManager.activeCount(), 1);
    assert.equal(indicator.getState().controller, 'antigravity');

    // 5. Esc 急停 -> 立即清除标注并拒绝后续绘制，resume 后恢复
    escPressed = true;
    lastInput = tick;
    assert.equal(safety.checkEmergencyStop(), true);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(drawManager.activeCount(), 0, 'Esc 急停必须清除标注');

    const drawWhileStopped = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: JSON.stringify({ shapes: [{ type: 'rect', x: 10, y: 10, width: 20, height: 20 }] }),
    });
    assert.equal(drawWhileStopped.status, 409);
    assert.equal((await drawWhileStopped.json()).stopped, true);

    const resumeRes = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: '{}',
    });
    assert.equal(resumeRes.status, 200);

    // 6. POST /v1/draw/clear HTTP 端到端（用户已空闲后重新绘制并按 id 清除）
    tick = 60000;
    const drawForClear = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({
        id: 'http_clr_1',
        shapes: [{ type: 'line', x1: 10, y1: 10, x2: 100, y2: 10 }],
      }),
    });
    assert.equal(drawForClear.status, 200);
    assert.equal((await drawForClear.json()).ok, true);
    assert.equal(drawManager.activeCount(), 1);

    const clearRes = await fetch(`${baseUrl}/v1/draw/clear`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({ id: 'http_clr_1' }),
    });
    assert.equal(clearRes.status, 200);
    const clearBody = await clearRes.json();
    assert.equal(clearBody.ok, true);
    assert.equal(clearBody.cleared, 1);
    assert.equal(clearBody.activeCount, 0);

    assert.ok(calls.some((c) => c.op === 'renderDrawOverlay'));
    assert.ok(calls.some((c) => c.op === 'hideOverlayWindow'));
  } finally {
    drawManager.dispose();
    indicator.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('indicatorIdleTimeoutMs=0 时，用户介入退让仍能立即清除活动标注', () => {
  let tick = 50000;
  let lastInput = 1000;
  const { native: uiNative } = createDrawNativeStub();
  const native = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
  };
  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 0,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });
  const safety = new SafetyManager({ native, indicator });
  const drawManager = createDrawManager({ native, indicator, safety });

  try {
    drawManager.draw({
      id: 'no_idle_keep',
      shapes: [{ type: 'rect', x: 10, y: 10, width: 40, height: 40 }],
    });
    assert.equal(drawManager.activeCount(), 1);

    tick = 52000;
    lastInput = 51950;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    assert.equal(drawManager.activeCount(), 0);
  } finally {
    drawManager.dispose();
    indicator.dispose();
  }
});

test('Win32 标注绘制异常只记日志不抛错，dispose 幂等销毁窗口', () => {
  const { native } = createDrawNativeStub({ throwOn: new Set(['*']) });
  const warns = [];
  const drawManager = createDrawManager({
    native,
    logger: { warn: (m) => warns.push(m) },
  });

  assert.doesNotThrow(() => {
    const res = drawManager.draw({
      shapes: [{ type: 'rect', x: 10, y: 10, width: 40, height: 40 }],
    });
    assert.equal(res.statusCode, 200);
    drawManager.clear({});
    drawManager.dispose();
    drawManager.dispose();
  });
  assert.ok(warns.length > 0);
});

function measureRenderedInkBounds(bgra, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = bgra[(y * width + x) * 4 + 3];
      if (a > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

/**
 * 构造模拟 Windows GDI 测宽与渲染同路径的 native stub：
 * measureDrawText 与 renderDrawOverlay 的 textRasterizer 共享完全一致的字符测宽计算。
 */
function createGdiStubTextPair() {
  function calcSize(text, fontSize = 18) {
    const fs = Math.max(8, Math.min(128, Math.round(Number(fontSize) || 18)));
    const lines = String(text ?? '').split(/\r?\n/);
    let maxW = 0;
    for (const line of lines) {
      let lw = 0;
      for (const ch of Array.from(line)) {
        lw += (ch.codePointAt(0) ?? 0) > 0x7f ? Math.round(fs * 1.0) : Math.round(fs * 0.6);
      }
      if (lw > maxW) maxW = lw;
    }
    if (maxW === 0) return { width: 0, height: 0 };
    const lineH = computeDrawTextLineHeight(fs);
    return {
      width: maxW + 4,
      height: lines.length * lineH,
    };
  }

  function measureDrawText({ text, fontSize = 18, maxWidth = 4096, maxHeight = 4096 }) {
    if (!text) return { width: 0, height: 0 };
    const s = calcSize(text, fontSize);
    return {
      width: Math.max(1, Math.min(Math.floor(maxWidth), s.width)),
      height: Math.max(1, Math.min(Math.floor(maxHeight), s.height)),
    };
  }

  function textRasterizer(text, { fontSize = 18, maxWidth = 4096, maxHeight = 4096 } = {}) {
    const s = measureDrawText({ text, fontSize, maxWidth, maxHeight });
    if (s.width <= 0 || s.height <= 0) return null;
    const mask = new Uint8Array(s.width * s.height);
    // 在 [1, w-2] x [1, h-2] 内写入文字墨迹像素，模拟 GDI 抗锯齿字形占满测宽范围
    const x0 = Math.min(1, s.width - 1);
    const x1 = Math.max(x0, s.width - 2);
    const y0 = Math.min(1, s.height - 1);
    const y1 = Math.max(y0, s.height - 2);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        mask[y * s.width + x] = 255;
      }
    }
    return { width: s.width, height: s.height, mask };
  }

  return { measureDrawText, textRasterizer };
}

test('文字测宽与渲染宽差 <= 4px（stub GDI 同路径 + 回退 5x7 路径）与 POST /v1/draw/measure', async () => {
  const token = 'measure-token-0123456789abcdef';
  const gdiStub = createGdiStubTextPair();
  const { native: baseNative, calls } = createDrawNativeStub();
  const native = {
    ...baseNative,
    measureDrawText: gdiStub.measureDrawText,
    renderDrawOverlay(hwnd, opts) {
      const pixels =
        typeof opts.renderPixels === 'function'
          ? opts.renderPixels(gdiStub.textRasterizer)
          : opts.pixels;
      calls.push({
        op: 'renderDrawOverlay',
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
        shapes: opts.shapes,
        pixels,
      });
      return true;
    },
  };

  const drawManager = createDrawManager({ native });
  const server = createDaemonServer({ token, drawManager });
  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. POST /v1/draw/measure 鉴权与参数校验
    const unauth = await fetch(`${baseUrl}/v1/draw/measure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(unauth.status, 401);

    const badReq = await fetch(`${baseUrl}/v1/draw/measure`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 123 }),
    });
    assert.equal(badReq.status, 400);

    const badFs = await fetch(`${baseUrl}/v1/draw/measure`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'ok', fontSize: 0 }),
    });
    assert.equal(badFs.status, 400);

    const emptyRes = await fetch(`${baseUrl}/v1/draw/measure`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '' }),
    });
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(await emptyRes.json(), { ok: true, width: 0, height: 0, fontSize: 18 });

    // 2. stub GDI 路径：多组中英文/多行/字号下，测宽与渲染像素宽差 <= 4px，且 draw 响应 texts 精确返回宽高
    const samples = [
      { text: 'Submit', fontSize: 18 },
      { text: '点击确认按钮', fontSize: 22 },
      { text: 'Flick 标注测试 123', fontSize: 16 },
      { text: 'Line 1\n第二行更长一点', fontSize: 24 },
    ];

    for (const s of samples) {
      const mRes = await fetch(`${baseUrl}/v1/draw/measure`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: s.text, fontSize: s.fontSize }),
      });
      assert.equal(mRes.status, 200);
      const measured = await mRes.json();
      assert.equal(measured.ok, true);
      assert.equal(measured.fontSize, s.fontSize);
      assert.ok(measured.width > 0 && measured.height > 0);

      const dRes = await fetch(`${baseUrl}/v1/draw`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: 'measure_cmp',
          shapes: [{ type: 'text', x: 100, y: 120, text: s.text, fontSize: s.fontSize }],
        }),
      });
      assert.equal(dRes.status, 200);
      const drawBody = await dRes.json();
      assert.equal(drawBody.texts.length, 1);
      assert.equal(drawBody.texts[0].type, 'text');
      assert.equal(drawBody.texts[0].index, 0);
      assert.equal(drawBody.texts[0].width, measured.width);
      assert.equal(drawBody.texts[0].height, measured.height);

      const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      const ink = measureRenderedInkBounds(lastRender.pixels, lastRender.width, lastRender.height);
      assert.ok(ink, '渲染文字像素不应为空');
      assert.ok(
        Math.abs(measured.width - ink.width) <= 4,
        `GDI stub 测宽(${measured.width})与渲染宽(${ink.width})差应 <= 4px`
      );
      assert.ok(
        Math.abs(measured.height - ink.height) <= 4,
        `GDI stub 测高(${measured.height})与渲染高(${ink.height})差应 <= 4px`
      );
    }

    // 3. 回退 5x7 路径（无 native.measureDrawText）：测宽与渲染像素宽差同样 <= 4px
    const fallbackSamples = [
      { text: 'HELLO', fontSize: 14 },
      { text: 'Click Here', fontSize: 18 },
      { text: '中文标注', fontSize: 20 },
      { text: 'RowA\nRowBBBBB', fontSize: 24 },
    ];
    for (const s of fallbackSamples) {
      const m = measureDrawText(s.text, s.fontSize);
      const fb = measureFallbackDrawText(s.text, s.fontSize);
      assert.equal(m.width, fb.width);
      assert.equal(m.height, fb.height);

      const norm = normalizeDrawShape({ type: 'text', x: 50, y: 60, text: s.text, fontSize: s.fontSize }, 0);
      const bounds = computeDrawBounds([norm]);
      let rasterDims = null;
      const bgra = buildDrawPixelsBGRA({
        bounds,
        shapes: [norm],
        onTextRasterized: (_shape, dims) => {
          rasterDims = dims;
        },
      });
      assert.ok(rasterDims);
      assert.equal(Math.abs(m.width - rasterDims.width), 0);
      assert.equal(Math.abs(m.height - rasterDims.height), 0);

      const lineCount = s.text.split(/\r?\n/).length;
      const expectedFormulaH = lineCount * (Math.ceil(s.fontSize * 1.4) + 4);
      assert.equal(m.height, expectedFormulaH);
      assert.equal(rasterDims.height, expectedFormulaH);

      const ink = measureRenderedInkBounds(bgra, bounds.width, bounds.height);
      assert.ok(ink);
      assert.ok(
        Math.abs(m.width - ink.width) <= 4,
        `fallback 测宽(${m.width})与渲染墨迹宽(${ink.width})差应 <= 4px (text="${s.text}")`
      );
      assert.ok(
        ink.height > 0 && ink.height <= m.height,
        `fallback 渲染墨迹高(${ink.height})应非空且落在公式测高(${m.height})内 (text="${s.text}")`
      );
    }
  } finally {
    drawManager.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('rect label 自适应模式：按测宽自动定框、框内画字且自适应框完整包含文字像素、日志不记原文', () => {
  const gdiStub = createGdiStubTextPair();
  const logs = [];
  const { native: baseNative, calls } = createDrawNativeStub();
  const native = {
    ...baseNative,
    measureDrawText: gdiStub.measureDrawText,
    renderDrawOverlay(hwnd, opts) {
      const pixels =
        typeof opts.renderPixels === 'function'
          ? opts.renderPixels(gdiStub.textRasterizer)
          : opts.pixels;
      calls.push({
        op: 'renderDrawOverlay',
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
        shapes: opts.shapes,
        pixels,
      });
      return true;
    },
  };

  const safety = new SafetyManager({ native, logSink: (e) => logs.push(e) });
  const drawManager = createDrawManager({ native, safety });

  try {
    // 1. 仅传 text + padding + fontSize（不传 width/height），深色填充自动选白色文字
    const labelText = '秘密按钮标签Secret';
    const padding = 10;
    const fontSize = 20;
    const expectedMeasure = gdiStub.measureDrawText({ text: labelText, fontSize });

    const res = drawManager.draw({
      id: 'label_solid',
      shapes: [
        {
          type: 'rect',
          x: 200,
          y: 150,
          text: labelText,
          padding,
          fontSize,
          fill: '#2563eb',
        },
      ],
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.texts.length, 1);
    const t0 = res.body.texts[0];
    assert.equal(t0.type, 'rect');
    assert.equal(t0.width, expectedMeasure.width);
    assert.equal(t0.height, expectedMeasure.height);
    assert.deepEqual(t0.rect, {
      x: 200,
      y: 150,
      width: expectedMeasure.width + padding * 2,
      height: expectedMeasure.height + padding * 2,
    });
    assert.equal(t0.x, 200 + padding);
    assert.equal(t0.y, 150 + padding);

    // 验证文字严格落在自适应框内部
    assert.ok(t0.x >= t0.rect.x + padding);
    assert.ok(t0.y >= t0.rect.y + padding);
    assert.ok(t0.x + t0.width <= t0.rect.x + t0.rect.width - padding);
    assert.ok(t0.y + t0.height <= t0.rect.y + t0.rect.height - padding);

    // 像素级校验：无描边实心填充框内同时存在背景蓝色与白色文字像素，且框外零像素泄漏
    const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
    const rx0 = t0.rect.x - lastRender.x;
    const ry0 = t0.rect.y - lastRender.y;
    const rx1 = rx0 + t0.rect.width;
    const ry1 = ry0 + t0.rect.height;

    let whiteTextPixelsInside = 0;
    let blueBgPixelsInside = 0;
    let leakedPixelsOutside = 0;
    for (let y = 0; y < lastRender.height; y++) {
      for (let x = 0; x < lastRender.width; x++) {
        const px = readPixelBGRA(lastRender.pixels, lastRender.width, x, y);
        const insideRect = x >= rx0 && x < rx1 && y >= ry0 && y < ry1;
        if (!insideRect) {
          if (px.a > 0) leakedPixelsOutside++;
        } else {
          const insideTextArea =
            x >= t0.x - lastRender.x &&
            x < t0.x + t0.width - lastRender.x &&
            y >= t0.y - lastRender.y &&
            y < t0.y + t0.height - lastRender.y;
          if (insideTextArea && px.r > 200 && px.g > 200 && px.b > 200) {
            whiteTextPixelsInside++;
          } else if (px.b > px.r + 50) {
            blueBgPixelsInside++;
          }
        }
      }
    }
    assert.equal(leakedPixelsOutside, 0, '自适应无描边 label 框外部不应有任何像素泄漏');
    assert.ok(whiteTextPixelsInside > 50, `框内应绘制白色文字像素（实际 ${whiteTextPixelsInside}）`);
    assert.ok(blueBgPixelsInside > 50, `框内 padding 区应保留蓝色底色像素（实际 ${blueBgPixelsInside}）`);

    // 审计日志绝不含 label 原文，只记 textLength
    const allLogs = JSON.stringify(logs);
    assert.equal(allLogs.includes('秘密按钮'), false);
    assert.equal(allLogs.includes('Secret'), false);
    assert.equal(logs[0].shapes[0].textLength, labelText.length);

    // 2. 空心描边 label 框（回退 5x7 路径）与对象 padding { x, y } + 默认 padding
    const hollowLabel = normalizeDrawShape(
      {
        type: 'rect',
        x: 80,
        y: 90,
        text: 'OK',
        padding: { x: 12, y: 6 },
        fontSize: 16,
        stroke: '#ef4444',
      },
      0
    );
    const fbOk = measureFallbackDrawText('OK', 16);
    assert.equal(hollowLabel.width, fbOk.width + 24);
    assert.equal(hollowLabel.height, fbOk.height + 12);
    assert.equal(hollowLabel.textX, 80 + 12);
    assert.equal(hollowLabel.textY, 90 + 6);

    const bounds = computeDrawBounds([hollowLabel]);
    const bgra = buildDrawPixelsBGRA({ bounds, shapes: [hollowLabel] });
    // 验证空心框内部文字区存在红色文字像素
    let redTextInside = 0;
    for (let y = hollowLabel.textY - bounds.y; y < hollowLabel.textY + fbOk.height - bounds.y; y++) {
      for (let x = hollowLabel.textX - bounds.x; x < hollowLabel.textX + fbOk.width - bounds.x; x++) {
        const px = readPixelBGRA(bgra, bounds.width, x, y);
        if (px.a > 0 && px.r > px.b) redTextInside++;
      }
    }
    assert.ok(redTextInside > 20, `空心自适应框内应有红色文字像素（实际 ${redTextInside}）`);

    // 3. 缺省 padding 使用默认值，显式较大 width/height 时居中包含文字，显式较小 width 自动扩框
    const defPad = normalizeDrawShape({ type: 'rect', x: 10, y: 10, text: 'Hi' }, 0);
    const fbHi = measureFallbackDrawText('Hi', 18);
    assert.equal(defPad.width, fbHi.width + DEFAULT_RECT_LABEL_PADDING * 2);
    assert.equal(defPad.height, fbHi.height + DEFAULT_RECT_LABEL_PADDING * 2);

    const expanded = normalizeDrawShape(
      { type: 'rect', x: 10, y: 10, width: 20, height: 10, text: 'Longer Label Text', padding: 6 },
      0
    );
    const fbLong = measureFallbackDrawText('Longer Label Text', 18);
    assert.equal(expanded.width, fbLong.width + 12);
    assert.equal(expanded.height, fbLong.height + 12);

    const wider = normalizeDrawShape(
      { type: 'rect', x: 10, y: 10, width: 300, height: 80, text: 'Hi', padding: 6 },
      0
    );
    assert.equal(wider.width, 300);
    assert.equal(wider.height, 80);
    assert.ok(wider.textX > 10 + 6 && wider.textX + fbHi.width < 310 - 6);

    // 4. 非法 label 参数校验
    assert.throws(
      () => normalizeDrawShape({ type: 'rect', x: 10, y: 10, text: '' }, 0),
      DrawValidationError
    );
    assert.throws(
      () => normalizeDrawShape({ type: 'rect', x: 10, y: 10, text: 'ok', padding: -2 }, 0),
      DrawValidationError
    );
  } finally {
    drawManager.dispose();
  }
});

test('path 铅笔原语：点列渲染像素、圆头圆角连接、抗锯齿、半透明无重叠发暗与单条计1图形', () => {
  // 1. L 形折线（smooth:false），验证圆头、圆角连接、抗锯齿与半透明节点无叠加发暗
  const semiRed = 'rgba(239, 68, 68, 0.5)';
  const pathShape = normalizeDrawShape(
    {
      type: 'path',
      points: [
        { x: 50, y: 100 },
        { x: 150, y: 100 },
        { x: 150, y: 200 },
      ],
      strokeWidth: 10,
      color: semiRed,
      smooth: false,
    },
    0
  );
  const bounds = computeDrawBounds([pathShape]);
  assert.ok(bounds && bounds.width > 100 && bounds.height > 100);

  const bgra = buildDrawPixelsBGRA({ bounds, shapes: [pathShape] });
  const { count } = countNonEmptyPixels(bgra, bounds.width, bounds.height);
  assert.ok(count > 1500, `path 非空像素应充足（实际 ${count}）`);

  const pxAt = (sx, sy) => readPixelBGRA(bgra, bounds.width, sx - bounds.x, sy - bounds.y);

  // 圆头：起点 (50,100) 左侧半径内 (47,100) 有像素，但方头才有的外斜角 (45,95) 应透明
  assert.ok(pxAt(47, 100).a > 50, '起点左侧圆头内应有像素');
  assert.equal(pxAt(45, 95).a, 0, '圆头外斜角 (45,95) 应透明（非方头）');

  // 圆角连接：拐角 (150,100) 半径内 (153,97) 有像素，尖角 miter 外斜角 (155,95) 应透明
  assert.ok(pxAt(153, 97).a > 0, '拐角圆角连接处 (153,97) 应有像素');
  assert.equal(pxAt(155, 95).a, 0, '拐角尖角外侧 (155,95) 应透明（非尖角 miter）');

  // 抗锯齿：圆头与圆角连接弧边及斜向路径均存在 0 < a < 128 的半覆盖过渡像素
  const aaSampleAlphas = [];
  for (let sy = 94; sy <= 106; sy++) {
    for (let sx = 44; sx <= 52; sx++) {
      aaSampleAlphas.push(pxAt(sx, sy).a);
    }
  }
  const hasAntiAliasedEdge = aaSampleAlphas.some((a) => a > 0 && a < 120);
  assert.ok(hasAntiAliasedEdge, `圆头/曲线边缘应存在抗锯齿过渡像素，实测采样: ${aaSampleAlphas.join(',')}`);

  // 半透明无节点重叠发暗：拐角 (150,100) 的 alpha 与线段中点 (100,100) 一致（~128，绝非 ~192）
  const midPx = pxAt(100, 100);
  const cornerPx = pxAt(150, 100);
  assert.equal(midPx.a, 128, `线段中心 alpha 应为 128，实际 ${midPx.a}`);
  assert.equal(cornerPx.a, 128, `拐角节点 alpha 应为 128（无双倍叠加发暗），实际 ${cornerPx.a}`);

  // 2. 单点路径渲染为圆点；加粗后像素显著增加
  const dotPath = normalizeDrawShape(
    { type: 'path', points: [{ x: 80, y: 80 }], strokeWidth: 8, color: '#2563eb' },
    0
  );
  const dotBounds = computeDrawBounds([dotPath]);
  const dotBgra = buildDrawPixelsBGRA({ bounds: dotBounds, shapes: [dotPath] });
  const dotCount = countNonEmptyPixels(dotBgra, dotBounds.width, dotBounds.height).count;
  assert.ok(dotCount > 30, `单点 path 应渲染圆点（实际 ${dotCount} 像素）`);

  const thinPath = normalizeDrawShape(
    { type: 'path', points: [{ x: 10, y: 10 }, { x: 110, y: 10 }], strokeWidth: 2 },
    0
  );
  const thickPath = normalizeDrawShape(
    { type: 'path', points: [{ x: 10, y: 10 }, { x: 110, y: 10 }], strokeWidth: 10 },
    0
  );
  const thinB = computeDrawBounds([thinPath]);
  const thickB = computeDrawBounds([thickPath]);
  const thinC = countNonEmptyPixels(buildDrawPixelsBGRA({ bounds: thinB, shapes: [thinPath] }), thinB.width, thinB.height).count;
  const thickC = countNonEmptyPixels(buildDrawPixelsBGRA({ bounds: thickB, shapes: [thickPath] }), thickB.width, thickB.height).count;
  assert.ok(thickC > thinC * 2.5, `path 加粗后像素数应显著增加 (${thickC} vs ${thinC})`);

  // 3. 单条 path 算 1 个图形，单组 100 图形上限不变
  const hundredPaths = Array.from({ length: MAX_SHAPES_PER_GROUP }, (_, i) => ({
    type: 'path',
    points: [
      { x: i * 5, y: 10 },
      { x: i * 5 + 20, y: 40 },
    ],
  }));
  const valid100 = validateDrawRequest({ shapes: hundredPaths });
  assert.equal(valid100.shapes.length, MAX_SHAPES_PER_GROUP);
  assert.throws(
    () =>
      validateDrawRequest({
        shapes: [...hundredPaths, { type: 'path', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }],
      }),
    DrawValidationError
  );
});

test('path 平滑曲线：默认 Catmull-Rom 拟合平滑弯曲，smooth:false 绘制原始折线', () => {
  const controlPts = [
    { x: 50, y: 150 },
    { x: 150, y: 50 },
    { x: 250, y: 150 },
  ];

  // 纯函数校验 Catmull-Rom 采样加密并经过所有控制点
  const fitted = fitCatmullRomPath(controlPts);
  assert.ok(fitted.length > controlPts.length * 4, `Catmull-Rom 应显著加密点列（实际 ${fitted.length} 点）`);
  assert.deepEqual(fitted[0], controlPts[0]);
  assert.deepEqual(fitted[fitted.length - 1], controlPts[2]);
  assert.ok(
    fitted.some((p) => Math.abs(p.x - 150) < 1e-6 && Math.abs(p.y - 50) < 1e-6),
    'Catmull-Rom 曲线应穿过中间控制点 (150,50)'
  );
  // x ≈ 100 处曲线应弯向顶点上方（y 明显小于直弦中点 y=100）
  const nearMid = fitted.reduce((best, p) =>
    Math.abs(p.x - 100) < Math.abs(best.x - 100) ? p : best
  );
  assert.ok(
    nearMid.y < 92,
    `Catmull-Rom 在 x≈100 处应明显高于直弦 y=100（实际 (${nearMid.x.toFixed(1)}, ${nearMid.y.toFixed(1)})）`
  );

  // 对比渲染结果：smooth:true（默认） vs smooth:false
  const smoothShape = normalizeDrawShape(
    { type: 'path', points: controlPts, strokeWidth: 4, color: '#2563eb' },
    0
  );
  const rawShape = normalizeDrawShape(
    { type: 'path', points: controlPts, strokeWidth: 4, color: '#2563eb', smooth: false },
    0
  );
  assert.equal(smoothShape.smooth, true);
  assert.equal(rawShape.smooth, false);

  const bounds = computeDrawBounds([smoothShape, rawShape]);
  const smoothBuf = buildDrawPixelsBGRA({ bounds, shapes: [smoothShape] });
  const rawBuf = buildDrawPixelsBGRA({ bounds, shapes: [rawShape] });
  countNonEmptyPixels(smoothBuf, bounds.width, bounds.height);
  countNonEmptyPixels(rawBuf, bounds.width, bounds.height);

  const pxSmooth = (sx, sy) => readPixelBGRA(smoothBuf, bounds.width, sx - bounds.x, sy - bounds.y);
  const pxRaw = (sx, sy) => readPixelBGRA(rawBuf, bounds.width, sx - bounds.x, sy - bounds.y);

  // 两者都穿过 3 个控制点
  for (const pt of controlPts) {
    assert.ok(pxSmooth(pt.x, pt.y).a > 150, `smooth 曲线应穿过控制点 (${pt.x},${pt.y})`);
    assert.ok(pxRaw(pt.x, pt.y).a > 150, `折线应穿过控制点 (${pt.x},${pt.y})`);
  }

  // 直弦中点 (100,100)：折线命中，平滑曲线绕开
  assert.ok(pxRaw(100, 100).a > 150, 'smooth:false 应在直弦中点 (100,100) 有像素');
  assert.equal(pxSmooth(100, 100).a, 0, 'smooth:true 曲线应偏离直弦中点 (100,100)');

  // 曲线肩部 (100,88)：平滑曲线命中，折线透明
  assert.ok(pxSmooth(100, 88).a > 150, 'smooth:true 应在平滑弧线点 (100,88) 有像素');
  assert.equal(pxRaw(100, 88).a, 0, 'smooth:false 不应在弧线外侧 (100,88) 有像素');
});

test('path 点数上限与参数校验：支持数百点及上限 2000 点，超限/空点/非法参数抛错，日志只记点数', () => {
  // 1. 支持数百点（500 点正弦波路径）并正常渲染
  const pts500 = Array.from({ length: 500 }, (_, i) => ({
    x: 40 + i * 1.2,
    y: 200 + Math.sin(i * 0.08) * 40,
  }));
  const req500 = validateDrawRequest({
    shapes: [{ type: 'path', points: pts500, strokeWidth: 3, color: '#22c55e' }],
  });
  assert.equal(req500.shapes.length, 1);
  const b500 = computeDrawBounds(req500.shapes);
  const buf500 = buildDrawPixelsBGRA({ bounds: b500, shapes: req500.shapes });
  const { count: count500 } = countNonEmptyPixels(buf500, b500.width, b500.height);
  assert.ok(count500 > 1000, `500 点路径应渲染充足像素（实际 ${count500}）`);

  // 2. 边界值：恰好 MAX_PATH_POINTS (2000) 点允许通过并可渲染
  const ptsMax = Array.from({ length: MAX_PATH_POINTS }, (_, i) => ({
    x: 20 + (i % 400),
    y: 20 + Math.floor(i / 400) * 15,
  }));
  const normMax = normalizeDrawShape({ type: 'path', points: ptsMax, strokeWidth: 2 }, 0);
  assert.equal(normMax.points.length, MAX_PATH_POINTS);
  const bMax = computeDrawBounds([normMax]);
  const bufMax = buildDrawPixelsBGRA({ bounds: bMax, shapes: [normMax] });
  assert.ok(countNonEmptyPixels(bufMax, bMax.width, bMax.height).count > 500);

  // 3. 超限：2001 点抛出 DrawValidationError
  const ptsOver = [...ptsMax, { x: 500, y: 500 }];
  assert.throws(
    () => normalizeDrawShape({ type: 'path', points: ptsOver }, 0),
    (err) => err instanceof DrawValidationError && /上限/.test(err.message)
  );

  // 4. 其他非法参数
  assert.throws(() => normalizeDrawShape({ type: 'path', points: [] }, 0), DrawValidationError);
  assert.throws(() => normalizeDrawShape({ type: 'path', points: 'bad' }, 0), DrawValidationError);
  assert.throws(
    () => normalizeDrawShape({ type: 'path', points: [{ x: 10, y: NaN }] }, 0),
    DrawValidationError
  );
  assert.throws(
    () => normalizeDrawShape({ type: 'path', points: [[10, 20]] }, 0),
    DrawValidationError
  );
  assert.throws(
    () => normalizeDrawShape({ type: 'path', points: [{ x: 0, y: 0 }], smooth: 'yes' }, 0),
    DrawValidationError
  );
  assert.throws(
    () => normalizeDrawShape({ type: 'path', points: [{ x: 0, y: 0 }], animateMs: -10 }, 0),
    DrawValidationError
  );
  assert.throws(
    () =>
      validateDrawRequest({
        animateMs: -5,
        shapes: [{ type: 'path', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }],
      }),
    DrawValidationError
  );

  // 5. animateMs 上限钳位与日志摘要不倾倒全部点列
  const clampedAnim = validateDrawRequest({
    animateMs: 999_999,
    shapes: [{ type: 'path', points: pts500 }],
  });
  assert.equal(clampedAnim.animateMs, MAX_DRAW_ANIMATE_MS);
  const summary = summarizeDrawShape(clampedAnim.shapes[0]);
  assert.deepEqual(summary, {
    type: 'path',
    pointCount: 500,
    smooth: true,
    startX: pts500[0].x,
    startY: pts500[0].y,
    endX: pts500[499].x,
    endY: pts500[499].y,
    animateMs: MAX_DRAW_ANIMATE_MS,
  });
  assert.equal('points' in summary, false);
});

test('path 逐帧动画（animateMs）：约 30fps 帧递增、TTL 从动画完成后起算、退让与急停立即清除', async () => {
  // 1. 纯函数 slicePathByProgress 精度验证
  const linePts = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ];
  const cum = new Float64Array([0, 100, 200]);
  assert.deepEqual(slicePathByProgress(linePts, cum, 200, 0), [{ x: 0, y: 0 }]);
  assert.deepEqual(slicePathByProgress(linePts, cum, 200, 0.25), [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
  ]);
  assert.deepEqual(slicePathByProgress(linePts, cum, 200, 0.75), [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
  ]);
  assert.deepEqual(slicePathByProgress(linePts, cum, 200, 1), linePts);

  // 2. fake timer 精确验证 30fps 逐帧递增与 TTL 从动画完成后起算
  const timers = createFakeTimers();
  let now = 1_700_000_000_000;
  const { native, calls } = createDrawNativeStub();
  const drawManager = createDrawManager({
    native,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    nowFn: () => now,
  });

  try {
    const res = drawManager.draw({
      id: 'anim_stroke',
      ttlMs: 3000,
      shapes: [
        {
          type: 'path',
          points: [
            { x: 100, y: 100 },
            { x: 250, y: 100 },
            { x: 400, y: 100 },
          ],
          strokeWidth: 6,
          color: '#2563eb',
          animateMs: 200,
        },
      ],
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.animateMs, 200);
    assert.equal(res.body.ttlMs, 3000);
    assert.equal(res.body.expiresAt, new Date(now + 200 + 3000).toISOString());
    assert.equal(drawManager.getActiveGroups()[0].animating, true);

    // 逐帧推进动画定时器直到进入 TTL 阶段
    const scheduledDelays = [];
    let guard = 0;
    while (drawManager.getActiveGroups()[0]?.animating && guard++ < 50) {
      const nextTask = timers.tasks.values().next().value;
      assert.ok(nextTask, '动画进行中应存在下一帧定时器');
      scheduledDelays.push(nextTask.delay);
      now += nextTask.delay;
      timers.fireById(nextTask.id);
    }

    // 约 30fps（每帧约 33ms）
    assert.ok(scheduledDelays.length >= 5, `200ms @ 30fps 应调度至少 5 帧（实际 ${scheduledDelays.length}）`);
    assert.equal(scheduledDelays[0], DRAW_ANIMATE_FRAME_MS);

    // 验证每帧像素数严格单调递增、包围盒稳定不抖动
    const renders = calls.filter((c) => c.op === 'renderDrawOverlay');
    assert.equal(renders.length, scheduledDelays.length + 1);
    const frameCounts = renders.map(
      (r) => countNonEmptyPixels(r.pixels, r.width, r.height).count
    );
    for (let i = 1; i < frameCounts.length; i++) {
      assert.ok(
        frameCounts[i] > frameCounts[i - 1],
        `第 ${i} 帧像素(${frameCounts[i]})应严格大于第 ${i - 1} 帧(${frameCounts[i - 1]})`
      );
      assert.equal(renders[i].width, renders[0].width, '动画期间 overlay 宽度应稳定');
      assert.equal(renders[i].height, renders[0].height, '动画期间 overlay 高度应稳定');
    }

    // 动画完成后组仍存活，且此时才启动 ttlMs=3000 定时器
    assert.equal(drawManager.activeCount(), 1);
    assert.equal(drawManager.getActiveGroups()[0].animating, false);
    assert.equal(timers.pendingCount(), 1);
    const ttlTask = timers.tasks.values().next().value;
    assert.equal(ttlTask.delay, 3000, 'TTL 定时器应在动画完成后按完整 ttlMs 启动');

    // TTL 到期后彻底清除并隐藏窗口
    timers.fireById(ttlTask.id);
    assert.equal(drawManager.activeCount(), 0);
  } finally {
    drawManager.dispose();
  }

  // 3. 动画进行中退让（yielding）与 Esc 急停（stopped）立即清除并终止后续动画帧
  let tick = 50000;
  let lastInput = 1000;
  let escPressed = false;
  const timers2 = createFakeTimers();
  let now2 = 1_700_000_100_000;
  const { native: uiNative, calls: calls2 } = createDrawNativeStub();
  const native2 = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
    isKeyDown: (vk) => vk === VK_ESCAPE && escPressed,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escPressed;
      escPressed = false;
      return hit;
    },
  };
  const indicator = createIndicator({
    native: native2,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers2.setTimeoutFn,
    clearTimeoutFn: timers2.clearTimeoutFn,
  });
  const safety = new SafetyManager({
    native: native2,
    indicator,
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });
  const dm2 = createDrawManager({
    native: native2,
    indicator,
    safety,
    setTimeoutFn: timers2.setTimeoutFn,
    clearTimeoutFn: timers2.clearTimeoutFn,
    nowFn: () => now2,
  });

  try {
    // 3a. 动画期间退让立即清除
    dm2.draw({
      id: 'anim_yield',
      ttlMs: 5000,
      animateMs: 500,
      shapes: [
        {
          type: 'path',
          points: [
            { x: 50, y: 50 },
            { x: 350, y: 250 },
          ],
          strokeWidth: 4,
        },
      ],
    });
    assert.equal(dm2.activeCount(), 1);
    assert.equal(dm2.getActiveGroups()[0].animating, true);

    // 先推进一帧
    const animTask = Array.from(timers2.tasks.values()).find((t) => t.delay <= DRAW_ANIMATE_FRAME_MS);
    assert.ok(animTask);
    now2 += animTask.delay;
    timers2.fireById(animTask.id);
    assert.equal(dm2.getActiveGroups()[0].animating, true);

    const drawRenderCall = calls2.find((c) => c.op === 'renderDrawOverlay');
    assert.ok(drawRenderCall);
    const drawHwnd = drawRenderCall.hwnd;
    const rendersBeforeYield = calls2.filter((c) => c.op === 'renderDrawOverlay').length;
    const drawHidesBeforeYield = calls2.filter(
      (c) => c.op === 'hideOverlayWindow' && c.hwnd === drawHwnd
    ).length;

    // 模拟用户手动输入触发退让
    tick = 52000;
    lastInput = 51980;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    assert.equal(dm2.activeCount(), 0, '动画期间退让必须立即清除标注');
    assert.equal(
      calls2.filter((c) => c.op === 'hideOverlayWindow' && c.hwnd === drawHwnd).length,
      drawHidesBeforeYield + 1,
      '退让时必须立即隐藏 draw overlay'
    );
    // 确认无残留动画定时器（剩余定时任务均非 33ms 动画帧）
    assert.equal(
      Array.from(timers2.tasks.values()).some((t) => t.delay <= DRAW_ANIMATE_FRAME_MS),
      false,
      '退让后不得残留任何动画帧定时器'
    );
    assert.equal(calls2.filter((c) => c.op === 'renderDrawOverlay').length, rendersBeforeYield);

    // 3b. 动画期间 Esc 急停立即清除
    tick = 56000; // 用户空闲后重新绘制
    dm2.draw({
      id: 'anim_esc',
      ttlMs: 5000,
      shapes: [
        {
          type: 'path',
          points: [
            { x: 100, y: 100 },
            { x: 300, y: 300 },
          ],
          animateMs: 500,
        },
      ],
    });
    assert.equal(dm2.activeCount(), 1);
    assert.equal(dm2.getActiveGroups()[0].animating, true);

    escPressed = true;
    lastInput = tick;
    assert.equal(safety.checkEmergencyStop(), true);
    assert.equal(dm2.activeCount(), 0, '动画期间 Esc 急停必须立即清除标注');
    assert.equal(
      Array.from(timers2.tasks.values()).some((t) => t.delay <= DRAW_ANIMATE_FRAME_MS),
      false,
      '急停后不得残留任何动画帧定时器'
    );
  } finally {
    dm2.dispose();
    indicator.dispose();
  }

  // 4. 真实短动画端到端：逐帧增长并在 animateMs + ttlMs 后消失
  const { native: realNative, calls: realCalls } = createDrawNativeStub();
  const realDm = createDrawManager({ native: realNative });
  try {
    realDm.draw({
      id: 'real_anim',
      ttlMs: 60,
      shapes: [
        {
          type: 'path',
          points: [
            { x: 20, y: 20 },
            { x: 220, y: 20 },
          ],
          strokeWidth: 4,
          animateMs: 110,
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 240));
    const realRenders = realCalls.filter((c) => c.op === 'renderDrawOverlay');
    assert.ok(realRenders.length >= 3, `真实 110ms 动画应渲染多帧（实际 ${realRenders.length}）`);
    const firstPx = countNonEmptyPixels(
      realRenders[0].pixels,
      realRenders[0].width,
      realRenders[0].height
    ).count;
    const lastPx = countNonEmptyPixels(
      realRenders[realRenders.length - 1].pixels,
      realRenders[realRenders.length - 1].width,
      realRenders[realRenders.length - 1].height
    ).count;
    assert.ok(lastPx > firstPx * 3, `末帧像素(${lastPx})应远大于首帧(${firstPx})`);
    assert.equal(realDm.activeCount(), 0, 'animateMs + ttlMs 后应自动消失');
  } finally {
    realDm.dispose();
  }
});

test('persist=true：不随 TTL 消失（含动画完成不消失与参数校验）', async () => {
  assert.equal(DEFAULT_PERSIST_PROMPT_TIMEOUT_MS, 15000);
  assert.equal(
    DEFAULT_DRAW_SAVES_DIR,
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'saves')
  );
  assert.equal(PERSIST_PROMPT_TITLE, '保留这幅标注？');
  assert.deepEqual(
    PERSIST_PROMPT_ACTIONS.map((a) => `${a.id}:${a.label}`),
    ['save:保存', 'keep:保留在桌面', 'discard:丢弃']
  );

  // 非布尔 persist 校验报错
  assert.throws(
    () =>
      validateDrawRequest({
        persist: 'true',
        shapes: [{ type: 'rect', x: 10, y: 10, width: 20, height: 20 }],
      }),
    DrawValidationError
  );

  // 1. fake timers：persist=true 即使传短 ttlMs 也不安排过期定时器
  const timers = createFakeTimers();
  const { native } = createDrawNativeStub();
  let now = 1_766_741_000_000;
  const dm = createDrawManager({
    native,
    promptPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    nowFn: () => now,
  });

  try {
    const res = dm.draw({
      id: 'persist_1',
      persist: true,
      ttlMs: 100,
      shapes: [{ type: 'rect', x: 100, y: 100, width: 120, height: 60 }],
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.persist, true);
    assert.equal(res.body.ttlMs, null);
    assert.equal(res.body.expiresAt, null);
    assert.equal(timers.pendingCount(), 0, 'persist=true 不应注册 TTL 定时器');

    // 同时画一条普通标注（ttlMs=500），普通标注过期后 persist 仍保留
    dm.draw({
      id: 'normal_1',
      ttlMs: 500,
      shapes: [{ type: 'circle', cx: 300, cy: 200, r: 20 }],
    });
    assert.equal(dm.activeCount(), 2);
    assert.equal(timers.pendingCount(), 1);
    assert.equal(timers.fireOldest(), true);
    assert.equal(dm.activeCount(), 1);
    assert.equal(dm.getActiveGroups()[0].id, 'persist_1');
    assert.equal(dm.getActiveGroups()[0].persist, true);

    // persist + animateMs：动画播完后不启动 TTL 定时器，持续保留
    dm.draw({
      id: 'persist_anim',
      persist: true,
      ttlMs: 200,
      shapes: [
        {
          type: 'path',
          points: [
            { x: 50, y: 50 },
            { x: 200, y: 120 },
          ],
          animateMs: 90,
        },
      ],
    });
    assert.equal(dm.getActiveGroups().find((g) => g.id === 'persist_anim').animating, true);
    let safetySteps = 20;
    while (timers.pendingCount() > 0 && safetySteps-- > 0) {
      const next = timers.tasks.values().next().value;
      now += next.delay;
      timers.fireById(next.id);
    }
    const animGroup = dm.getActiveGroups().find((g) => g.id === 'persist_anim');
    assert.ok(animGroup, 'persist 动画播完后仍应保留在桌面');
    assert.equal(animGroup.animating, false);
    assert.equal(timers.pendingCount(), 0, 'persist 动画完成后不得注册 TTL 定时器');
  } finally {
    dm.dispose();
  }

  // 2. 真实定时器短等待：普通标注消失，persist 标注持续存在
  const { native: realNative } = createDrawNativeStub();
  const realDm = createDrawManager({
    native: realNative,
    promptPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
  });
  try {
    realDm.draw({
      id: 'real_persist',
      persist: true,
      ttlMs: 30,
      shapes: [{ type: 'rect', x: 20, y: 20, width: 50, height: 50 }],
    });
    realDm.draw({
      id: 'real_normal',
      ttlMs: 30,
      shapes: [{ type: 'rect', x: 100, y: 20, width: 50, height: 50 }],
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(
      realDm.getActiveGroups().map((g) => g.id),
      ['real_persist']
    );
  } finally {
    realDm.dispose();
  }
});

test('persist 介入弹卡（非 click-through、不抢焦点）、普通标注退让全隐与三按钮动作（保存/保留在桌面/丢弃）', async () => {
  // 校验可交互窗口样式：分层 + 置顶 + 工具窗 + 不抢焦点，且严格不含 WS_EX.TRANSPARENT（非 click-through）
  assert.equal(
    INTERACTIVE_OVERLAY_EX_STYLE,
    WS_EX.LAYERED | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE
  );
  assert.equal((INTERACTIVE_OVERLAY_EX_STYLE & WS_EX.TRANSPARENT) === 0, true);
  assert.equal((INTERACTIVE_OVERLAY_EX_STYLE & WS_EX.NOACTIVATE) !== 0, true);

  // 纯函数布局与按钮命中测试
  const testLayout = computePersistPromptLayout({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(testLayout.title, '保留这幅标注？');
  assert.equal(testLayout.exStyle, INTERACTIVE_OVERLAY_EX_STYLE);
  assert.equal(testLayout.x + testLayout.width, 1920 - 16);
  assert.equal(testLayout.y + testLayout.height, 1040 - 16);
  assert.equal(testLayout.buttons.length, 3);
  for (const b of testLayout.buttons) {
    assert.equal(
      hitTestPersistPromptButton(testLayout, b.x + Math.floor(b.width / 2), b.y + Math.floor(b.height / 2))?.id,
      b.id
    );
  }
  assert.equal(hitTestPersistPromptButton(testLayout, 2, 2), null);

  const tmpSavesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flick-draw-saves-'));
  const token = 'persist-e2e-token-0123456789abcdef';
  const logs = [];
  let tick = 50000;
  let lastInput = 1000;
  let now = Date.UTC(2026, 11, 26, 9, 30, 45, 123);
  const timers = createFakeTimers();

  const { native: uiNative, calls } = createDrawNativeStub();
  const native = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const safety = new SafetyManager({
    native,
    indicator,
    logSink: (entry) => logs.push(entry),
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });
  const drawManager = createDrawManager({
    native,
    indicator,
    safety,
    savesDir: tmpSavesDir,
    promptTimeoutMs: 15000,
    promptPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    nowFn: () => now,
  });
  const server = createDaemonServer({ token, safety, drawManager, indicator });
  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-Flick-Controller': 'muse',
  };

  try {
    // 1. 同时画普通标注与 persist 标注
    const secretLabel = '解题步骤秘密内容XYZ';
    drawManager.draw({
      id: 'ephemeral_1',
      ttlMs: 10000,
      shapes: [{ type: 'rect', x: 50, y: 50, width: 80, height: 40 }],
    });
    drawManager.draw({
      id: 'keep_me_1',
      persist: true,
      color: '#ef4444',
      strokeWidth: 4,
      shapes: [
        { type: 'rect', x: 200, y: 180, width: 220, height: 110, fill: 'rgba(239,68,68,0.2)' },
        { type: 'text', x: 210, y: 150, text: secretLabel, fontSize: 18 },
      ],
    });
    assert.equal(drawManager.activeCount(), 2);

    // 2. 用户介入退让 -> 普通标注被清，persist 标注保留，右下角弹可点击提示卡
    tick = 52000;
    lastInput = 51950;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    assert.deepEqual(
      drawManager.getActiveGroups().map((g) => g.id),
      ['keep_me_1'],
      '退让时普通标注必须清除，persist 标注必须保留'
    );

    const promptState = drawManager.getPersistPromptState();
    assert.equal(promptState.visible, true, '有 persist 标注时介入必须弹出提示卡');
    assert.equal(promptState.timerActive, true, '提示卡必须启动 15 秒超时计时器');
    assert.equal(promptState.timeoutMs, 15000);
    assert.equal(promptState.layout.title, '保留这幅标注？');

    // 验证提示卡窗口创建为非 click-through、不抢焦点
    const promptCreate = calls.find(
      (c) => c.op === 'createOverlayWindow' && c.opts.exStyle === INTERACTIVE_OVERLAY_EX_STYLE
    );
    assert.ok(promptCreate, '提示卡必须使用 INTERACTIVE_OVERLAY_EX_STYLE 创建');
    assert.equal(promptCreate.opts.clickable, true);
    const promptRender = calls.filter((c) => c.op === 'renderPersistPromptOverlay').slice(-1)[0];
    assert.ok(promptRender);
    assert.equal(typeof promptRender.opts.onClick, 'function');

    // 3. 按钮二：[保留在桌面] -> 隐藏提示卡、继续显示标注、当前仍忙时不重复弹，空闲后下次介入再问
    const keepBtn = promptState.layout.buttons.find((b) => b.id === 'keep');
    promptRender.opts.onClick({
      x: keepBtn.x + 10,
      y: keepBtn.y + 10,
    });
    assert.equal(drawManager.getPersistPromptState().visible, false);
    assert.equal(drawManager.getPersistPromptState().timerActive, false);
    assert.equal(drawManager.activeCount(), 1, '保留在桌面必须继续保留 persist 标注');
    assert.equal(drawManager.getPersistPromptState().rearmState, 'wait_idle');

    // 用户仍在操作中 -> 不应立刻重复弹窗
    tick = 52400;
    lastInput = 52350;
    assert.equal(drawManager.pollPersistInterventionNow(), false);
    assert.equal(drawManager.getPersistPromptState().visible, false);

    // 用户停手达到空闲阈值 -> 进入 wait_busy，不弹窗
    tick = 55000; // idleMs = 2650 >= 1500
    assert.equal(drawManager.pollPersistInterventionNow(), false);
    assert.equal(drawManager.getPersistPromptState().rearmState, 'wait_busy');
    assert.equal(drawManager.getPersistPromptState().visible, false);

    // 下次用户再次介入 -> 再次弹出提示卡！
    tick = 57000;
    lastInput = 56960;
    assert.equal(drawManager.pollPersistInterventionNow(), true);
    assert.equal(drawManager.getPersistPromptState().visible, true, '保留在桌面后下次介入必须再问');

    // 4. 按钮一：[保存] -> 先藏提示卡再裁剪截屏存 PNG + 可回放 shapes JSON，并清桌面
    const promptRender2 = calls.filter((c) => c.op === 'renderPersistPromptOverlay').slice(-1)[0];
    const saveBtn = drawManager.getPersistPromptState().layout.buttons.find((b) => b.id === 'save');
    const callsIdxBeforeSave = calls.length;
    promptRender2.opts.onClick({
      x: saveBtn.x + 10,
      y: saveBtn.y + 10,
    });

    assert.equal(drawManager.getPersistPromptState().visible, false);
    assert.equal(drawManager.activeCount(), 0, '点击[保存]后保存成功应清除桌面标注');

    // 校验隐藏提示卡发生在 captureBitmapBGRA 之前
    const saveOps = calls.slice(callsIdxBeforeSave);
    const hidePromptIdx = saveOps.findIndex(
      (c) => c.op === 'hideOverlayWindow' && c.hwnd === promptCreate.hwnd
    );
    const captureIdx = saveOps.findIndex((c) => c.op === 'captureBitmapBGRA');
    assert.ok(hidePromptIdx >= 0 && captureIdx > hidePromptIdx, '保存前必须先隐藏提示卡再截屏');

    // 校验 PNG 与 JSON 文件已落盘、时间戳命名、PNG 头合法、shapes JSON 可直接回放
    const expectedStem = formatSaveTimestamp(now);
    const pngPath = path.join(tmpSavesDir, `${expectedStem}.png`);
    const jsonPath = path.join(tmpSavesDir, `${expectedStem}.json`);
    assert.equal(fs.existsSync(pngPath), true, '应生成时间戳命名的 PNG 文件');
    assert.equal(fs.existsSync(jsonPath), true, '应生成时间戳命名的 shapes JSON 文件');

    const pngBuf = fs.readFileSync(pngPath);
    assert.deepEqual(pngBuf.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const savedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(savedJson.version, 1);
    assert.equal(savedJson.pngFile, `${expectedStem}.png`);
    assert.deepEqual(savedJson.ids, ['keep_me_1']);
    assert.equal(savedJson.shapes.length, 2);
    assert.equal(savedJson.shapes[0].color, '#ef4444');
    assert.equal(savedJson.shapes[0].strokeWidth, 4);

    // 验证 PNG IHDR 宽高与裁剪区域完全一致
    const ihdrW = pngBuf.readUInt32BE(16);
    const ihdrH = pngBuf.readUInt32BE(20);
    assert.equal(ihdrW, savedJson.bounds.width);
    assert.equal(ihdrH, savedJson.bounds.height);
    assert.equal(saveOps[captureIdx].width, savedJson.bounds.width);
    assert.equal(saveOps[captureIdx].height, savedJson.bounds.height);

    // 校验可回放：直接把 savedJson.shapes 送回 POST /v1/draw 正常绘制
    tick = 60000; // 用户空闲
    const replayRes = await fetch(`${baseUrl}/v1/draw`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'replayed_1',
        persist: true,
        shapes: savedJson.shapes,
      }),
    });
    assert.equal(replayRes.status, 200);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.ok, true);
    assert.equal(replayBody.persist, true);
    assert.equal(replayBody.shapeCount, 2);

    // 5. POST /v1/draw/save 按 id 保存（不清除桌面标注，且 404/401 正常）
    now += 2000;
    const unauthSave = await fetch(`${baseUrl}/v1/draw/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'replayed_1' }),
    });
    assert.equal(unauthSave.status, 401);

    const missingSave = await fetch(`${baseUrl}/v1/draw/save`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'not_found_id' }),
    });
    assert.equal(missingSave.status, 404);

    const apiSaveRes = await fetch(`${baseUrl}/v1/draw/save`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'replayed_1' }),
    });
    assert.equal(apiSaveRes.status, 200);
    const apiSaveBody = await apiSaveRes.json();
    assert.equal(apiSaveBody.ok, true);
    assert.equal(apiSaveBody.id, 'replayed_1');
    assert.equal(fs.existsSync(apiSaveBody.pngPath), true);
    assert.equal(fs.existsSync(apiSaveBody.jsonPath), true);
    assert.equal(drawManager.activeCount(), 1, 'API /v1/draw/save 后标注继续保留在桌面');
    assert.equal(drawManager.getActiveGroups()[0].saved, true);

    // 6. 按钮三：[丢弃] -> 清除 persist 标注并关闭提示卡
    tick = 62000;
    lastInput = 61960;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(drawManager.getPersistPromptState().visible, true);
    const promptRender3 = calls.filter((c) => c.op === 'renderPersistPromptOverlay').slice(-1)[0];
    const discardBtn = drawManager.getPersistPromptState().layout.buttons.find(
      (b) => b.id === 'discard'
    );
    promptRender3.opts.onClick({
      x: discardBtn.x + 10,
      y: discardBtn.y + 10,
    });
    assert.equal(drawManager.getPersistPromptState().visible, false);
    assert.equal(drawManager.activeCount(), 0, '点击[丢弃]必须清除 persist 标注');

    // 日志仍绝不包含标注文本原文
    assert.equal(JSON.stringify(logs).includes(secretLabel), false);
  } finally {
    drawManager.dispose();
    indicator.dispose();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpSavesDir, { recursive: true, force: true });
  }
});

test('persist 提示卡 15 秒超时默认保留在桌面（下次介入再问）', () => {
  const logs = [];
  let tick = 50000;
  let lastInput = 1000;
  const timers = createFakeTimers();
  const { native: uiNative } = createDrawNativeStub();
  const native = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const safety = new SafetyManager({
    native,
    indicator,
    logSink: (entry) => logs.push(entry),
  });
  const drawManager = createDrawManager({
    native,
    indicator,
    safety,
    promptTimeoutMs: 15000,
    promptPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  try {
    drawManager.draw({
      id: 'timeout_persist',
      persist: true,
      shapes: [{ type: 'circle', cx: 300, cy: 300, r: 40 }],
    });

    // 用户介入 -> 弹出提示卡，注册 15 秒超时定时器
    tick = 52000;
    lastInput = 51960;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(drawManager.getPersistPromptState().visible, true);

    const promptTask = Array.from(timers.tasks.values()).find((t) => t.delay === 15000);
    assert.ok(promptTask, '提示卡必须注册 15000ms 超时定时器');

    // 15 秒后用户已空闲，触发超时 -> 默认保留在桌面
    tick = 67000; // idleMs = 15040 >= 1500
    assert.equal(timers.fireById(promptTask.id), true);

    assert.equal(drawManager.getPersistPromptState().visible, false, '超时后提示卡应自动关闭');
    assert.equal(drawManager.activeCount(), 1, '15 秒超时默认保留在桌面，不得清除 persist 标注');
    assert.equal(drawManager.getPersistPromptState().rearmState, 'wait_busy');

    const timeoutLog = logs.find(
      (e) => e.tool === 'draw:persist_prompt' && e.action === 'keep' && e.reason === 'timeout'
    );
    assert.ok(timeoutLog, '超时默认保留应写入动作日志');

    // 下次用户再次介入 -> 提示卡再次弹出
    tick = 70000;
    lastInput = 69960;
    assert.equal(drawManager.pollPersistInterventionNow(), true);
    assert.equal(drawManager.getPersistPromptState().visible, true);
  } finally {
    drawManager.dispose();
    indicator.dispose();
  }
});

test('Esc 急停全清含 persist，急停前有未保存 persist 日志记一条（已保存不重复记未保存）', () => {
  const tmpSavesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flick-esc-saves-'));
  const logs = [];
  let tick = 50000;
  let lastInput = 1000;
  let escPressed = false;
  const timers = createFakeTimers();

  const { native: uiNative } = createDrawNativeStub();
  const native = {
    ...uiNative,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
    isKeyDown: (vk) => vk === VK_ESCAPE && escPressed,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escPressed;
      escPressed = false;
      return hit;
    },
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const safety = new SafetyManager({
    native,
    indicator,
    logSink: (entry) => logs.push(entry),
  });
  const drawManager = createDrawManager({
    native,
    indicator,
    safety,
    savesDir: tmpSavesDir,
    promptPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  try {
    // 1. 未保存的 persist + 普通标注 + 提示卡打开 -> Esc 急停全清且记一条未保存日志
    const secretText = '未保存重要草图SecretText';
    drawManager.draw({
      id: 'unsaved_persist_1',
      persist: true,
      shapes: [{ type: 'text', x: 100, y: 100, text: secretText }],
    });
    drawManager.draw({
      id: 'normal_before_esc',
      ttlMs: 10000,
      shapes: [{ type: 'rect', x: 10, y: 10, width: 30, height: 30 }],
    });

    // 先触发用户介入弹提示卡
    tick = 52000;
    lastInput = 51960;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(drawManager.getPersistPromptState().visible, true);

    // 按 Esc 急停
    escPressed = true;
    lastInput = tick;
    assert.equal(safety.checkEmergencyStop(), true);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(drawManager.activeCount(), 0, 'Esc 急停必须全清含 persist');
    assert.equal(drawManager.getPersistPromptState().visible, false, 'Esc 急停必须关闭提示卡');
    assert.equal(drawManager.getPersistPromptState().timerActive, false);

    const unsavedLogs = logs.filter((e) => e.tool === 'draw:persist_unsaved_on_stop');
    assert.equal(unsavedLogs.length, 1, '急停前有未保存 persist 必须准确记录一条日志');
    assert.equal(unsavedLogs[0].reason, 'esc_emergency_stop');
    assert.equal(unsavedLogs[0].unsavedCount, 1);
    assert.deepEqual(unsavedLogs[0].unsavedIds, ['unsaved_persist_1']);
    assert.equal(JSON.stringify(logs).includes(secretText), false, '日志绝不可包含标注原文');

    // 2. 恢复后：保存过的 persist 在 Esc 急停时仍全清，但不额外记未保存日志
    safety.resume();
    tick = 60000;
    drawManager.draw({
      id: 'saved_persist_1',
      persist: true,
      shapes: [{ type: 'rect', x: 120, y: 120, width: 80, height: 80 }],
    });
    const saveRes = drawManager.save({ id: 'saved_persist_1' });
    assert.equal(saveRes.statusCode, 200);
    assert.equal(drawManager.activeCount(), 1);

    escPressed = true;
    lastInput = tick;
    assert.equal(safety.checkEmergencyStop(), true);
    assert.equal(drawManager.activeCount(), 0, '已保存 persist 在 Esc 急停时同样必须清除');
    assert.equal(
      logs.filter((e) => e.tool === 'draw:persist_unsaved_on_stop').length,
      1,
      '已保存 persist 急停不应新增未保存 persist 日志'
    );
  } finally {
    drawManager.dispose();
    indicator.dispose();
    fs.rmSync(tmpSavesDir, { recursive: true, force: true });
  }
});

test('同 id 增量更新 animateMs：内容未变不重播（直接静态显示），新增或内容变化才播', () => {
  const timers = createFakeTimers();
  let now = 1_700_000_500_000;
  const { native, calls } = createDrawNativeStub();
  const drawManager = createDrawManager({
    native,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    nowFn: () => now,
  });

  const pathA = {
    type: 'path',
    points: [
      { x: 100, y: 100 },
      { x: 240, y: 100 },
      { x: 380, y: 100 },
    ],
    strokeWidth: 6,
    color: '#2563eb',
    animateMs: 200,
  };
  const pathB = {
    type: 'path',
    points: [
      { x: 100, y: 200 },
      { x: 240, y: 200 },
      { x: 380, y: 200 },
    ],
    strokeWidth: 6,
    color: '#ef4444',
    animateMs: 180,
  };

  function advanceAnimationToEnd(groupId) {
    let guard = 0;
    while (drawManager.getActiveGroups().find((g) => g.id === groupId)?.animating && guard++ < 50) {
      const nextTask = Array.from(timers.tasks.values()).find(
        (t) => t.delay <= DRAW_ANIMATE_FRAME_MS + 8
      );
      assert.ok(nextTask, '动画进行中应存在动画帧定时器');
      now += nextTask.delay;
      timers.fireById(nextTask.id);
    }
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === groupId)?.animating, false);
  }

  function pixelAlphaAt(renderCall, screenX, screenY) {
    const lx = screenX - renderCall.x;
    const ly = screenY - renderCall.y;
    if (lx < 0 || ly < 0 || lx >= renderCall.width || ly >= renderCall.height) return 0;
    return readPixelBGRA(renderCall.pixels, renderCall.width, lx, ly).a;
  }

  try {
    // 1. 首次发送 id='board'：正常播放 200ms 动画
    const r1 = drawManager.draw({
      id: 'board',
      ttlMs: 3000,
      shapes: [pathA],
    });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.body.animateMs, 200);
    assert.equal(drawManager.getActiveGroups()[0].animating, true);
    const firstFrame1 = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
    assert.equal(pixelAlphaAt(firstFrame1, 380, 100), 0, '首次绘制第 0 帧终点尚未长出');

    advanceAnimationToEnd('board');
    const finalFrame1 = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
    const finalCount1 = countNonEmptyPixels(
      finalFrame1.pixels,
      finalFrame1.width,
      finalFrame1.height
    ).count;
    assert.ok(pixelAlphaAt(finalFrame1, 380, 100) > 150, '首次动画完成后终点应完整显示');

    // 2. 同 id 二次发送完全相同图形（含仅改 animateMs 或等价颜色写法）：不重播，直接静态显示
    now += 500;
    const rendersBeforeSecond = calls.filter((c) => c.op === 'renderDrawOverlay').length;
    const r2 = drawManager.draw({
      id: 'board',
      ttlMs: 4000,
      shapes: [{ ...pathA, color: 'blue', animateMs: 500 }],
    });
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.animateMs, undefined, '内容未变时不应安排动画时长');
    assert.equal(r2.body.expiresAt, new Date(now + 4000).toISOString(), '应直接按 ttlMs 计算过期时间');
    assert.equal(drawManager.getActiveGroups()[0].animating, false, '同 id 内容未变不得进入动画状态');
    assert.equal(drawManager.getActiveGroups()[0].animateMs, 0);
    assert.equal(timers.pendingCount(), 1, '应仅有 1 个 TTL 定时器，无动画帧定时器');
    assert.equal(timers.tasks.values().next().value.delay, 4000);

    const rendersAfterSecond = calls.filter((c) => c.op === 'renderDrawOverlay');
    assert.equal(rendersAfterSecond.length, rendersBeforeSecond + 1);
    const staticFrame2 = rendersAfterSecond[rendersAfterSecond.length - 1];
    assert.ok(pixelAlphaAt(staticFrame2, 380, 100) > 150, '二次发送首帧即应完整静态显示终点');
    assert.equal(
      countNonEmptyPixels(staticFrame2.pixels, staticFrame2.width, staticFrame2.height).count,
      finalCount1,
      '二次发送直接静态显示的像素数应与首次动画终帧一致'
    );

    // 3. 同 id 增量追加新图形 + 前置插入静态 rect（重排顺序）：未变的 pathA 直接静态，仅新增 pathB 播动画，且组动画时长仅取 pathB 的 180ms
    now += 300;
    const renderStart3 = calls.filter((c) => c.op === 'renderDrawOverlay').length;
    const r3 = drawManager.draw({
      id: 'board',
      ttlMs: 3000,
      shapes: [
        { type: 'rect', x: 40, y: 40, width: 30, height: 30 },
        { ...pathA, animateMs: 1000 }, // 内容未变，即使 animateMs=1000 也不应重播或拖长组动画
        pathB,
      ],
    });
    assert.equal(r3.statusCode, 200);
    assert.equal(r3.body.animateMs, 180, '组有效动画时长应只取实际播动画的 pathB（180ms）');
    assert.equal(r3.body.expiresAt, new Date(now + 180 + 3000).toISOString());
    assert.equal(drawManager.getActiveGroups()[0].animating, true);

    const incFrame0 = calls.filter((c) => c.op === 'renderDrawOverlay')[renderStart3];
    assert.ok(
      pixelAlphaAt(incFrame0, 380, 100) > 150,
      '增量更新第 0 帧中内容未变的 pathA 必须直接静态完整显示'
    );
    assert.equal(
      pixelAlphaAt(incFrame0, 380, 200),
      0,
      '增量更新第 0 帧中新增的 pathB 终点尚未长出'
    );

    advanceAnimationToEnd('board');
    const incFrames = calls.filter((c) => c.op === 'renderDrawOverlay').slice(renderStart3);
    assert.ok(incFrames.length >= 5, `新增 pathB(180ms) 应渲染多帧动画（实际 ${incFrames.length}）`);
    for (let i = 0; i < incFrames.length; i++) {
      assert.ok(
        pixelAlphaAt(incFrames[i], 380, 100) > 150,
        `第 ${i} 帧中未变的 pathA 应持续静态完整显示不闪烁重播`
      );
      if (i > 0) {
        const prevPx = countNonEmptyPixels(
          incFrames[i - 1].pixels,
          incFrames[i - 1].width,
          incFrames[i - 1].height
        ).count;
        const currPx = countNonEmptyPixels(
          incFrames[i].pixels,
          incFrames[i].width,
          incFrames[i].height
        ).count;
        assert.ok(currPx > prevPx, `第 ${i} 帧总像素应随 pathB 生长严格递增 (${currPx} vs ${prevPx})`);
      }
    }
    assert.ok(
      pixelAlphaAt(incFrames[incFrames.length - 1], 380, 200) > 150,
      '增量更新动画完成后新增 pathB 终点应完整显示'
    );

    // 4. 内容变化（改点坐标 / 改颜色 / 改线宽 / 改 smooth）：变化图形重播，未变图形保持静态
    const changeCases = [
      {
        label: '修改 points 坐标',
        mutatedB: {
          ...pathB,
          points: [
            { x: 100, y: 200 },
            { x: 240, y: 215 },
            { x: 380, y: 200 },
          ],
        },
      },
      {
        label: '修改 color 颜色',
        mutatedB: { ...pathB, color: '#22c55e' },
      },
      {
        label: '修改 strokeWidth 粗细',
        mutatedB: { ...pathB, strokeWidth: 10 },
      },
      {
        label: '修改 smooth 平滑开关',
        mutatedB: { ...pathB, smooth: false },
      },
    ];

    for (const tc of changeCases) {
      now += 200;
      const startIdx = calls.filter((c) => c.op === 'renderDrawOverlay').length;
      const rc = drawManager.draw({
        id: 'board',
        ttlMs: 3000,
        shapes: [pathA, tc.mutatedB],
      });
      assert.equal(rc.statusCode, 200);
      assert.equal(rc.body.animateMs, 180, `${tc.label} 后应重新播放动画`);
      assert.equal(drawManager.getActiveGroups()[0].animating, true, `${tc.label} 应进入动画态`);

      const frame0 = calls.filter((c) => c.op === 'renderDrawOverlay')[startIdx];
      assert.ok(pixelAlphaAt(frame0, 380, 100) > 150, `${tc.label} 时未变的 pathA 仍应静态完整显示`);
      assert.equal(pixelAlphaAt(frame0, 380, 200), 0, `${tc.label} 时变化的 pathB 第 0 帧应重播`);

      advanceAnimationToEnd('board');
      const finalF = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.ok(pixelAlphaAt(finalF, 380, 200) > 150, `${tc.label} 播完后终点应完整显示`);
    }

    // 5. 动画进行中收到同 id 相同内容更新：立即切为静态完整显示且取消旧动画帧定时器
    now += 200;
    drawManager.draw({
      id: 'mid_anim',
      ttlMs: 3000,
      shapes: [pathA],
    });
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'mid_anim').animating, true);
    const midTask = Array.from(timers.tasks.values()).find((t) => t.delay <= DRAW_ANIMATE_FRAME_MS);
    assert.ok(midTask);
    now += midTask.delay;
    timers.fireById(midTask.id);
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'mid_anim').animating, true);

    const midRes = drawManager.draw({
      id: 'mid_anim',
      ttlMs: 3000,
      shapes: [pathA],
    });
    assert.equal(midRes.body.animateMs, undefined);
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'mid_anim').animating, false);
    assert.equal(
      Array.from(timers.tasks.values()).some((t) => t.delay <= DRAW_ANIMATE_FRAME_MS + 8),
      false,
      '动画中同 id 未变更新后不得残留动画帧定时器'
    );

    // 6. 重复同内容图形（1 条变 2 条）：旧的 1 条不重播，新增的第 2 条播动画；再发 2 条均不重播
    const dupRes1 = drawManager.draw({
      id: 'mid_anim',
      ttlMs: 3000,
      shapes: [pathA, pathA],
    });
    assert.equal(dupRes1.body.animateMs, 200, '新增第 2 条相同图形应播动画');
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'mid_anim').animating, true);
    advanceAnimationToEnd('mid_anim');

    const dupRes2 = drawManager.draw({
      id: 'mid_anim',
      ttlMs: 3000,
      shapes: [pathA, pathA],
    });
    assert.equal(dupRes2.body.animateMs, undefined, '已有 2 条相同图形再次发送均不重播');
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'mid_anim').animating, false);

    // 7. clear 后同 id 重绘或换用不同 id：正常播放动画
    drawManager.clear({ id: 'board' });
    const afterClear = drawManager.draw({
      id: 'board',
      ttlMs: 3000,
      shapes: [pathA],
    });
    assert.equal(afterClear.body.animateMs, 200, 'clear 后同 id 重绘应正常播动画');
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'board').animating, true);

    const diffId = drawManager.draw({
      id: 'board_other',
      ttlMs: 3000,
      shapes: [pathA],
    });
    assert.equal(diffId.body.animateMs, 200, '不同 id 绘制相同图形应正常播动画');
    assert.equal(drawManager.getActiveGroups().find((g) => g.id === 'board_other').animating, true);
  } finally {
    drawManager.dispose();
  }
});

/**
 * 构造模拟 Windows GDI 行为的 mock api：
 * - GetTextMetricsW 返回仅依赖 fontPx 的恒定 tmHeight；
 * - DrawTextW(DT_CALCRECT) 故意按文本内容（ASCII/中文/π/√）写入不同 rect.bottom，
 *   且若缺少 DT_SINGLELINE 或 rect.right <= 0 会模拟折行放大高度，用以验证修复后高度不再随文本内容跳变。
 */
function createMockWin32DrawTextApi({ tmHeightScale = 1.28, failGetTextMetrics = false } = {}) {
  let nextHandle = 100;
  const fonts = new Map(); // hFont -> { fontPx }
  const bitmaps = new Map(); // hBmp -> { w, h, bgra }
  const dcs = new Map(); // hDC -> { fontPx, hBmp }
  const drawTextCalls = [];
  const bitmapCreations = [];
  let getTextMetricsCalls = 0;

  const api = {
    koffi: {
      sizeof: () => 40,
    },
    types: {
      BITMAPINFOHEADER: 'BITMAPINFOHEADER',
    },
    gdi32: {
      CreateCompatibleDC() {
        const dc = ++nextHandle;
        dcs.set(dc, { fontPx: 18, hBmp: 0 });
        return dc;
      },
      DeleteDC(dc) {
        dcs.delete(dc);
        return true;
      },
      CreateFontW(cHeight) {
        const hFont = ++nextHandle;
        fonts.set(hFont, { fontPx: Math.max(1, Math.abs(cHeight)) });
        return hFont;
      },
      SelectObject(dc, hObj) {
        const state = dcs.get(dc);
        if (!state) return 0;
        if (fonts.has(hObj)) {
          const prev = state.hFont ?? 0;
          state.hFont = hObj;
          state.fontPx = fonts.get(hObj).fontPx;
          return prev;
        }
        if (bitmaps.has(hObj)) {
          const prev = state.hBmp ?? 0;
          state.hBmp = hObj;
          return prev;
        }
        return 0;
      },
      DeleteObject(hObj) {
        fonts.delete(hObj);
        bitmaps.delete(hObj);
        return true;
      },
      GetTextMetricsW(dc, tm) {
        getTextMetricsCalls += 1;
        if (failGetTextMetrics) return false;
        const state = dcs.get(dc);
        const px = state?.fontPx ?? 18;
        tm.tmHeight = Math.round(px * tmHeightScale);
        tm.tmAscent = Math.round(px * 1.0);
        tm.tmDescent = Math.max(1, tm.tmHeight - tm.tmAscent);
        return true;
      },
      CreateCompatibleBitmap(_screenDC, w, h) {
        const hBmp = ++nextHandle;
        bitmaps.set(hBmp, { w, h, bgra: Buffer.alloc(w * h * 4) });
        bitmapCreations.push({ w, h });
        return hBmp;
      },
      CreateSolidBrush() {
        return ++nextHandle;
      },
      SetBkMode() {
        return 1;
      },
      SetTextColor() {
        return 0;
      },
      GetDIBits(_dc, hBmp, _start, cLines, outBuf) {
        const bmp = bitmaps.get(hBmp);
        if (!bmp) return 0;
        bmp.bgra.copy(outBuf, 0, 0, Math.min(outBuf.length, bmp.bgra.length));
        return cLines;
      },
    },
    user32: {
      FillRect(dc, _rect, _brush) {
        const state = dcs.get(dc);
        const bmp = state ? bitmaps.get(state.hBmp) : null;
        if (bmp) bmp.bgra.fill(0);
        return 1;
      },
      DrawTextW(dc, text, _cch, rect, format) {
        const state = dcs.get(dc);
        const px = state?.fontPx ?? 18;
        const initialRect = { ...rect };
        const isCalcRect = (format & DRAW_TEXT_DT.CALCRECT) !== 0;
        const isSingleLine = (format & DRAW_TEXT_DT.SINGLELINE) !== 0;
        drawTextCalls.push({ text, initialRect, format, isCalcRect });

        const str = String(text ?? '');
        let textW = 0;
        let hasCjk = false;
        let hasTallMath = false;
        for (const ch of Array.from(str)) {
          const cp = ch.codePointAt(0) ?? 0;
          if (ch === 'π' || ch === '√' || ch === '²') {
            hasTallMath = true;
            textW += Math.round(px * 0.9);
          } else if (cp > 0x7f) {
            hasCjk = true;
            textW += Math.round(px * 1.0);
          } else {
            textW += Math.round(px * 0.58);
          }
        }

        // 模拟 Windows GDI 按字体回退产生的内容相关行高，以及无 DT_SINGLELINE / right=0 时的折行膨胀
        let contentH = Math.round(px * 1.05);
        if (hasCjk) contentH = Math.round(px * 1.28);
        if (hasTallMath) contentH = Math.round(px * 1.65);
        if (!isSingleLine && initialRect.right <= 0 && Array.from(str).length > 1) {
          contentH *= Math.min(4, Array.from(str).length);
        }

        if (isCalcRect) {
          rect.right = rect.left + textW;
          rect.bottom = rect.top + contentH;
          return contentH;
        }

        // 渲染阶段：在 rect 垂直居中带写入白字像素，模拟 DT_SINGLELINE | DT_VCENTER 不拉伸绘制
        const bmp = state ? bitmaps.get(state.hBmp) : null;
        if (bmp && textW > 0) {
          const midY = Math.floor((rect.top + rect.bottom) / 2);
          const halfGlyph = Math.max(2, Math.floor(px * 0.35));
          const y0 = Math.max(0, midY - halfGlyph);
          const y1 = Math.min(bmp.h - 1, midY + halfGlyph);
          const x0 = Math.max(0, Math.min(bmp.w - 1, rect.left + 1));
          const x1 = Math.min(bmp.w - 1, Math.max(x0, Math.min(rect.right - 1, rect.left + textW)));
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              const off = (y * bmp.w + x) * 4;
              bmp.bgra[off] = 255;
              bmp.bgra[off + 1] = 255;
              bmp.bgra[off + 2] = 255;
              bmp.bgra[off + 3] = 255;
            }
          }
        }
        return rect.bottom - rect.top;
      },
    },
  };

  return {
    api,
    drawTextCalls,
    bitmapCreations,
    getTextMetricsCallCount: () => getTextMetricsCalls,
  };
}

test('draw 文字恒定高度回归：同 fontSize 纯中文/中英混排/含 π√ 符号测高与栅格化高度完全一致', () => {
  const fontSize = 20;
  const mock = createMockWin32DrawTextApi({ tmHeightScale: 1.28 });
  const screenDC = 1;
  const expectedLineH = Math.ceil(fontSize * 1.4) + 4; // 纯公式 lineHeight = ceil(fontPx * 1.4) + 4

  const samples = [
    '纯中文标题',
    'English Only',
    '中英混排 Area 123',
    'π ≈ 3.14159',
    '√2 ≈ 1.414',
    '圆面积 S = πr², r = √2',
    'a',
    '√',
  ];

  const measuredHeights = new Set();
  const rasterHeights = new Set();

  for (const text of samples) {
    const m = measureDrawTextGDI(mock.api, screenDC, { text, fontSize, maxWidth: 4096, maxHeight: 4096 });
    assert.ok(m && m.width > 0);
    assert.equal(m.height, expectedLineH, `"${text}" measure height 应恒等于公式行高 ${expectedLineH}`);
    measuredHeights.add(m.height);

    const r = rasterizeDrawTextMaskGDI(mock.api, screenDC, {
      text,
      fontSize,
      maxWidth: 4096,
      maxHeight: 4096,
    });
    assert.ok(r && r.mask instanceof Uint8Array);
    assert.equal(r.width, m.width, `"${text}" raster width 应与 measure width 一致`);
    assert.equal(r.height, expectedLineH, `"${text}" raster mask 高度应固定为公式行高 ${expectedLineH}`);
    rasterHeights.add(r.height);
  }

  assert.equal(measuredHeights.size, 1, '同 fontSize 不同内容测高必须完全一致');
  assert.equal(rasterHeights.size, 1, '同 fontSize 不同内容掩码高度必须完全一致');
  assert.equal(mock.getTextMetricsCallCount(), 0, '不再依赖 GetTextMetricsW tmHeight 决定高度');

  // 校验所有 DrawTextW 调用标志与初始 measureRect.right
  const calcCalls = mock.drawTextCalls.filter((c) => c.isCalcRect);
  const paintCalls = mock.drawTextCalls.filter((c) => !c.isCalcRect);
  assert.equal(calcCalls.length, samples.length * 2);
  assert.equal(paintCalls.length, samples.length);

  for (const c of calcCalls) {
    assert.equal(
      (c.format & (DRAW_TEXT_DT.CALCRECT | DRAW_TEXT_DT.SINGLELINE | DRAW_TEXT_DT.NOPREFIX)) ===
        (DRAW_TEXT_DT.CALCRECT | DRAW_TEXT_DT.SINGLELINE | DRAW_TEXT_DT.NOPREFIX),
      true,
      `测宽 DrawTextW 必须含 DT_CALCRECT|DT_SINGLELINE|DT_NOPREFIX (text="${c.text}")`
    );
    assert.equal(c.initialRect.right, 4096, `测宽 measureRect.right 应给足 maxWidth (text="${c.text}")`);
  }

  for (const c of paintCalls) {
    assert.equal(
      (c.format & (DRAW_TEXT_DT.SINGLELINE | DRAW_TEXT_DT.VCENTER | DRAW_TEXT_DT.NOPREFIX)) ===
        (DRAW_TEXT_DT.SINGLELINE | DRAW_TEXT_DT.VCENTER | DRAW_TEXT_DT.NOPREFIX),
      true,
      `绘制 DrawTextW 必须含 DT_SINGLELINE|DT_VCENTER|DT_NOPREFIX (text="${c.text}")`
    );
    assert.equal(
      c.initialRect.bottom - c.initialRect.top,
      expectedLineH,
      `绘制区域高度应固定为行高 ${expectedLineH} 不拉伸`
    );
  }

  for (const bmp of mock.bitmapCreations) {
    assert.equal(bmp.h, expectedLineH, 'rasterize 建位图高度必须恒等于固定行高');
  }

  // 即使 GetTextMetricsW 失败或 tmHeight 异常，行高仍严格等于纯公式
  const fallbackMetricMock = createMockWin32DrawTextApi({ failGetTextMetrics: true });
  const fallbackHeights = new Set(
    samples.map((text) => measureDrawTextGDI(fallbackMetricMock.api, screenDC, { text, fontSize }).height)
  );
  assert.deepEqual(Array.from(fallbackHeights), [expectedLineH]);

  // measureDrawTextWithDCGDI 直接校验多行文本：高度恒为 行数 * lineHeight
  const multiDc = mock.api.gdi32.CreateCompatibleDC(screenDC);
  const multiFont = mock.api.gdi32.CreateFontW(-fontSize);
  mock.api.gdi32.SelectObject(multiDc, multiFont);
  assert.equal(getDrawTextLineHeightGDI(mock.api, multiDc, fontSize), expectedLineH);
  const twoLineA = measureDrawTextWithDCGDI(mock.api, multiDc, '纯中文\nEnglish', { fontPx: fontSize });
  const twoLineB = measureDrawTextWithDCGDI(mock.api, multiDc, 'π=3.14\n√2=1.414', { fontPx: fontSize });
  assert.equal(twoLineA.height, expectedLineH * 2);
  assert.equal(twoLineB.height, expectedLineH * 2);
  assert.equal(twoLineA.lineHeight, expectedLineH);
});

test('draw 增量逐字递增回归：逐字增加中英文与 π√ 时 measure/draw/label/overlay 高度恒定不变', () => {
  const fontSize = 22;
  const mock = createMockWin32DrawTextApi({ tmHeightScale: 1.28 });
  const screenDC = 1;
  const expectedLineH = Math.ceil(fontSize * 1.4) + 4;

  const { native: baseNative, calls } = createDrawNativeStub();
  const native = {
    ...baseNative,
    measureDrawText(opts) {
      return measureDrawTextGDI(mock.api, screenDC, opts);
    },
    renderDrawOverlay(hwnd, opts) {
      const textRasterizer = (text, rasterOpts = {}) =>
        rasterizeDrawTextMaskGDI(mock.api, screenDC, { text, ...rasterOpts });
      const pixels =
        typeof opts.renderPixels === 'function' ? opts.renderPixels(textRasterizer) : opts.pixels;
      calls.push({
        op: 'renderDrawOverlay',
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
        shapes: opts.shapes,
        pixels,
      });
      return true;
    },
  };

  const drawManager = createDrawManager({ native });

  // 模拟逐字增量打字演示（覆盖纯中文 -> 空格/英文 -> 符号 = -> √ -> 数字 -> π -> 上标²）
  const fullText = '已知 r=√2, S=πr²';
  const prefixes = [];
  const chars = Array.from(fullText);
  for (let i = 1; i <= chars.length; i++) {
    prefixes.push(chars.slice(0, i).join(''));
  }

  try {
    let prevTextWidth = 0;
    let firstOverlayHeight = null;

    // 1. 纯 text 图形逐字增量演示
    for (const prefix of prefixes) {
      const mRes = drawManager.measure({ text: prefix, fontSize });
      assert.equal(mRes.statusCode, 200);
      assert.equal(mRes.body.height, expectedLineH, `measure("${prefix}") 高度不得跳变`);

      const dRes = drawManager.draw({
        id: 'typing_text',
        shapes: [{ type: 'text', x: 120, y: 160, text: prefix, fontSize }],
      });
      assert.equal(dRes.statusCode, 200);
      assert.equal(dRes.body.texts.length, 1);
      const t = dRes.body.texts[0];
      assert.equal(t.height, expectedLineH, `draw text("${prefix}") 返回高度必须恒定`);
      assert.ok(t.width >= prevTextWidth, `增量文本宽度应单调不减 ("${prefix}": ${t.width} vs ${prevTextWidth})`);
      prevTextWidth = t.width;

      const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      if (firstOverlayHeight === null) {
        firstOverlayHeight = lastRender.height;
      } else {
        assert.equal(
          lastRender.height,
          firstOverlayHeight,
          `逐字增量时 overlay 总高度必须保持恒定 ("${prefix}": ${lastRender.height} vs ${firstOverlayHeight})`
        );
      }
    }

    // 2. rect label 自适应框逐字增量演示：框高与文字高度均恒定
    drawManager.clear({});
    const labelPadding = 8;
    const expectedRectH = expectedLineH + labelPadding * 2;
    let prevLabelTextWidth = 0;
    for (const prefix of prefixes) {
      const lRes = drawManager.draw({
        id: 'typing_label',
        shapes: [
          {
            type: 'rect',
            x: 120,
            y: 240,
            text: prefix,
            padding: labelPadding,
            fontSize,
            fill: '#2563eb',
          },
        ],
      });
      assert.equal(lRes.statusCode, 200);
      const lt = lRes.body.texts[0];
      assert.equal(lt.height, expectedLineH, `label text("${prefix}") 高度必须恒定`);
      assert.equal(lt.rect.height, expectedRectH, `label rect("${prefix}") 自适应框高必须恒定`);
      assert.ok(lt.width >= prevLabelTextWidth, `label 实绘文字宽度应随逐字增量单调不减`);
      assert.ok(
        lt.rect.width >= lt.width + labelPadding * 2,
        `label rect 宽度(${lt.rect.width})应始终完整包住文字(${lt.width})与 padding`
      );
      prevLabelTextWidth = lt.width;
    }

    // 3. 回退 5x7 路径同样满足同 fontSize 与逐字增量高度恒定
    const fbHeights = new Set(prefixes.map((prefix) => measureDrawText(prefix, fontSize).height));
    assert.equal(fbHeights.size, 1, '回退 5x7 路径逐字增量高度也应恒定不变');
  } finally {
    drawManager.dispose();
  }
});

test('fallback 不降字号：native measure/rasterize 抛错或返回 null 时仍按请求 fontSize=40 计算，不回退到默认 18', () => {
  const sampleText = 'Hello 世界 123';
  const reqFontSize = 40;
  const expected40 = measureFallbackDrawText(sampleText, reqFontSize);
  const default18 = measureFallbackDrawText(sampleText, 18);
  assert.notEqual(expected40.height, default18.height, '前提：fontSize=40 与 18 的 fallback 高度必须不同');
  assert.notEqual(expected40.width, default18.width, '前提：fontSize=40 与 18 的 fallback 宽度必须不同');
  assert.equal(default18.height, Math.ceil(18 * 1.4) + 4);
  assert.equal(expected40.height, Math.ceil(40 * 1.4) + 4);

  // 1. measureDrawText: native.measureDrawText 抛错与返回 null 均按请求 fontSize=40 回退
  const throwingNative = {
    measureDrawText() {
      throw new Error('simulated GDI GetDC failure');
    },
  };
  const nullNative = {
    measureDrawText() {
      return null;
    },
  };
  const invalidNative = {
    measureDrawText() {
      return { width: 0, height: 0 };
    },
  };

  for (const [label, nativeStub] of [
    ['抛错', throwingNative],
    ['返回 null', nullNative],
    ['返回零尺寸', invalidNative],
  ]) {
    const m = measureDrawText(sampleText, reqFontSize, { native: nativeStub });
    assert.equal(m.fontSize, reqFontSize, `native ${label} 时返回 fontSize 必须为 40`);
    assert.equal(m.height, expected40.height, `native ${label} 时 height 必须等于 fontSize=40 的回退值`);
    assert.notEqual(m.height, default18.height, `native ${label} 时绝不可降字号到 18 (height=20)`);
    assert.equal(m.width, expected40.width, `native ${label} 时 width 必须等于 fontSize=40 的回退值`);
  }

  // 2. drawManager.draw + renderDrawOverlay：native measure 与 rasterize 同时抛错/返回 null 时不降字号
  for (const mode of ['throw', 'null']) {
    const nativeStub = {
      getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      createOverlayWindow: () => 999,
      hideOverlayWindow: () => true,
      destroyOverlayWindow: () => true,
      pumpMessages: () => {},
      measureDrawText() {
        if (mode === 'throw') throw new Error('intermittent GDI measure error');
        return null;
      },
      renderDrawOverlay(_hwnd, { renderPixels }) {
        const failingRasterizer = () => {
          if (mode === 'throw') throw new Error('intermittent GDI rasterize error');
          return null;
        };
        const buf = renderPixels(failingRasterizer);
        assert.ok(Buffer.isBuffer(buf) && buf.length > 0);
        return true;
      },
    };

    const drawManager = createDrawManager({ native: nativeStub });
    try {
      // text 图形
      const rText = drawManager.draw({
        id: `fallback_text_${mode}`,
        shapes: [{ type: 'text', x: 100, y: 100, text: sampleText, fontSize: reqFontSize }],
      });
      assert.equal(rText.statusCode, 200);
      assert.equal(rText.body.build, BUILD_ID);
      assert.equal(rText.body.texts.length, 1);
      assert.equal(rText.body.texts[0].fontSize, reqFontSize);
      assert.equal(
        rText.body.texts[0].height,
        expected40.height,
        `text rasterize ${mode} 回退高度应等于 fontSize=40 的值`
      );
      assert.notEqual(
        rText.body.texts[0].height,
        default18.height,
        `text rasterize ${mode} 回退绝不可等于 fontSize=18 的值`
      );
      assert.equal(rText.body.texts[0].width, expected40.width);

      // rect label 模式
      const rLabel = drawManager.draw({
        id: `fallback_label_${mode}`,
        shapes: [
          {
            type: 'rect',
            x: 100,
            y: 200,
            text: sampleText,
            padding: 8,
            fontSize: reqFontSize,
            fill: '#2563eb',
          },
        ],
      });
      assert.equal(rLabel.statusCode, 200);
      assert.equal(rLabel.body.build, BUILD_ID);
      assert.equal(rLabel.body.texts[0].fontSize, reqFontSize);
      assert.equal(rLabel.body.texts[0].height, expected40.height);
      assert.notEqual(rLabel.body.texts[0].height, default18.height);
      assert.equal(rLabel.body.texts[0].width, expected40.width);
      assert.equal(rLabel.body.texts[0].rect.height, expected40.height + 16);
    } finally {
      drawManager.dispose();
    }
  }
});

test('fontfix4 回归：native 小 width(<60% fallback) 仍保留 native 掩码不误走 5x7 fallback、height 不一致垂直居中 pad/crop 到公式值、逐字 height 恒定', () => {
  assert.equal(BUILD_ID, '2026-12-30-fontfix6');

  // 1. 纯公式与 fallback measure/rasterize 高度严格一致
  for (const fs of [12, 18, 20, 24, 32, 40, 64]) {
    const formulaLineH = Math.ceil(fs * 1.4) + 4;
    assert.equal(computeDrawTextLineHeight(fs), formulaLineH);

    const fbSingle = measureFallbackDrawText('中文 ABC 123', fs);
    const rasterSingle = rasterizeFallbackDrawTextMask('中文 ABC 123', fs);
    assert.equal(fbSingle.height, formulaLineH, `fallback measure 单行高度应等于公式 (fs=${fs})`);
    assert.equal(rasterSingle.height, formulaLineH, `fallback rasterize 单行高度应等于公式 (fs=${fs})`);
    assert.equal(rasterSingle.width, fbSingle.width);
    assert.equal(rasterSingle.mask.length, rasterSingle.width * rasterSingle.height);

    const fbMulti = measureFallbackDrawText('Line 1\n第二行\nπ=3.14', fs);
    const rasterMulti = rasterizeFallbackDrawTextMask('Line 1\n第二行\nπ=3.14', fs);
    assert.equal(fbMulti.height, formulaLineH * 3, `fallback measure 三行高度应等于 3*公式 (fs=${fs})`);
    assert.equal(rasterMulti.height, formulaLineH * 3, `fallback rasterize 三行高度应等于 3*公式 (fs=${fs})`);
  }

  // 2. measureDrawText 校验只看 height 与公式一致性，width 不再作为丢弃条件
  const reqFontSize = 40;
  const formulaH40 = Math.ceil(reqFontSize * 1.4) + 4; // 60
  const probeText = '已知 r=√2, S=πr²';
  const fbProbe = measureFallbackDrawText(probeText, reqFontSize);
  assert.equal(fbProbe.height, formulaH40);

  for (const badHeight of [56, 24, 20, 80]) {
    const m = measureDrawText(probeText, reqFontSize, {
      native: { measureDrawText: () => ({ width: fbProbe.width, height: badHeight }) },
    });
    assert.equal(m.height, formulaH40, `native 返回 h=${badHeight} 应丢弃并用公式高度 ${formulaH40}`);
    assert.equal(m.width, fbProbe.width, `native 返回 h=${badHeight} 应回退为 fallback 宽度`);
    assert.equal(m.fontSize, reqFontSize);
  }

  // native 测宽小于 estimateTextBox 70% 时，measureDrawText 放大到 estimate 宽度（bounds 防裁切），
  // 大于等于 70% 时保留 native 宽度；两种情况均不回退到 5x7 fallback
  const estProbe = estimateTextBox(probeText, reqFontSize);
  for (const ratio of [0.59, 0.45, 0.25]) {
    const narrowWidth = Math.max(1, Math.floor(fbProbe.width * ratio));
    const mNarrow = measureDrawText(probeText, reqFontSize, {
      native: { measureDrawText: () => ({ width: narrowWidth, height: formulaH40 }) },
    });
    assert.equal(mNarrow.height, formulaH40);
    assert.equal(
      mNarrow.width,
      estProbe.width,
      `native 返回异常窄 width(${narrowWidth} < 0.7*${estProbe.width}) 时应取 estimate 宽度 ${estProbe.width}`
    );
  }
  const okNativeWidth = Math.ceil(estProbe.width * 0.75);
  const mNormal = measureDrawText(probeText, reqFontSize, {
    native: { measureDrawText: () => ({ width: okNativeWidth, height: formulaH40 }) },
  });
  assert.equal(mNormal.height, formulaH40);
  assert.equal(mNormal.width, okNativeWidth, 'native width >= 70% estimate 时应保留 native 宽度');

  // 3. normalizeDrawTextMaskHeight 单元测试：pad（< 公式）与 crop（> 公式）均垂直居中且保留 native width
  {
    const w = 12;
    // 3a. height < formula -> 垂直居中 pad（20 -> 60，padTop = 20）
    const shortH = 20;
    const shortMask = new Uint8Array(w * shortH);
    for (let y = 0; y < shortH; y++) {
      shortMask.fill(100 + y, y * w, (y + 1) * w);
    }
    const padded = normalizeDrawTextMaskHeight({ width: w, height: shortH, mask: shortMask }, formulaH40);
    assert.equal(padded.width, w);
    assert.equal(padded.height, formulaH40);
    assert.equal(padded.mask.length, w * formulaH40);
    const padTop = Math.floor((formulaH40 - shortH) / 2); // 20
    for (let y = 0; y < formulaH40; y++) {
      const expectedVal = y >= padTop && y < padTop + shortH ? 100 + (y - padTop) : 0;
      for (let x = 0; x < w; x++) {
        assert.equal(padded.mask[y * w + x], expectedVal, `pad 行 ${y} 列 ${x} 应为 ${expectedVal}`);
      }
    }

    // 3b. height > formula -> 垂直居中 crop（80 -> 60，cropTop = 10）
    const tallH = 80;
    const tallMask = new Uint8Array(w * tallH);
    for (let y = 0; y < tallH; y++) {
      tallMask.fill(50 + y, y * w, (y + 1) * w);
    }
    const cropped = normalizeDrawTextMaskHeight({ width: w, height: tallH, mask: tallMask }, formulaH40);
    assert.equal(cropped.width, w);
    assert.equal(cropped.height, formulaH40);
    assert.equal(cropped.mask.length, w * formulaH40);
    const cropTop = Math.floor((tallH - formulaH40) / 2); // 10
    for (let y = 0; y < formulaH40; y++) {
      const expectedVal = 50 + cropTop + y;
      for (let x = 0; x < w; x++) {
        assert.equal(cropped.mask[y * w + x], expectedVal, `crop 行 ${y} 列 ${x} 应为 ${expectedVal}`);
      }
    }
  }

  // 4. 关键回归：中文非 ASCII 文本 + native width < fallback 60%（且含 height 不一致 pad/crop）时
  //    必须使用 native 掩码，绝不走 5x7 fallback（验证像素与 native 掩码一致且与 fallback 不同）
  {
    const cjkText = '中文测试 r=1';
    const fbCjk = measureFallbackDrawText(cjkText, reqFontSize);
    const smallNativeW = Math.max(8, Math.floor(fbCjk.width * 0.45));
    assert.ok(smallNativeW < fbCjk.width * 0.6, '前提：模拟 native width 必须小于 fallback 60%');

    const shape = {
      type: 'text',
      x: 10,
      y: 10,
      text: cjkText,
      fontSize: reqFontSize,
      measuredWidth: smallNativeW,
      measuredHeight: formulaH40,
      colorRgb: [255, 255, 255],
      alpha: 255,
    };
    const bounds = { x: 0, y: 0, width: fbCjk.width + 40, height: formulaH40 + 40 };
    const fallbackPixels = buildDrawPixelsBGRA({ bounds, shapes: [shape], textRasterizer: null });

    for (const srcH of [formulaH40, 24, 56, 80]) {
      // 构造极具辨识度的 native 哨兵掩码（仅中心单像素宽竖线 + 特定行标记），绝不可能与 5x7 像素块相同
      const sentinelMask = new Uint8Array(smallNativeW * srcH);
      const midX = Math.floor(smallNativeW / 2);
      for (let y = 0; y < srcH; y++) {
        sentinelMask[y * smallNativeW + midX] = 255;
      }

      let reportedDims = null;
      const nativePixels = buildDrawPixelsBGRA({
        bounds,
        shapes: [shape],
        textRasterizer: () => ({ width: smallNativeW, height: srcH, mask: sentinelMask }),
        onTextRasterized: (_ref, dims) => {
          reportedDims = dims;
        },
      });

      assert.deepEqual(
        reportedDims,
        { width: smallNativeW, height: formulaH40 },
        `srcH=${srcH} pad/crop 后应保留 native width(${smallNativeW}) 且 height 恒等于公式值 ${formulaH40}`
      );
      assert.equal(
        Buffer.compare(nativePixels, fallbackPixels) !== 0,
        true,
        `srcH=${srcH} 且 width<60% 时绝不可退化为 5x7 fallback 像素`
      );

      // 校验居中 pad/crop 后的有效像素垂直起止位置精确匹配
      const expectedTopInMask = srcH < formulaH40 ? Math.floor((formulaH40 - srcH) / 2) : 0;
      const expectedBottomInMask =
        srcH < formulaH40 ? expectedTopInMask + srcH - 1 : formulaH40 - 1;
      const centerPixelOff = (y) => ((10 + y) * bounds.width + (10 + midX)) * 4;
      assert.equal(
        nativePixels[centerPixelOff(expectedTopInMask) + 3],
        255,
        `srcH=${srcH} native 哨兵顶行 (y=${expectedTopInMask}) 必须为不透明白字`
      );
      assert.equal(
        nativePixels[centerPixelOff(expectedBottomInMask) + 3],
        255,
        `srcH=${srcH} native 哨兵底行 (y=${expectedBottomInMask}) 必须为不透明白字`
      );
      if (expectedTopInMask > 0) {
        // 顶部留白行在 midX 处必须全透明（既无阴影也无主字）
        assert.equal(
          nativePixels[centerPixelOff(0) + 3],
          0,
          `srcH=${srcH} pad 顶部留白行必须保持透明`
        );
      }
      // native 区域外（x = 10 + smallNativeW + 5）不应有 5x7 fallback 溢出的像素
      const outsideOff = ((10 + Math.floor(formulaH40 / 2)) * bounds.width + (10 + smallNativeW + 5)) * 4;
      assert.equal(
        nativePixels[outsideOff + 3],
        0,
        `srcH=${srcH} 超出 native 宽度外不应出现 fallback 像素`
      );
    }
  }

  // 5. 模拟 native measure 与 rasterize 交替返回 h56 / h24 / h20 / h80 / 小 width(<60% fallback) / 正常值，
  //    fontSize=40 逐字递增 draw（纯 text 与 rect label）返回 height 恒定等于 60，且始终采用 native 掩码
  const chars = Array.from(probeText);
  const prefixes = chars.map((_, i) => chars.slice(0, i + 1).join(''));
  const faultModes = ['h56', 'h24', 'h20', 'h80', 'smallW', 'ok'];

  let measureIdx = 0;
  let rasterIdx = 0;
  let rasterizedNativeCount = 0;
  const { native: baseNative, calls } = createDrawNativeStub();
  const makeDimsForMode = (mode, text, fontSize) => {
    const fb = measureFallbackDrawText(text, fontSize);
    const validW = Math.max(Math.ceil(fb.width * 0.85), 1);
    if (mode === 'h56') return { width: validW, height: 56 };
    if (mode === 'h24') return { width: validW, height: 24 };
    if (mode === 'h20') return { width: validW, height: 20 };
    if (mode === 'h80') return { width: validW, height: 80 };
    if (mode === 'smallW') return { width: Math.max(4, Math.floor(fb.width * 0.45)), height: formulaH40 };
    return { width: validW, height: formulaH40 };
  };

  const flakyNative = {
    ...baseNative,
    measureDrawText({ text, fontSize }) {
      const mode = faultModes[measureIdx++ % faultModes.length];
      return makeDimsForMode(mode, text, fontSize);
    },
    renderDrawOverlay(hwnd, opts) {
      let lastRasterDims = null;
      const flakyRasterizer = (text, rasterOpts = {}) => {
        // 故意与 measure 错位轮转，覆盖 measure 正常但 rasterize 异常（以及反向）组合
        const mode = faultModes[(rasterIdx++ + 1) % faultModes.length];
        const dims = makeDimsForMode(mode, text, rasterOpts.fontSize ?? reqFontSize);
        const mask = new Uint8Array(dims.width * dims.height);
        mask.fill(255);
        rasterizedNativeCount++;
        lastRasterDims = { mode, width: dims.width, height: dims.height };
        return { width: dims.width, height: dims.height, mask };
      };
      const pixels =
        typeof opts.renderPixels === 'function' ? opts.renderPixels(flakyRasterizer) : opts.pixels;
      calls.push({
        op: 'renderDrawOverlay',
        hwnd,
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
        shapes: opts.shapes,
        pixels,
        lastRasterDims,
      });
      return true;
    },
  };

  const drawManager = createDrawManager({ native: flakyNative });
  try {
    // 5a. 纯 text 图形逐字递增
    let firstOverlayH = null;
    for (const prefix of prefixes) {
      const mRes = drawManager.measure({ text: prefix, fontSize: reqFontSize });
      assert.equal(mRes.statusCode, 200);
      assert.equal(mRes.body.height, formulaH40, `measure("${prefix}") height 必须恒等于 ${formulaH40}`);
      assert.ok(mRes.body.width > 0);

      const dRes = drawManager.draw({
        id: 'fontfix4_typing_text',
        shapes: [{ type: 'text', x: 80, y: 120, text: prefix, fontSize: reqFontSize }],
      });
      assert.equal(dRes.statusCode, 200);
      assert.equal(dRes.body.build, '2026-12-30-fontfix6');
      assert.equal(dRes.body.texts.length, 1);
      const t = dRes.body.texts[0];
      assert.equal(t.fontSize, reqFontSize);
      assert.equal(t.height, formulaH40, `逐字 draw("${prefix}") 返回 height 必须恒等于 ${formulaH40}`);

      const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.ok(lastRender && lastRender.pixels.length > 0);
      assert.equal(
        t.width,
        lastRender.lastRasterDims.width,
        `逐字 draw("${prefix}") width 必须以 native 为准（mode=${lastRender.lastRasterDims.mode}），不可被丢弃走 fallback`
      );
      assert.ok(
        measureRenderedInkBounds(lastRender.pixels, lastRender.width, lastRender.height),
        `逐字 draw("${prefix}") 渲染像素不应为空`
      );
      if (firstOverlayH === null) {
        firstOverlayH = lastRender.height;
      } else {
        assert.equal(
          lastRender.height,
          firstOverlayH,
          `逐字递增时 overlay 总高度必须恒定 ("${prefix}": ${lastRender.height} vs ${firstOverlayH})`
        );
      }
    }

    // 5b. rect label 模式逐字递增
    drawManager.clear({});
    const pad = 8;
    const expectedRectH = formulaH40 + pad * 2;
    for (const prefix of prefixes) {
      const lRes = drawManager.draw({
        id: 'fontfix4_typing_label',
        shapes: [
          {
            type: 'rect',
            x: 80,
            y: 260,
            text: prefix,
            padding: pad,
            fontSize: reqFontSize,
            fill: '#2563eb',
          },
        ],
      });
      assert.equal(lRes.statusCode, 200);
      assert.equal(lRes.body.build, '2026-12-30-fontfix6');
      const lt = lRes.body.texts[0];
      const lastRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.equal(lt.height, formulaH40, `label draw("${prefix}") text height 必须恒等于 ${formulaH40}`);
      assert.equal(lt.rect.height, expectedRectH, `label draw("${prefix}") rect height 必须恒等于 ${expectedRectH}`);
      assert.equal(
        lt.width,
        lastRender.lastRasterDims.width,
        `label draw("${prefix}") width 必须以 native 为准（mode=${lastRender.lastRasterDims.mode}）`
      );
    }
    assert.equal(rasterizedNativeCount, prefixes.length * 2, '每次渲染都应命中 native rasterizer');
  } finally {
    drawManager.dispose();
  }
});

test('fontfix5：GDI 字体族顺序/charset/weight/outPrecision 参数与非 ASCII 掩码墨迹自检重试（含仍低不 fallback）', () => {
  assert.equal(BUILD_ID, '2026-12-30-fontfix6');
  assert.deepEqual(DRAW_TEXT_FONT_FAMILIES, [
    'Microsoft YaHei',
    'Microsoft YaHei UI',
    'SimHei',
    'SimSun',
    'Segoe UI',
  ]);
  assert.equal(DRAW_TEXT_MIN_INK_RATIO, 0.005);
  assert.equal(hasNonAsciiText('中文测试'), true);
  assert.equal(hasNonAsciiText('π ≈ 3.14'), true);
  assert.equal(hasNonAsciiText('ASCII 123 !@#'), false);
  assert.equal(computeMaskInkRatio(new Uint8Array(0)), 0);
  assert.equal(computeMaskInkRatio(new Uint8Array([0, 0, 255, 0])), 0.25);

  /**
   * 创建可精细控制每个字体族 CreateFontW 成败与 DrawTextW 墨迹像素占比的 mock Win32 API。
   */
  function createFontAndInkMock({
    failFamilies = new Set(),
    inkRatioByFamily = {},
    defaultInkRatio = 0.2,
  } = {}) {
    let nextHandle = 500;
    const createFontCalls = [];
    const activeFonts = new Set();
    const deletedObjects = [];
    const fonts = new Map();
    const bitmaps = new Map();
    const dcs = new Map();

    const api = {
      koffi: { sizeof: () => 40 },
      types: { BITMAPINFOHEADER: 'BITMAPINFOHEADER' },
      gdi32: {
        CreateCompatibleDC() {
          const dc = ++nextHandle;
          dcs.set(dc, { fontPx: 18, family: '', hFont: 0, hBmp: 0 });
          return dc;
        },
        DeleteDC(dc) {
          dcs.delete(dc);
          return true;
        },
        CreateFontW(
          cHeight,
          cWidth,
          cEscapement,
          cOrientation,
          cWeight,
          bItalic,
          bUnderline,
          bStrikeOut,
          iCharSet,
          iOutPrecision,
          iClipPrecision,
          iQuality,
          iPitchAndFamily,
          pszFaceName
        ) {
          const call = {
            cHeight,
            cWidth,
            cEscapement,
            cOrientation,
            cWeight,
            bItalic,
            bUnderline,
            bStrikeOut,
            iCharSet,
            iOutPrecision,
            iClipPrecision,
            iQuality,
            iPitchAndFamily,
            pszFaceName,
          };
          createFontCalls.push(call);
          if (failFamilies.has(pszFaceName)) return 0;
          const hFont = ++nextHandle;
          fonts.set(hFont, { fontPx: Math.max(1, Math.abs(cHeight)), family: pszFaceName });
          activeFonts.add(hFont);
          return hFont;
        },
        SelectObject(dc, hObj) {
          const state = dcs.get(dc);
          if (!state) return 0;
          if (fonts.has(hObj)) {
            const prev = state.hFont || 1;
            state.hFont = hObj;
            state.fontPx = fonts.get(hObj).fontPx;
            state.family = fonts.get(hObj).family;
            return prev;
          }
          if (bitmaps.has(hObj)) {
            const prev = state.hBmp || 2;
            state.hBmp = hObj;
            return prev;
          }
          // 恢复 stock handle
          if (hObj === 1) state.hFont = 0;
          if (hObj === 2) state.hBmp = 0;
          return 0;
        },
        DeleteObject(hObj) {
          deletedObjects.push(hObj);
          activeFonts.delete(hObj);
          fonts.delete(hObj);
          bitmaps.delete(hObj);
          return true;
        },
        CreateCompatibleBitmap(_screenDC, w, h) {
          const hBmp = ++nextHandle;
          bitmaps.set(hBmp, { w, h, bgra: Buffer.alloc(w * h * 4) });
          return hBmp;
        },
        CreateSolidBrush() {
          return ++nextHandle;
        },
        SetBkMode() {
          return 1;
        },
        SetTextColor() {
          return 0;
        },
        GetDIBits(_dc, hBmp, _start, cLines, outBuf) {
          const bmp = bitmaps.get(hBmp);
          if (!bmp) return 0;
          bmp.bgra.copy(outBuf, 0, 0, Math.min(outBuf.length, bmp.bgra.length));
          return cLines;
        },
      },
      user32: {
        FillRect(dc) {
          const state = dcs.get(dc);
          const bmp = state ? bitmaps.get(state.hBmp) : null;
          if (bmp) bmp.bgra.fill(0);
          return 1;
        },
        DrawTextW(dc, text, _cch, rect, format) {
          const state = dcs.get(dc);
          const px = state?.fontPx ?? 18;
          const isCalcRect = (format & DRAW_TEXT_DT.CALCRECT) !== 0;
          const textW = Math.max(px, Array.from(String(text ?? '')).length * px);
          if (isCalcRect) {
            rect.right = rect.left + textW;
            rect.bottom = rect.top + px;
            return px;
          }
          const bmp = state ? bitmaps.get(state.hBmp) : null;
          if (bmp) {
            const ratio =
              state.family in inkRatioByFamily ? inkRatioByFamily[state.family] : defaultInkRatio;
            const totalPixels = bmp.w * bmp.h;
            const targetInk = Math.floor(totalPixels * ratio);
            for (let i = 0; i < targetInk && i < totalPixels; i++) {
              const off = i * 4;
              bmp.bgra[off] = 255;
              bmp.bgra[off + 1] = 255;
              bmp.bgra[off + 2] = 255;
              bmp.bgra[off + 3] = 255;
            }
          }
          return rect.bottom - rect.top;
        },
      },
    };

    return { api, createFontCalls, activeFonts, deletedObjects };
  }

  const screenDC = 1;

  // 1. 校验字体族顺序与 CreateFontW 全部关键参数（GB2312_CHARSET=134, FW_BOLD=700, OUT_TT_ONLY_PRECIS=7）
  {
    const mock = createFontAndInkMock({
      failFamilies: new Set(['Microsoft YaHei', 'Microsoft YaHei UI', 'SimHei', 'SimSun']),
    });
    const hFont = createDrawTextFontGDI(mock.api, 40);
    assert.ok(hFont > 0, '前 4 字体族创建失败后应回落至第 5 个 Segoe UI');
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei', 'Microsoft YaHei UI', 'SimHei', 'SimSun', 'Segoe UI']
    );
    for (const c of mock.createFontCalls) {
      assert.equal(c.cHeight, -40);
      assert.equal(c.cWeight, 700, 'weight 必须为 FW_BOLD(700)');
      assert.equal(c.iCharSet, 134, 'lfCharSet 必须为 GB2312_CHARSET(134)');
      assert.equal(c.iOutPrecision, 7, 'outPrecision 必须为 OUT_TT_ONLY_PRECIS(7)');
      assert.equal(c.iClipPrecision, 0);
      assert.equal(c.iQuality, 4, 'quality 应保持 ANTIALIASED_QUALITY(4)');
      assert.equal(c.iPitchAndFamily, 0x20, 'pitchAndFamily 应保持 DEFAULT_PITCH | FF_SWISS');
    }
    mock.api.gdi32.DeleteObject(hFont);
  }

  // 2. measureDrawTextGDI 使用相同字体参数且命中首选 Microsoft YaHei
  {
    const mock = createFontAndInkMock();
    const m = measureDrawTextGDI(mock.api, screenDC, { text: '中文标题', fontSize: 40 });
    assert.equal(m.height, 60);
    assert.equal(mock.createFontCalls.length, 1);
    assert.equal(mock.createFontCalls[0].pszFaceName, 'Microsoft YaHei');
    assert.equal(mock.createFontCalls[0].iCharSet, 134);
    assert.equal(mock.createFontCalls[0].cWeight, 700);
    assert.equal(mock.createFontCalls[0].iOutPrecision, 7);
    assert.equal(mock.activeFonts.size, 0, 'measureDrawTextGDI 必须释放 HFONT');
  }

  // 3. 含非 ASCII 文本且首字体墨迹占比 <0.5%（空白）时，自动换下一字体族重试一次并采用有墨迹的掩码
  {
    const mock = createFontAndInkMock({
      inkRatioByFamily: {
        'Microsoft YaHei': 0,
        'Microsoft YaHei UI': 0.18,
      },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: '中文渲染测试', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array);
    assert.equal(res.height, 60);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei', 'Microsoft YaHei UI'],
      '墨迹过低时应按顺序换下一字体族重试一次'
    );
    assert.ok(
      computeMaskInkRatio(res.mask) >= 0.15,
      `重试成功应返回第二字体族的有墨迹掩码，实际占比=${computeMaskInkRatio(res.mask)}`
    );
    assert.equal(mock.activeFonts.size, 0, '重试后所有 HFONT 必须全部释放无泄漏');
  }

  // 4. 若首位字体族 CreateFontW 失败、次位 Microsoft YaHei UI 墨迹 <0.5%，应从下一位 SimHei 重试
  {
    const mock = createFontAndInkMock({
      failFamilies: new Set(['Microsoft YaHei']),
      inkRatioByFamily: {
        'Microsoft YaHei UI': 0.001,
        SimHei: 0.22,
      },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: '中文回退链', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei', 'Microsoft YaHei UI', 'SimHei']
    );
    assert.ok(computeMaskInkRatio(res.mask) >= 0.2);
    assert.equal(mock.activeFonts.size, 0);
  }

  // 5. 换下一字体族重试一次后仍低于 0.5%：只重试一次（不再继续试第 3 字体族），保留掩码且绝不 return null 触发 5x7 fallback
  {
    const mock = createFontAndInkMock({
      inkRatioByFamily: {
        'Microsoft YaHei': 0,
        'Microsoft YaHei UI': 0,
        SimHei: 0.3,
      },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: '全空白中文', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array, '重试后仍低必须保留掩码对象而非 null');
    assert.equal(res.height, 60);
    assert.equal(computeMaskInkRatio(res.mask), 0);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei', 'Microsoft YaHei UI'],
      '仅重试一次，不得继续尝试第 3 字体族 SimHei'
    );
    assert.equal(mock.activeFonts.size, 0);

    // 端到端验证 buildDrawPixelsBGRA 保留该掩码而不回退到 5x7 fallback
    const shape = {
      type: 'text',
      x: 10,
      y: 10,
      text: '全空白中文',
      fontSize: 40,
      measuredWidth: res.width,
      measuredHeight: 60,
      colorRgb: [255, 255, 255],
      alpha: 255,
    };
    const bounds = { x: 0, y: 0, width: res.width + 40, height: 100 };
    const pixels = buildDrawPixelsBGRA({
      bounds,
      shapes: [shape],
      textRasterizer: () => res,
    });
    assert.equal(
      measureRenderedInkBounds(pixels, bounds.width, bounds.height),
      null,
      '保留空掩码不应触发 5x7 fallback 画出方块字'
    );
  }

  // 6. 首字体墨迹为 0.2%（<0.5%）而重试字体为 0% 时，保留墨迹更高的首掩码
  {
    const mock = createFontAndInkMock({
      inkRatioByFamily: {
        'Microsoft YaHei': 0.002,
        'Microsoft YaHei UI': 0,
      },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: '微弱墨迹', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei', 'Microsoft YaHei UI']
    );
    assert.ok(computeMaskInkRatio(res.mask) > 0, '重试结果更差时应保留首次更高墨迹掩码');
    assert.equal(mock.activeFonts.size, 0);
  }

  // 7. 含非 ASCII 文本但首字体墨迹占比正常（>=0.5%）时，不触发重试
  {
    const mock = createFontAndInkMock({
      inkRatioByFamily: { 'Microsoft YaHei': 0.12 },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: '正常中文', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei'],
      '墨迹占比达标时不应重试'
    );
    assert.equal(mock.activeFonts.size, 0);
  }

  // 8. 纯 ASCII 文本即使墨迹占比 <0.5% 也不触发字体族重试
  {
    const mock = createFontAndInkMock({
      inkRatioByFamily: { 'Microsoft YaHei': 0 },
    });
    const res = rasterizeDrawTextMaskGDI(mock.api, screenDC, { text: 'ASCII . -', fontSize: 40 });
    assert.ok(res && res.mask instanceof Uint8Array);
    assert.deepEqual(
      mock.createFontCalls.map((c) => c.pszFaceName),
      ['Microsoft YaHei'],
      '纯 ASCII 文本不应触发非 ASCII 墨迹自检重试'
    );
    assert.equal(mock.activeFonts.size, 0);
  }
});

test('fontfix6：native measure width=217（fontSize=40 全文）走 estimate 下限放大 bounds、rasterize maxWidth>=estimate、多组 bounds 与 x=600 位置精确（lx≈598）', () => {
  assert.equal(BUILD_ID, '2026-12-30-fontfix6');

  const fullText = '圆面积 S=πr², r=√2';
  const fontSize = 40;
  const formulaH40 = Math.ceil(fontSize * 1.4) + 4; // 60
  const est = estimateTextBox(fullText, fontSize);
  assert.ok(est.width >= 500, `前提：fontSize=40 全文 estimate 宽度应约 550（实际 ${est.width}）`);
  assert.ok(217 < est.width * 0.7, `前提：217 必须小于 estimate*0.7 (${est.width * 0.7})`);

  // 1. measureDrawText：native 返回 width=217, height=60 时，width 取 estimate 宽度（>= estimate*0.7），height 恒 60
  {
    const measured = measureDrawText(fullText, fontSize, {
      native: {
        measureDrawText: () => ({ width: 217, height: formulaH40 }),
      },
    });
    assert.equal(measured.width, est.width, 'native width=217 (< 70% estimate) 应放大为 estimate 宽度');
    assert.ok(measured.width >= est.width * 0.7);
    assert.equal(measured.height, formulaH40);
    assert.equal(measured.fontSize, fontSize);

    // 正常宽度（>= 70% estimate）保持 native 原值
    const normalW = Math.ceil(est.width * 0.8);
    const measuredNormal = measureDrawText(fullText, fontSize, {
      native: {
        measureDrawText: () => ({ width: normalW, height: formulaH40 }),
      },
    });
    assert.equal(measuredNormal.width, normalW);
    assert.equal(measuredNormal.height, formulaH40);
  }

  // 2. computeShapeBounds：即使 shape 携带小 measuredWidth=217，text bounds left 仍为 x-2 且 right 按 estimate 放大
  {
    const b = computeShapeBounds({
      type: 'text',
      x: 600,
      y: 200,
      text: fullText,
      fontSize,
      measuredWidth: 217,
      measuredHeight: formulaH40,
    });
    assert.equal(b.left, 598, 'text bounds left 必须严格为 x-2');
    assert.equal(b.top, 198, 'text bounds top 必须严格为 y-2');
    assert.equal(b.right, 600 + est.width + 4, 'text bounds right 必须按 estimate 宽度放大');
    assert.equal(b.bottom, 200 + formulaH40 + 4);
  }

  // 3. drawTextOnBuffer / buildDrawPixelsBGRA：即便显式传入窄 bounds，rasterize maxWidth 也不得小于 estimate 宽度，
  //    且保留 native 掩码（高度压扁如 15px 时 pad 到公式高度 60，绝不走 5x7 fallback）
  {
    const receivedOpts = [];
    const shape = {
      type: 'text',
      x: 600,
      y: 200,
      text: fullText,
      fontSize,
      measuredWidth: 217,
      measuredHeight: formulaH40,
      colorRgb: [255, 0, 0],
      alpha: 255,
    };
    const tightBounds = { x: 598, y: 198, width: 223, height: 66 };
    const sentinelMask = new Uint8Array(217 * 15);
    sentinelMask.fill(255);
    let reportedDims = null;
    const pixels = buildDrawPixelsBGRA({
      bounds: tightBounds,
      shapes: [shape],
      textRasterizer: (_text, opts) => {
        receivedOpts.push(opts);
        return { width: 217, height: 15, mask: sentinelMask };
      },
      onTextRasterized: (_ref, dims) => {
        reportedDims = dims;
      },
    });
    assert.equal(receivedOpts.length, 1);
    assert.ok(
      receivedOpts[0].maxWidth >= est.width,
      `rasterize maxWidth(${receivedOpts[0].maxWidth}) 不得小于 estimate 宽度(${est.width})`
    );
    assert.deepEqual(
      reportedDims,
      { width: 217, height: formulaH40 },
      '保留 native 掩码宽度并将压扁高度 15 pad 到公式高度 60'
    );
    const ink = measureRenderedInkBounds(pixels, tightBounds.width, tightBounds.height);
    assert.ok(ink && ink.minX === 2, `单组 text 在紧致 bounds 中应从 lx=2 起绘，实际 minX=${ink?.minX}`);
  }

  // 4. 端到端 drawManager（单组 + 多组 collectAllShapes）：
  //    模拟 native measure 返回 width=217, height=60，rasterizer 按 maxWidth 正常绘制 520x60 native 掩码（不被 217 裁小）；
  //    验证：
  //    a) measuredWidth >= estimate * 0.7、height 恒 60、rasterize maxWidth >= estimate；
  //    b) 多组场景（组 1 形状把合并 bounds.x 拉到 2）下，x=600 的文字像素精确落在 buffer 内 lx=598（屏幕 x=600），绝不偏移到 x≈60；
  //    c) 再加更左组（bounds.x=0）及清除其他组后，文字屏幕位置始终稳落在 x=600。
  {
    const { native: baseNative, calls } = createDrawNativeStub();
    const rasterizerMaxWidths = [];
    const nativeFullMaskW = 520;
    const nativeStub = {
      ...baseNative,
      getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      measureDrawText({ text, fontSize: fs }) {
        if (text === fullText && fs === fontSize) {
          return { width: 217, height: formulaH40 };
        }
        return { width: estimateTextBox(text, fs).width, height: computeDrawTextLineHeight(fs) };
      },
      renderDrawOverlay(hwnd, opts) {
        const textRasterizer = (text, rasterOpts = {}) => {
          rasterizerMaxWidths.push({ text, maxWidth: rasterOpts.maxWidth, maxHeight: rasterOpts.maxHeight });
          const w = Math.min(rasterOpts.maxWidth, nativeFullMaskW);
          const h = formulaH40;
          const mask = new Uint8Array(w * h);
          // 顶部行留白、主体从 tx=0..w-1 全部点亮，便于精确检测像素水平起止与宽度
          for (let y = 10; y < h - 10; y++) {
            mask.fill(255, y * w, (y + 1) * w);
          }
          return { width: w, height: h, mask };
        };
        const pixels =
          typeof opts.renderPixels === 'function' ? opts.renderPixels(textRasterizer) : opts.pixels;
        calls.push({
          op: 'renderDrawOverlay',
          hwnd,
          x: opts.x,
          y: opts.y,
          width: opts.width,
          height: opts.height,
          shapes: opts.shapes,
          pixels,
        });
        return true;
      },
    };

    const drawManager = createDrawManager({ native: nativeStub });
    try {
      // 4a. 单组绘制 x=600, y=200
      const rSingle = drawManager.draw({
        id: 'text_x600',
        shapes: [{ type: 'text', x: 600, y: 200, text: fullText, fontSize, color: '#ef4444' }],
      });
      assert.equal(rSingle.statusCode, 200);
      assert.equal(rSingle.body.build, '2026-12-30-fontfix6');
      assert.equal(rSingle.body.texts.length, 1);
      assert.equal(rSingle.body.texts[0].height, formulaH40, 'height 必须恒为 60');
      assert.equal(rSingle.body.texts[0].width, nativeFullMaskW, '未受 217 裁切，保留完整 520px native 掩码');

      const storedSingle = drawManager.getActiveGroups().find((g) => g.id === 'text_x600').shapes[0];
      assert.equal(storedSingle.measuredWidth, est.width);
      assert.ok(storedSingle.measuredWidth >= est.width * 0.7, 'measuredWidth 必须 >= estimate*0.7');
      assert.equal(storedSingle.measuredHeight, formulaH40);

      const singleRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.equal(singleRender.x, 598, '单组 text bounds.x 必须为 x-2=598');
      assert.equal(singleRender.y, 198, '单组 text bounds.y 必须为 y-2=198');
      assert.ok(
        singleRender.width >= est.width + 6,
        `bounds.width(${singleRender.width}) 必须按 estimate(${est.width}) 放大`
      );
      assert.ok(
        rasterizerMaxWidths.slice(-1)[0].maxWidth >= est.width,
        '单组 rasterize maxWidth 不得小于 estimate 宽度'
      );

      // 校验单组文字像素在屏幕坐标系落在 x=600（buffer 内 lx=2）
      const singleInk = measureRenderedInkBounds(singleRender.pixels, singleRender.width, singleRender.height);
      assert.ok(singleInk);
      assert.equal(singleInk.minX, 2, '单组 buffer 内文字左缘 lx 应为 2');
      assert.equal(singleRender.x + singleInk.minX, 600, '单组文字屏幕左缘应精确落在 x=600');

      // 4b. 加入另一组位于左侧的图形（rect x=6, y=100, strokeWidth=3 -> pad=4 -> left=2），
      //     合并 bounds.x=2，核 collectAllShapes 多组 bounds 与 lx 计算：x=600 文字在 buffer 内应落在 lx=598！
      const rOther = drawManager.draw({
        id: 'left_anchor_group',
        shapes: [
          {
            type: 'rect',
            x: 6,
            y: 100,
            width: 30,
            height: 30,
            strokeWidth: 3,
            color: '#2563eb',
          },
        ],
      });
      assert.equal(rOther.statusCode, 200);

      const multiRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.equal(multiRender.x, 2, '多组合并 bounds.x 应由左侧组拉至 2');
      assert.ok(
        multiRender.x + multiRender.width >= 600 + est.width + 4,
        '多组合并 bounds 右缘必须完整包住 x=600 的放大后 text bounds'
      );
      assert.ok(
        rasterizerMaxWidths.slice(-1)[0].maxWidth >= est.width,
        '多组 rasterize maxWidth 不得小于 estimate 宽度'
      );

      // 在 y=200 + 25（纯文字主行，避开 y=100..130 的左侧 rect）扫描红色文字像素
      const textRowY = 200 + 25 - multiRender.y;
      let textMinLx = Infinity;
      let textMaxLx = -1;
      for (let x = 0; x < multiRender.width; x++) {
        const px = readPixelBGRA(multiRender.pixels, multiRender.width, x, textRowY);
        if (px.a > 200 && px.r > 200 && px.b < 100) {
          if (x < textMinLx) textMinLx = x;
          if (x > textMaxLx) textMaxLx = x;
        }
      }
      assert.equal(
        textMinLx,
        598,
        `多组 bounds.x=2 时，x=600 文字像素在 buffer 内必须从 lx=598 开始（实际 ${textMinLx}）`
      );
      assert.equal(
        multiRender.x + textMinLx,
        600,
        '多组下文字屏幕 X 坐标必须精确落在 x=600，不受其他组形状偏移影响'
      );
      assert.equal(
        textMaxLx - textMinLx + 1,
        nativeFullMaskW,
        `多组下文字渲染像素宽度必须为完整 ${nativeFullMaskW}px，不被 bounds 裁小`
      );
      // 确认 x≈60 处（buffer 内 lx=58）绝无误偏移文字像素
      const wrongPosPx = readPixelBGRA(multiRender.pixels, multiRender.width, 58, textRowY);
      assert.equal(wrongPosPx.a, 0, 'x≈60 处不得出现被错位的文字像素');

      // 4c. 再加入更左侧组（x=0 裁剪到 bounds.x=0），验证屏幕 X 仍精确为 600（buffer lx=600）
      drawManager.draw({
        id: 'origin_group',
        shapes: [{ type: 'rect', x: 0, y: 10, width: 20, height: 20, color: '#22c55e' }],
      });
      const originRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.equal(originRender.x, 0);
      const originRowY = 200 + 25 - originRender.y;
      let originMinLx = Infinity;
      for (let x = 0; x < originRender.width; x++) {
        const px = readPixelBGRA(originRender.pixels, originRender.width, x, originRowY);
        if (px.a > 200 && px.r > 200 && px.b < 100) {
          originMinLx = x;
          break;
        }
      }
      assert.equal(originMinLx, 600, 'bounds.x=0 时 buffer lx 应为 600');
      assert.equal(originRender.x + originMinLx, 600, 'bounds.x=0 时屏幕 X 仍精确为 600');

      // 4d. 清除其他两组后，恢复单组 bounds.x=598、lx=2，屏幕 X 仍精确为 600
      drawManager.clear({ id: 'left_anchor_group' });
      drawManager.clear({ id: 'origin_group' });
      const restoredRender = calls.filter((c) => c.op === 'renderDrawOverlay').slice(-1)[0];
      assert.equal(restoredRender.x, 598);
      const restoredInk = measureRenderedInkBounds(
        restoredRender.pixels,
        restoredRender.width,
        restoredRender.height
      );
      assert.ok(restoredInk);
      assert.equal(restoredInk.minX, 2);
      assert.equal(restoredRender.x + restoredInk.minX, 600);
    } finally {
      drawManager.dispose();
    }
  }
});
