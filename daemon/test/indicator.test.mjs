import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBannerPosition,
  computeBorderRects,
  computeCursorRingRect,
  computeIndicatorView,
  createIndicator,
  DEFAULT_BORDER_THICKNESS_PX,
  DEFAULT_RING_LABEL,
  DEFAULT_RING_OFFSET_GAP_PX,
  DEFAULT_RING_PADDING_PX,
  DEFAULT_RING_RADIUS_PX,
  DEFAULT_RING_THICKNESS_PX,
  formatBannerText,
  formatTrayTooltip,
  INDICATOR_COLORS,
  INDICATOR_STATES,
  MAX_TRAY_TOOLTIP_LENGTH,
  OVERLAY_EX_STYLE,
  truncateGoal,
  WS_EX,
} from '../src/indicator.mjs';
import {
  buildRingPixelsBGRA,
  createNative,
  extractTextMaskFromBGRA,
  recenterTextMask,
} from '../src/native.mjs';
import { SafetyManager, VK_ESCAPE } from '../src/safety.mjs';
import { createObserver } from '../src/observe.mjs';
import { createInjector } from '../src/inject.mjs';
import { createActRunner } from '../src/act.mjs';
import { createWindowManager } from '../src/window.mjs';
import { createDaemonServer, listenDaemonServer } from '../src/server.mjs';

function createFakeTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    tasks,
    setTimeoutFn(fn, delay) {
      const id = nextId++;
      tasks.set(id, { id, fn, delay, cleared: false });
      return id;
    },
    clearTimeoutFn(id) {
      const task = tasks.get(id);
      if (task) {
        task.cleared = true;
        tasks.delete(id);
      }
    },
    fireLatest() {
      const list = Array.from(tasks.values());
      if (list.length === 0) return false;
      const latest = list[list.length - 1];
      tasks.delete(latest.id);
      latest.fn();
      return true;
    },
    fireAll() {
      const list = Array.from(tasks.values());
      tasks.clear();
      for (const task of list) {
        task.fn();
      }
      return list.length;
    },
    pendingCount() {
      return tasks.size;
    },
  };
}

