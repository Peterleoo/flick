import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDrawPixelsBGRA,
  computeDrawBounds,
  createDrawManager,
  DEFAULT_DRAW_COLOR_RGB,
  DEFAULT_DRAW_TTL_MS,
  DrawValidationError,
  MAX_DRAW_GROUPS,
  MAX_DRAW_TTL_MS,
  normalizeDrawShape,
  parseDrawColor,
  summarizeDrawShape,
  validateDrawRequest,
} from '../src/draw.mjs';
import { createIndicator, OVERLAY_EX_STYLE } from '../src/indicator.mjs';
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