function createNativeIndicatorStub({
  throwOn = new Set(),
  cursorPos = { x: 500, y: 300 },
  withMoveOverlay = true,
} = {}) {
  const calls = [];
  let nextHwnd = 1000;
  let currentCursor = { ...cursorPos };

  function maybeThrow(name) {
    if (throwOn.has(name) || throwOn.has('*')) {
      throw new Error(`mock win32 failure: ${name}`);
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
    getCursorPos() {
      calls.push({ op: 'getCursorPos' });
      maybeThrow('getCursorPos');
      return { x: currentCursor.x, y: currentCursor.y };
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
    renderBannerOverlay(hwnd, opts) {
      calls.push({ op: 'renderBannerOverlay', hwnd, opts });
      maybeThrow('renderBannerOverlay');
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

  if (withMoveOverlay) {
    native.moveOverlayWindow = (hwnd, opts) => {
      calls.push({ op: 'moveOverlayWindow', hwnd, opts });
      maybeThrow('moveOverlayWindow');
      return true;
    };
  }

  return {
    calls,
    native,
    setCursorPos(x, y) {
      currentCursor = { x, y };
    },
  };
}

test('纯逻辑：goal 截断、空白归一化、代理对不拆断与审批浮窗/托盘文案', () => {
  // 空值与纯空白
  assert.equal(truncateGoal(''), '');
  assert.equal(truncateGoal('   \n\t  '), '');
  assert.equal(truncateGoal(null), '');
  assert.equal(truncateGoal(undefined), '');

  // 空白归一化与长度截断
  assert.equal(truncateGoal('  打开\n\t浏览器   搜索  ', 20), '打开 浏览器 搜索');
  const longGoal = '甲乙丙丁戊己庚辛壬癸'.repeat(6);
  const truncated = truncateGoal(longGoal, 12);
  assert.equal(Array.from(truncated).length, 12);
  assert.equal(truncated.endsWith('…'), true);

  // Emoji 代理对不被拆断
  const emojiGoal = '😀'.repeat(10);
  const emojiCut = truncateGoal(emojiGoal, 5);
  assert.equal(emojiCut, '😀😀😀😀…');

  // 浮窗已简化为仅高风险审批时显示
  assert.equal(formatBannerText('acting', ''), '');
  assert.equal(formatBannerText('acting', '整理下载目录'), '');
  assert.equal(formatBannerText('idle', 'anything'), '');
  assert.equal(formatBannerText('idle-keep', 'anything'), '');
  assert.equal(formatBannerText('stopped', 'anything'), '');
  assert.equal(formatBannerText('approval', ''), 'Flick 待审批 · 按 Esc 急停');
  assert.equal(formatBannerText('approval', '点击提交'), '待审批: 点击提交 · 按 Esc 急停');

  // 托盘 tooltip 状态区分且永不超过 127 个 UTF-16 码元；idle-keep 保持空闲文案
  assert.equal(formatTrayTooltip('idle'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('idle-keep', '上次动作'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('acting'), 'Flick - 执行中');
  assert.equal(formatTrayTooltip('acting', '写文档'), 'Flick - 执行中: 写文档');
  assert.equal(formatTrayTooltip('approval', '删除文件'), 'Flick - 待审批: 删除文件');
  assert.equal(formatTrayTooltip('stopped'), 'Flick - 急停');

  const hugeTooltip = formatTrayTooltip('acting', '超长目标😀'.repeat(50));
  assert.ok(hugeTooltip.length <= MAX_TRAY_TOOLTIP_LENGTH);
});

test('纯逻辑：五状态视图模型、overlay 扩展样式、四边矩形、光标圆环矩形与审批浮窗坐标', () => {
  assert.deepEqual(INDICATOR_STATES, ['idle', 'idle-keep', 'acting', 'approval', 'stopped']);

  // 必须严格包含 5 个 click-through / 不抢焦点 / 不进任务栏样式位
  const expectedEx =
    WS_EX.LAYERED | WS_EX.TRANSPARENT | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE;
  assert.equal(OVERLAY_EX_STYLE, expectedEx);

  // idle：仅托盘绿点，无任何 overlay
  const idleView = computeIndicatorView('idle');
  assert.equal(idleView.tray.visible, true);
  assert.equal(idleView.tray.tone, 'idle');
  assert.deepEqual(idleView.tray.colorRgb, INDICATOR_COLORS.idle);
  assert.equal(idleView.border.visible, false);
  assert.equal(idleView.cursorRing.visible, false);
  assert.equal(idleView.banner.visible, false);

  // idle-keep：托盘保持空闲绿，四周框与光标圆环保持浅蓝/灰蓝，无浮窗
  const keepView = computeIndicatorView('idle-keep');
  assert.equal(keepView.tray.tone, 'idle');
  assert.deepEqual(keepView.tray.colorRgb, INDICATOR_COLORS.idle);
  assert.equal(keepView.tray.tooltip, 'Flick - 空闲');
  assert.equal(keepView.border.visible, true);
  assert.deepEqual(keepView.border.colorRgb, INDICATOR_COLORS['idle-keep']);
  assert.equal(keepView.border.exStyle, OVERLAY_EX_STYLE);
  assert.equal(keepView.cursorRing.visible, true);
  assert.deepEqual(keepView.cursorRing.colorRgb, INDICATOR_COLORS['idle-keep']);
  assert.equal(keepView.cursorRing.radiusPx, DEFAULT_RING_RADIUS_PX);
  assert.ok(
    DEFAULT_RING_RADIUS_PX * 2 >= 64 && DEFAULT_RING_RADIUS_PX * 2 <= 76,
    '默认圆环直径应在 64-76px 区间'
  );
  assert.equal(keepView.cursorRing.thicknessPx, DEFAULT_RING_THICKNESS_PX);
  assert.equal(keepView.cursorRing.offsetGapPx, DEFAULT_RING_OFFSET_GAP_PX);
  assert.equal(keepView.cursorRing.label, DEFAULT_RING_LABEL);
  assert.equal(keepView.cursorRing.label, 'Peter');
  assert.equal(keepView.cursorRing.exStyle, OVERLAY_EX_STYLE);
  assert.equal(keepView.banner.visible, false);

  // acting：蓝框 + 蓝环，不显示浮窗
  const actingView = computeIndicatorView('acting', '填写表格');
  assert.equal(actingView.border.visible, true);
  assert.equal(actingView.border.thicknessPx, DEFAULT_BORDER_THICKNESS_PX);
  assert.equal(actingView.border.exStyle, OVERLAY_EX_STYLE);
  assert.deepEqual(actingView.border.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(actingView.cursorRing.visible, true);
  assert.deepEqual(actingView.cursorRing.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(actingView.cursorRing.label, 'Peter');
  assert.equal(actingView.banner.visible, false);
  assert.equal(actingView.banner.text, '');

  // approval：橙框 + 橙环 + 审批浮窗
  const approvalView = computeIndicatorView('approval', '确认支付');
  assert.equal(approvalView.border.visible, true);
  assert.deepEqual(approvalView.border.colorRgb, INDICATOR_COLORS.approval);
  assert.notDeepEqual(approvalView.border.colorRgb, actingView.border.colorRgb);
  assert.equal(approvalView.cursorRing.visible, true);
  assert.deepEqual(approvalView.cursorRing.colorRgb, INDICATOR_COLORS.approval);
  assert.equal(approvalView.cursorRing.label, 'Peter');
  assert.equal(approvalView.banner.visible, true);
  assert.equal(approvalView.banner.text, '待审批: 确认支付 · 按 Esc 急停');

  // stopped：红框 + 红环，无浮窗，托盘红色
  const stoppedView = computeIndicatorView('stopped');
  assert.equal(stoppedView.border.visible, true);
  assert.deepEqual(stoppedView.border.colorRgb, INDICATOR_COLORS.stopped);
  assert.equal(stoppedView.cursorRing.visible, true);
  assert.deepEqual(stoppedView.cursorRing.colorRgb, INDICATOR_COLORS.stopped);
  assert.equal(stoppedView.cursorRing.label, 'Peter');
  assert.equal(stoppedView.banner.visible, false);
  assert.deepEqual(stoppedView.tray.colorRgb, INDICATOR_COLORS.stopped);

  assert.throws(() => computeIndicatorView('unknown_state'), RangeError);

  // 四边边框矩形互不重叠且完整包住 1920x1080
  const rects = computeBorderRects({ x: 0, y: 0, width: 1920, height: 1080 }, 4);
  assert.deepEqual(rects, [
    { edge: 'top', x: 0, y: 0, width: 1920, height: 4 },
    { edge: 'bottom', x: 0, y: 1076, width: 1920, height: 4 },
    { edge: 'left', x: 0, y: 4, width: 4, height: 1072 },
    { edge: 'right', x: 1916, y: 4, width: 4, height: 1072 },
  ]);

  // 光标圆环位置计算：默认在光标右侧（中心偏移 = 环半径 + 14px，与光标不重叠）
  const defaultSize = (DEFAULT_RING_RADIUS_PX + DEFAULT_RING_PADDING_PX) * 2;
  const defaultHalf = defaultSize / 2;
  const defaultCenterOffset = DEFAULT_RING_RADIUS_PX + DEFAULT_RING_OFFSET_GAP_PX;
  const screen1080 = { x: 0, y: 0, width: 1920, height: 1080 };

  const rightRect = computeCursorRingRect({ x: 500, y: 300 }, { screenRect: screen1080 });
  assert.deepEqual(rightRect, {
    x: 500 + defaultCenterOffset - defaultHalf,
    y: 300 - defaultHalf,
    width: defaultSize,
    height: defaultSize,
    side: 'right',
  });
  // 验证圆环中心在光标右方（半径+14px）且外圆左边缘不与光标重叠
  const rightRingCenterX = rightRect.x + defaultHalf;
  assert.equal(rightRingCenterX - 500, DEFAULT_RING_RADIUS_PX + DEFAULT_RING_OFFSET_GAP_PX);
  assert.equal(rightRingCenterX - DEFAULT_RING_RADIUS_PX, 500 + DEFAULT_RING_OFFSET_GAP_PX);

  // 右边缘临界：刚好不超出 1920 时仍在右侧，再右移 1px 自动翻到光标左侧避免出屏
  const maxRightCursorX = 1920 - defaultSize - (defaultCenterOffset - defaultHalf);
  const edgeRight = computeCursorRingRect(
    { x: maxRightCursorX, y: 300 },
    { screenRect: screen1080 }
  );
  assert.equal(edgeRight.side, 'right');
  assert.equal(edgeRight.x + edgeRight.width, 1920);

  const flippedLeft = computeCursorRingRect(
    { x: maxRightCursorX + 1, y: 300 },
    { screenRect: screen1080 }
  );
  assert.equal(flippedLeft.side, 'left');
  assert.equal(flippedLeft.x, maxRightCursorX + 1 - defaultCenterOffset - defaultHalf);
  assert.ok(flippedLeft.x + flippedLeft.width <= 1920, '翻转到左侧后不得超出屏幕右边缘');
  assert.equal(
    maxRightCursorX + 1 - (flippedLeft.x + defaultHalf + DEFAULT_RING_RADIUS_PX),
    DEFAULT_RING_OFFSET_GAP_PX,
    '翻转到左侧后圆环外沿与光标保持 14px 间距不重叠'
  );

  // 光标贴紧最右边缘 (1919, 10) 时向左翻转且垂直钳制在屏幕内
  const cornerRect = computeCursorRingRect({ x: 1919, y: 10 }, { screenRect: screen1080 });
  assert.equal(cornerRect.side, 'left');
  assert.ok(cornerRect.x >= 0 && cornerRect.x + cornerRect.width <= 1920);
  assert.equal(cornerRect.y, 0);

  // 多屏负坐标支持（无 screenRect 与虚拟桌面跨越负坐标）
  assert.deepEqual(
    computeCursorRingRect({ x: -500, y: -120 }, { radius: 34, padding: 2, offsetGap: 14 }),
    {
      x: -500 + 48 - 36,
      y: -120 - 36,
      width: 72,
      height: 72,
      side: 'right',
    }
  );
  const dualScreen = { x: -1920, y: 0, width: 3840, height: 1080 };
  assert.equal(
    computeCursorRingRect({ x: -20, y: 300 }, { screenRect: dualScreen }).side,
    'right',
    '双屏中间边界不应误翻转'
  );
  assert.equal(
    computeCursorRingRect({ x: 1890, y: 300 }, { screenRect: dualScreen }).side,
    'left',
    '双屏最右边缘应翻转到左侧'
  );

  // cursorPos 缺失时安全回退 (0, 0)
  assert.deepEqual(computeCursorRingRect(null, { radius: 10, padding: 2, offsetGap: 14 }), {
    x: 12,
    y: -12,
    width: 24,
    height: 24,
    side: 'right',
  });

  // 右下角避开底部 40px 任务栏（workArea.height = 1040）
  const pos = computeBannerPosition({ x: 0, y: 0, width: 1920, height: 1040 }, 300, 40, 16);
  assert.deepEqual(pos, { x: 1604, y: 984 });
});

test('纯逻辑：buildRingPixelsBGRA 生成透明底抗锯齿圆环 + 环内「Peter」文字预乘 BGRA 像素与多状态色', () => {
  const radius = DEFAULT_RING_RADIUS_PX;
  const thickness = DEFAULT_RING_THICKNESS_PX;
  const size = (radius + DEFAULT_RING_PADDING_PX) * 2;
  const center = size / 2;
  const innerR = radius - thickness;

  // 验证 4 个显示圆环的状态颜色均满足预乘 BGRA 约束、透明底与环内「Peter」文字像素非空
  const activeStates = ['acting', 'idle-keep', 'approval', 'stopped'];
  for (const state of activeStates) {
    const view = computeIndicatorView(state, '测试');
    const colorRgb = view.cursorRing.colorRgb;
    const alpha = view.cursorRing.alpha;
    const buf = buildRingPixelsBGRA({
      size,
      radius,
      thickness,
      colorRgb,
      alpha,
      label: view.cursorRing.label,
    });

    assert.equal(buf.length, size * size * 4);

    const pxAt = (x, y) => {
      const off = (y * size + x) * 4;
      return { b: buf[off], g: buf[off + 1], r: buf[off + 2], a: buf[off + 3] };
    };

    // 四角完全透明（透明底）
    assert.deepEqual(pxAt(0, 0), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(pxAt(size - 1, 0), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(pxAt(0, size - 1), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(pxAt(size - 1, size - 1), { b: 0, g: 0, r: 0, a: 0 });

    // 圆环内部上方/下方无字区域仍保持完全透明底
    assert.deepEqual(pxAt(Math.floor(center), Math.floor(center - innerR + 6)), {
      b: 0,
      g: 0,
      r: 0,
      a: 0,
    });
    assert.deepEqual(pxAt(Math.floor(center), Math.floor(center + innerR - 6)), {
      b: 0,
      g: 0,
      r: 0,
      a: 0,
    });

    // 圆环带中线像素（右侧 x = center + radius - 2）应达到满状态色与准确预乘
    const ringSampleX = Math.floor(center + radius - thickness / 2);
    const ringPx = pxAt(ringSampleX, Math.floor(center));
    assert.equal(ringPx.a, alpha);
    assert.equal(ringPx.b, Math.round((colorRgb[2] * alpha) / 255));
    assert.equal(ringPx.g, Math.round((colorRgb[1] * alpha) / 255));
    assert.equal(ringPx.r, Math.round((colorRgb[0] * alpha) / 255));

    // 统计环内文字像素（dist < innerR - 2）与全图预乘约束
    let innerNonEmptyCount = 0;
    let innerWhiteOutlineCount = 0;
    let partialCount = 0;
    let minTextX = size;
    let maxTextX = -1;
    let minTextY = size;
    let maxTextY = -1;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const px = pxAt(x, y);
        assert.ok(px.b <= px.a && px.g <= px.a && px.r <= px.a, '预乘 BGRA 通道不得超过 alpha');
        if (px.a > 0 && px.a < alpha) partialCount++;
        const dist = Math.hypot(x + 0.5 - center, y + 0.5 - center);
        if (dist < innerR - 2 && px.a > 0) {
          innerNonEmptyCount++;
          if (x < minTextX) minTextX = x;
          if (x > maxTextX) maxTextX = x;
          if (y < minTextY) minTextY = y;
          if (y > maxTextY) maxTextY = y;
          // 白色描边像素的三通道接近且偏亮
          if (px.a > 100 && px.r >= px.a * 0.85 && px.g >= px.a * 0.85 && px.b >= px.a * 0.85) {
            innerWhiteOutlineCount++;
          }
        }
      }
    }

    assert.ok(innerNonEmptyCount > 80, `${state} 环内「Peter」文字绘制像素应非空且清晰`);
    assert.ok(innerWhiteOutlineCount > 20, `${state} 环内文字应包含白色抗锯齿描边保证可读性`);
    assert.ok(partialCount > 0, `${state} 圆环与文字边缘应具备抗锯齿过渡像素`);
    const textCenterX = (minTextX + maxTextX + 1) / 2;
    const textCenterY = (minTextY + maxTextY + 1) / 2;
    assert.ok(Math.abs(textCenterX - center) <= 2, `${state} 文字应水平居中`);
    assert.ok(Math.abs(textCenterY - center) <= 2, `${state} 文字应垂直居中`);
  }

  // 空 label 时环内完全透明
  const emptyLabelBuf = buildRingPixelsBGRA({
    size,
    radius,
    thickness,
    colorRgb: INDICATOR_COLORS.acting,
    alpha: 235,
    label: '',
  });
  const centerOff = (Math.floor(center) * size + Math.floor(center)) * 4;
  assert.equal(emptyLabelBuf[centerOff + 3], 0);

  // GDI 黑底白字掩码提取 + 光学居中 + 合成链路验证
  const rawGdiBgra = Buffer.alloc(size * size * 4);
  // 模拟 GDI 在偏上方绘制一块 12x6 的白色文字墨迹
  for (let y = 10; y < 16; y++) {
    for (let x = 20; x < 32; x++) {
      const off = (y * size + x) * 4;
      rawGdiBgra[off] = 255;
      rawGdiBgra[off + 1] = 255;
      rawGdiBgra[off + 2] = 255;
      rawGdiBgra[off + 3] = 0; // GDI DrawTextW 会把 alpha 字节清零
    }
  }
  const extracted = extractTextMaskFromBGRA(rawGdiBgra, size, size);
  const centeredMask = recenterTextMask(extracted, size, size);
  assert.ok(centeredMask, '非空 GDI 文字掩码应成功居中');
  assert.equal(centeredMask[Math.floor(center) * size + Math.floor(center)], 255);
  assert.equal(centeredMask[12 * size + 25], 0, '旧偏置位置应已被平移至中心');

  const gdiComposited = buildRingPixelsBGRA({
    size,
    radius,
    thickness,
    colorRgb: INDICATOR_COLORS.approval,
    alpha: 235,
    label: 'Peter',
    textMask: centeredMask,
  });
  const gdiCenterOff = (Math.floor(center) * size + Math.floor(center)) * 4;
  assert.ok(gdiComposited[gdiCenterOff + 3] >= 235, 'GDI 掩码合成后中心文字 alpha 应有效且不被清零');
});

test('createIndicator 生命周期：常显边框、光标跟随、按需审批浮窗、idle-keep 超时与重置', () => {
  const timers = createFakeTimers();
  const { native, calls, setCursorPos } = createNativeIndicatorStub({ cursorPos: { x: 500, y: 300 } });
  const warns = [];
  const indicator = createIndicator({
    native,
    logger: { warn: (m) => warns.push(m) },
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  // 1. 启动即注册空闲托盘，不创建任何 overlay 窗口
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(indicator.getState().idleTimerActive, false);
  assert.equal(calls.filter((c) => c.op === 'createTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'createOverlayWindow').length, 0);

  // 2. 进入 acting：仅创建 4 个边框窗 + 1 个光标圆环窗（共 5 个，不建浮窗），样式均为 OVERLAY_EX_STYLE
  indicator.setState('acting', '导出报表');
  assert.equal(indicator.getState().state, 'acting');
  const createdWindows = calls.filter((c) => c.op === 'createOverlayWindow');
  assert.equal(createdWindows.length, 5);
  for (const w of createdWindows) {
    assert.equal(w.opts.exStyle, OVERLAY_EX_STYLE);
  }
  const solidDraws = calls.filter((c) => c.op === 'renderSolidOverlay');
  assert.equal(solidDraws.length, 4);
  assert.deepEqual(solidDraws[0].opts.colorRgb, INDICATOR_COLORS.acting);
  const screen1080 = { x: 0, y: 0, width: 1920, height: 1080 };
  const expectedRingAt = (x, y) => computeCursorRingRect({ x, y }, { screenRect: screen1080 });

  const ringDraws = calls.filter((c) => c.op === 'renderRingOverlay');
  assert.equal(ringDraws.length, 1);
  assert.deepEqual(ringDraws[0].opts.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(ringDraws[0].opts.label, 'Peter');
  assert.equal(ringDraws[0].opts.radius, DEFAULT_RING_RADIUS_PX);
  const initExpected = expectedRingAt(500, 300);
  assert.equal(ringDraws[0].opts.x, initExpected.x);
  assert.equal(ringDraws[0].opts.y, initExpected.y);
  assert.equal(calls.filter((c) => c.op === 'renderBannerOverlay').length, 0);

  // 3. 光标未动时 pollCursorNow 不触发重绘也不触发移动；光标移动后仅走轻量 moveOverlayWindow（含右侧偏移与右边缘翻转）
  const movesBefore = calls.filter((c) => c.op === 'moveOverlayWindow').length;
  indicator.pollCursorNow();
  assert.equal(calls.filter((c) => c.op === 'moveOverlayWindow').length, movesBefore);
  assert.equal(calls.filter((c) => c.op === 'renderRingOverlay').length, 1);

  setCursorPos(640, 420);
  indicator.pollCursorNow();
  let moveCalls = calls.filter((c) => c.op === 'moveOverlayWindow');
  assert.equal(moveCalls.length, 1);
  const movedRight = expectedRingAt(640, 420);
  assert.equal(movedRight.side, 'right');
  assert.deepEqual(moveCalls[0].opts, { x: movedRight.x, y: movedRight.y });
  assert.equal(calls.filter((c) => c.op === 'renderRingOverlay').length, 1);

  // 光标贴近 1920 屏幕右边缘时，轻量 moveOverlayWindow 自动翻到光标左侧避免出屏
  setCursorPos(1890, 420);
  indicator.pollCursorNow();
  moveCalls = calls.filter((c) => c.op === 'moveOverlayWindow');
  assert.equal(moveCalls.length, 2);
  const movedFlip = expectedRingAt(1890, 420);
  assert.equal(movedFlip.side, 'left');
  assert.deepEqual(moveCalls[1].opts, { x: movedFlip.x, y: movedFlip.y });
  assert.ok(movedFlip.x + movedFlip.width <= 1920);
  assert.equal(calls.filter((c) => c.op === 'renderRingOverlay').length, 1);

  // 4. acting -> idle 自动转入 idle-keep（浅蓝/灰蓝边框与圆环），托盘保持空闲绿，启动 30s 倒计时
  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle-keep');
  assert.equal(indicator.getState().idleTimerActive, true);
  assert.equal(timers.pendingCount(), 1);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, 0);
  const keepBorder = calls.filter((c) => c.op === 'renderSolidOverlay').slice(-1)[0];
  assert.deepEqual(keepBorder.opts.colorRgb, INDICATOR_COLORS['idle-keep']);
  const keepRing = calls.filter((c) => c.op === 'renderRingOverlay').slice(-1)[0];
  assert.deepEqual(keepRing.opts.colorRgb, INDICATOR_COLORS['idle-keep']);
  const keepTray = calls.filter((c) => c.op === 'updateTrayIcon').slice(-1)[0];
  assert.equal(keepTray.opts.tooltip, 'Flick - 空闲');
  assert.deepEqual(keepTray.opts.colorRgb, INDICATOR_COLORS.idle);

  // idle-keep 期间光标继续跟随
  setCursorPos(700, 460);
  indicator.pollCursorNow();
  assert.equal(calls.filter((c) => c.op === 'moveOverlayWindow').length, 3);

  // 5. idle-keep 期间来新动作：清除旧计时器，切回蓝色执行态；完成后重新计时
  indicator.setState('acting', '第二步');
  assert.equal(indicator.getState().state, 'acting');
  assert.equal(indicator.getState().idleTimerActive, false);
  assert.equal(timers.pendingCount(), 0);

  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle-keep');
  assert.equal(timers.pendingCount(), 1);

  // 6. 空闲保持超时到期：自动回 idle 并隐藏全部 5 个窗口
  assert.equal(timers.fireLatest(), true);
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(indicator.getState().idleTimerActive, false);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, 5);

  // 7. 进入 approval：按需创建第 6 个窗口（审批浮窗），绘制橙框 + 橙环 + 浮窗
  indicator.setState('approval', '点击删除');
  assert.equal(indicator.getState().state, 'approval');
  assert.equal(calls.filter((c) => c.op === 'createOverlayWindow').length, 6);
  const approvalBorder = calls.filter((c) => c.op === 'renderSolidOverlay').slice(-1)[0];
  assert.deepEqual(approvalBorder.opts.colorRgb, INDICATOR_COLORS.approval);
  const approvalRing = calls.filter((c) => c.op === 'renderRingOverlay').slice(-1)[0];
  assert.deepEqual(approvalRing.opts.colorRgb, INDICATOR_COLORS.approval);
  const bannerDraws = calls.filter((c) => c.op === 'renderBannerOverlay');
  assert.equal(bannerDraws.length, 1);
  assert.equal(bannerDraws[0].opts.text, '待审批: 点击删除 · 按 Esc 急停');

  // 8. 切到 stopped：隐藏审批浮窗，保持红框 + 红环
  const hidesBeforeStop = calls.filter((c) => c.op === 'hideOverlayWindow').length;
  indicator.setState('stopped');
  assert.equal(indicator.getState().state, 'stopped');
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBeforeStop + 1);
  const stopBorder = calls.filter((c) => c.op === 'renderSolidOverlay').slice(-1)[0];
  assert.deepEqual(stopBorder.opts.colorRgb, INDICATOR_COLORS.stopped);
  const stopRing = calls.filter((c) => c.op === 'renderRingOverlay').slice(-1)[0];
  assert.deepEqual(stopRing.opts.colorRgb, INDICATOR_COLORS.stopped);

  // 9. stopped -> idle 立即隐藏全部 6 个窗口（4 边框 + 1 圆环 + 1 审批浮窗）
  const hidesBeforeIdle = calls.filter((c) => c.op === 'hideOverlayWindow').length;
  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBeforeIdle + 6);

  // 10. immediate:true 时 acting -> idle 直接消失不经过 idle-keep
  indicator.setState('acting', '立即结束');
  indicator.setState('idle', '', { immediate: true });
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(timers.pendingCount(), 0);

  // 11. 非法状态忽略不抛错并记告警
  indicator.setState('invalid');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(warns.length, 1);

  // 12. dispose 幂等：移除托盘、销毁全部 6 个窗口并清空未触发定时器
  indicator.setState('acting', '退出前');
  indicator.setState('idle'); // 进入 idle-keep 挂起定时器
  assert.equal(timers.pendingCount(), 1);
  indicator.dispose();
  indicator.dispose();
  assert.equal(timers.pendingCount(), 0);
  assert.equal(calls.filter((c) => c.op === 'removeTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'destroyOverlayWindow').length, 6);

  // dispose 后 setState 与 pollCursorNow 均为空操作
  const countBefore = calls.length;
  indicator.setState('acting', '不应该触发');
  indicator.pollCursorNow();
  assert.equal(calls.length, countBefore);
});

test('indicatorIdleTimeoutMs=0 时关闭空闲保持，acting 结束立即回 idle', () => {
  const { native, calls } = createNativeIndicatorStub();
  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 0,
    cursorPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });

  indicator.setState('acting', '短动作');
  assert.equal(indicator.getState().state, 'acting');
  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(indicator.getState().idleTimerActive, false);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, 5);
  indicator.dispose();
});

test('光标圆环：无 moveOverlayWindow 回退重绘、screenInfo 失败独立工作与定时轮询跟随/错误节流', async () => {
  // 1. 无 moveOverlayWindow 时回退 renderRingOverlay，且 getPrimaryScreenInfo 失败不影响圆环
  const stub1 = createNativeIndicatorStub({
    throwOn: new Set(['getPrimaryScreenInfo']),
    cursorPos: { x: 100, y: 100 },
    withMoveOverlay: false,
  });
  const warns1 = [];
  const ind1 = createIndicator({
    native: stub1.native,
    logger: { warn: (m) => warns1.push(m) },
    cursorPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });

  ind1.setState('acting', '无屏幕信息');
  assert.equal(stub1.calls.filter((c) => c.op === 'renderRingOverlay').length, 1);
  stub1.setCursorPos(220, 330);
  ind1.pollCursorNow();
  const ringDraws = stub1.calls.filter((c) => c.op === 'renderRingOverlay');
  assert.equal(ringDraws.length, 2);
  const expectedNoBounds = computeCursorRingRect({ x: 220, y: 330 });
  assert.equal(ringDraws[1].opts.x, expectedNoBounds.x);
  assert.equal(ringDraws[1].opts.y, expectedNoBounds.y);
  assert.equal(ringDraws[1].opts.label, 'Peter');
  assert.ok(warns1.some((m) => m.includes('getPrimaryScreenInfo')));
  ind1.dispose();

  // 2. 真实定时器轮询：光标移动自动触发 moveOverlayWindow，且连续失败只记一次日志不刷屏
  let failCursor = false;
  const stub2 = createNativeIndicatorStub({ cursorPos: { x: 50, y: 60 } });
  const origGetCursor = stub2.native.getCursorPos;
  stub2.native.getCursorPos = () => {
    if (failCursor) throw new Error('cursor transiently unavailable');
    return origGetCursor();
  };
  const warns2 = [];
  const ind2 = createIndicator({
    native: stub2.native,
    logger: { warn: (m) => warns2.push(m) },
    indicatorIdleTimeoutMs: 0,
    cursorPollIntervalMs: 15,
    pumpIntervalMs: 0,
  });

  try {
    ind2.setState('acting', '轮询测试');
    stub2.setCursorPos(320, 240);
    await new Promise((r) => setTimeout(r, 60));
    const moved = stub2.calls.filter((c) => c.op === 'moveOverlayWindow');
    assert.ok(moved.length >= 1, '定时轮询应捕获光标移动并调用 moveOverlayWindow');
    const expectedPolled = computeCursorRingRect(
      { x: 320, y: 240 },
      { screenRect: { x: 0, y: 0, width: 1920, height: 1080 } }
    );
    assert.deepEqual(moved[moved.length - 1].opts, { x: expectedPolled.x, y: expectedPolled.y });

    // 触发连续轮询错误：日志只记 1 次不刷屏
    failCursor = true;
    await new Promise((r) => setTimeout(r, 70));
    const cursorWarns = warns2.filter((m) => m.includes('getCursorPos'));
    assert.equal(cursorWarns.length, 1);

    // 恢复正常后再回 idle 停止轮询
    failCursor = false;
    ind2.setState('idle');
    const countAfterIdle = stub2.calls.length;
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(stub2.calls.length, countAfterIdle, '回到 idle 后应停止光标轮询');
  } finally {
    ind2.dispose();
  }
});

test('Win32 调用失败只记日志绝不抛错（含全失败 stub 与非 win32 原生对象）', () => {
  const { native } = createNativeIndicatorStub({ throwOn: new Set(['*']) });
  const warns = [];
  const logger = { warn: (m) => warns.push(m) };

  assert.doesNotThrow(() => {
    const indicator = createIndicator({
      native,
      logger,
      indicatorIdleTimeoutMs: 0,
      cursorPollIntervalMs: 0,
      pumpIntervalMs: 0,
    });
    indicator.setState('acting', '测试容错');
    indicator.pollCursorNow();
    indicator.setState('idle-keep');
    indicator.setState('approval', '高风险');
    indicator.setState('stopped');
    indicator.setState('idle');
    indicator.dispose();
  });
  assert.ok(warns.length > 0, '失败应记录告警日志');

  // 在非 win32 平台上直接传入真实 createNative() 也绝不抛错
  if (process.platform !== 'win32') {
    const nonWinWarns = [];
    assert.doesNotThrow(() => {
      const indicator = createIndicator({
        native: createNative(),
        logger: { warn: (m) => nonWinWarns.push(m) },
        indicatorIdleTimeoutMs: 0,
        cursorPollIntervalMs: 0,
        pumpIntervalMs: 0,
      });
      indicator.setState('acting', '跨平台安全');
      indicator.pollCursorNow();
      indicator.setState('idle');
      indicator.dispose();
    });
    assert.ok(nonWinWarns.length > 0);
  }
});

test('接线验证：act / dryRun / idle-keep 保持与重置 / 高风险挂起 / approve 批准与拒绝 / Esc 急停 / stop-resume', async () => {
  const token = 'indicator-wire-test-token-0123456789';
  const transitions = [];
  let escPressed = false;
  const timers = createFakeTimers();

  const stubControls = [
    { role: 'button', name: '下一步', rect: { x: 10, y: 10, width: 80, height: 30 }, enabled: true, focused: false },
    { role: 'button', name: '确认支付', rect: { x: 10, y: 50, width: 80, height: 30 }, enabled: true, focused: false },
  ];
  const winInfo = {
    hwnd: 500,
    pid: 1234,
    title: '测试窗口',
    process: 'demo.exe',
    rect: { x: 0, y: 0, width: 800, height: 600 },
    foreground: true,
  };

  // 使用一个会抛错的 Win32 底层 stub 验证即使边框渲染失败也不拖垮 act 主流程
  const failingUi = createNativeIndicatorStub({ throwOn: new Set(['renderSolidOverlay']) });
  const warns = [];
  const realIndicator = createIndicator({
    native: failingUi.native,
    logger: { warn: (m) => warns.push(m) },
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  // 包装记录所有调用，同时真实驱动 realIndicator
  const indicator = {
    setState(state, goal = '', opts) {
      const view = realIndicator.setState(state, goal, opts);
      transitions.push({ requested: state, actual: view.state, goal });
      return view;
    },
    getState: () => realIndicator.getState(),
    dispose: () => realIndicator.dispose(),
  };

  const native = {
    ...failingUi.native,
    getTickCount: () => 50000,
    getLastInputTime: () => 1000,
    isKeyDown: (vk) => vk === VK_ESCAPE && escPressed,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escPressed;
      escPressed = false;
      return hit;
    },
    getForegroundWindow: () => winInfo,
    getFocusedWindow: () => ({ hwnd: 500, hwndActive: 500, hwndFocus: 501 }),
    getWindowInfo: (h) => (h === 500 ? winInfo : null),
    listWindows: () => [winInfo],
    focusWindow: () => true,
    closeWindow: () => true,
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => inputs.length,
  };

  const safety = new SafetyManager({ native, indicator });
  const uia = { snapshot: () => ({ controls: stubControls, truncated: false }) };
  const observer = createObserver({ native, uia, safety });
  const injector = createInjector({ native, safety, sleepFn: async () => {} });
  const actRunner = createActRunner({
    observer,
    injector,
    safety,
    native,
    indicator,
    sleepFn: async () => {},
  });
  const windowManager = createWindowManager({ native, safety });
  const server = createDaemonServer({
    token,
    safety,
    observer,
    actRunner,
    windowManager,
    indicator,
  });

  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 预观察加载 c1/c2
    await fetch(`${baseUrl}/v1/observe`, { method: 'POST', headers, body: '{}' });

    // 1. dryRun（含高风险动作）：绝不触发 acting 或 approval
    transitions.length = 0;
    const dryRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '预演支付',
        dryRun: true,
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(dryRes.status, 200);
    assert.deepEqual(transitions, []);
    assert.equal(indicator.getState().state, 'idle');

    // 2. 普通 act：acting -> idle-keep（保持浅蓝框+圆环），超时后回 idle（且 renderSolidOverlay 抛错不影响 ok:true）
    transitions.length = 0;
    const normalRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '点下一步',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(normalRes.status, 200);
    assert.equal((await normalRes.json()).ok, true);
    assert.deepEqual(transitions, [
      { requested: 'acting', actual: 'acting', goal: '点下一步' },
      { requested: 'idle', actual: 'idle-keep', goal: '' },
    ]);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().idleTimerActive, true);
    assert.equal(indicator.getState().view.banner.visible, false);
    assert.ok(warns.length > 0, '边框渲染失败应被记录但不影响 act 返回成功');

    // 2b. idle-keep 期间发起新动作会重置倒计时；到期后才回 idle
    const normalRes2 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '再点下一步',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(normalRes2.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(timers.pendingCount(), 1);
    assert.equal(timers.fireLatest(), true);
    assert.equal(indicator.getState().state, 'idle');

    // 3. 高风险挂起 -> approval（显示审批浮窗）-> 拒绝 -> 直接回 idle（无 idle-keep）
    transitions.length = 0;
    const highRes1 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '高风险支付1',
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(highRes1.status, 202);
    const batchId1 = (await highRes1.json()).pendingApproval.batchId;
    assert.deepEqual(transitions, [{ requested: 'approval', actual: 'approval', goal: '高风险支付1' }]);
    assert.equal(indicator.getState().view.banner.visible, true);

    const rejRes = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: batchId1, approve: false }),
    });
    assert.equal(rejRes.status, 200);
    assert.deepEqual(transitions, [
      { requested: 'approval', actual: 'approval', goal: '高风险支付1' },
      { requested: 'idle', actual: 'idle', goal: '' },
    ]);
    assert.equal(indicator.getState().state, 'idle');
    assert.equal(indicator.getState().view.banner.visible, false);

    // 4. 高风险挂起 -> approval -> 批准执行 -> acting -> idle-keep
    transitions.length = 0;
    const highRes2 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '高风险支付2',
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(highRes2.status, 202);
    const batchId2 = (await highRes2.json()).pendingApproval.batchId;

    const appRes = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: batchId2, approve: true }),
    });
    assert.equal(appRes.status, 200);
    assert.deepEqual(transitions, [
      { requested: 'approval', actual: 'approval', goal: '高风险支付2' },
      { requested: 'acting', actual: 'acting', goal: '高风险支付2' },
      { requested: 'idle', actual: 'idle-keep', goal: '' },
    ]);
    assert.equal(indicator.getState().state, 'idle-keep');
    timers.fireLatest();
    assert.equal(indicator.getState().state, 'idle');

    // 5. 高风险 window:close -> approval -> 批准 -> acting -> idle-keep
    transitions.length = 0;
    const closeRes = await fetch(`${baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:1234', goal: '关闭演示窗口' }),
    });
    assert.equal(closeRes.status, 202);
    const closeBatchId = (await closeRes.json()).pendingApproval.batchId;
    const approveClose = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: closeBatchId, approve: true }),
    });
    assert.equal(approveClose.status, 200);
    assert.deepEqual(transitions, [
      { requested: 'approval', actual: 'approval', goal: '关闭演示窗口' },
      { requested: 'acting', actual: 'acting', goal: '关闭演示窗口' },
      { requested: 'idle', actual: 'idle-keep', goal: '' },
    ]);
    timers.fireLatest();

    // 6. 执行中触发 Esc 急停：act 结束后保持 stopped（红框 + 红环，无浮窗），resume 后回 idle
    transitions.length = 0;
    const origClick = injector.click.bind(injector);
    injector.click = async (...args) => {
      await origClick(...args);
      escPressed = true; // 第 1 步后按下 Esc
    };
    const escRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '会被急停中断',
        actions: [
          { type: 'click', target: { control: 'c1' } },
          { type: 'wait', ms: 50 },
        ],
      }),
    });
    assert.equal(escRes.status, 200);
    const escBody = await escRes.json();
    assert.equal(escBody.stopped, true);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.banner.visible, false);
    assert.equal(transitions[0].actual, 'acting');
    assert.equal(transitions[transitions.length - 1].actual, 'stopped');

    // resume -> 立即回 idle
    transitions.length = 0;
    const resumeRes = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(resumeRes.status, 200);
    assert.deepEqual(transitions, [{ requested: 'idle', actual: 'idle', goal: '' }]);
    assert.equal(indicator.getState().state, 'idle');

    // 7. /v1/stop -> stopped（红框+红环），/v1/resume -> idle
    transitions.length = 0;
    const stopRes = await fetch(`${baseUrl}/v1/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clear: true }),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);

    const resumeRes2 = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(resumeRes2.status, 200);
    assert.deepEqual(transitions, [
      { requested: 'stopped', actual: 'stopped', goal: '' },
      { requested: 'idle', actual: 'idle', goal: '' },
    ]);
    assert.equal(indicator.getState().state, 'idle');
  } finally {
    indicator.dispose();
    await new Promise((r) => server.close(r));
  }
});
