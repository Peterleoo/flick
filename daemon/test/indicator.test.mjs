import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrayMenuItems,
  computeApprovalCardLayout,
  computeBannerPosition,
  computeBorderRects,
  computeControllerBadgeRect,
  computeCursorRingRect,
  computeIndicatorView,
  CONTROLLER_HEADER_NAME,
  createIndicator,
  DEFAULT_BADGE_GAP_PX,
  DEFAULT_BADGE_HEIGHT_PX,
  DEFAULT_BORDER_THICKNESS_PX,
  DEFAULT_RING_ICON,
  DEFAULT_RING_OFFSET_GAP_PX,
  DEFAULT_RING_PADDING_PX,
  DEFAULT_RING_RADIUS_PX,
  DEFAULT_RING_THICKNESS_PX,
  DEFAULT_USER_INPUT_POLL_INTERVAL_MS,
  formatBannerText,
  formatTrayTooltip,
  hitTestApprovalCard,
  INDICATOR_COLORS,
  INDICATOR_STATES,
  INTERACTIVE_OVERLAY_EX_STYLE,
  mapTrayIconEvent,
  mapTrayMenuCommand,
  MAX_CONTROLLER_NAME_LENGTH,
  MAX_TRAY_TOOLTIP_LENGTH,
  normalizeControllerName,
  OVERLAY_EX_STYLE,
  TRAY_EVENTS,
  TRAY_MENU_CMD,
  truncateGoal,
  WS_EX,
} from '../src/indicator.mjs';
import {
  buildBadgePixelsBGRA,
  buildRingPixelsBGRA,
  createNative,
  extractTextMaskFromBGRA,
  measureBadgeSize,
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

test('纯逻辑：goal 截断、控制者名称规范化与审批浮窗/托盘文案', () => {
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

  // 控制者名称规范化（X-Flick-Controller -> 全小写、去控制字符、缺失为空串）
  assert.equal(CONTROLLER_HEADER_NAME, 'x-flick-controller');
  assert.equal(normalizeControllerName('muse'), 'muse');
  assert.equal(normalizeControllerName('  MUSE  '), 'muse');
  assert.equal(normalizeControllerName('Antigravity'), 'antigravity');
  assert.equal(normalizeControllerName(['', '  Antigravity\r\n ']), 'antigravity');
  assert.equal(normalizeControllerName(''), '');
  assert.equal(normalizeControllerName('   '), '');
  assert.equal(normalizeControllerName(null), '');
  assert.equal(normalizeControllerName(undefined), '');
  assert.equal(normalizeControllerName('a'.repeat(50)).length, MAX_CONTROLLER_NAME_LENGTH);

  // 浮窗仅高风险审批时显示
  assert.equal(formatBannerText('acting', ''), '');
  assert.equal(formatBannerText('acting', '整理下载目录'), '');
  assert.equal(formatBannerText('idle', 'anything'), '');
  assert.equal(formatBannerText('idle-keep', 'anything'), '');
  assert.equal(formatBannerText('yielding', 'anything'), '');
  assert.equal(formatBannerText('stopped', 'anything'), '');
  assert.equal(formatBannerText('approval', ''), 'Flick 待审批 · 按 Esc 急停');
  assert.equal(formatBannerText('approval', '点击提交'), '待审批: 点击提交 · 按 Esc 急停');

  // 托盘 tooltip 状态区分且永不超过 127 个 UTF-16 码元；idle-keep / yielding 保持空闲文案
  assert.equal(formatTrayTooltip('idle'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('idle-keep', '上次动作'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('yielding', '退让中'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('acting'), 'Flick - 执行中');
  assert.equal(formatTrayTooltip('acting', '写文档'), 'Flick - 执行中: 写文档');
  assert.equal(formatTrayTooltip('approval', '删除文件'), 'Flick - 待审批: 删除文件');
  assert.equal(formatTrayTooltip('stopped'), 'Flick - 急停');

  const hugeTooltip = formatTrayTooltip('acting', '超长目标😀'.repeat(50));
  assert.ok(hugeTooltip.length <= MAX_TRAY_TOOLTIP_LENGTH);
});

test('纯逻辑：六状态视图模型、小圆环尺寸（直径36px）、控制者名牌布局与 click-through 样式', () => {
  assert.deepEqual(INDICATOR_STATES, [
    'idle',
    'idle-keep',
    'acting',
    'approval',
    'stopped',
    'yielding',
  ]);
  assert.ok(
    DEFAULT_USER_INPUT_POLL_INTERVAL_MS > 0 && DEFAULT_USER_INPUT_POLL_INTERVAL_MS < 300,
    '默认用户输入轮询间隔必须小于 300ms'
  );

  // 必须严格包含 5 个 click-through / 不抢焦点 / 不进任务栏样式位
  const expectedEx =
    WS_EX.LAYERED | WS_EX.TRANSPARENT | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE;
  assert.equal(OVERLAY_EX_STYLE, expectedEx);

  // 圆环直径约 36px（半径 18px）+ 四角星芒图标
  assert.equal(DEFAULT_RING_RADIUS_PX, 18);
  assert.equal(DEFAULT_RING_RADIUS_PX * 2, 36);
  assert.equal(DEFAULT_RING_ICON, 'sparkle');

  // idle：仅托盘绿点，无任何 overlay（含名牌）
  const idleView = computeIndicatorView('idle', '', { controller: 'muse' });
  assert.equal(idleView.tray.visible, true);
  assert.equal(idleView.tray.tone, 'idle');
  assert.deepEqual(idleView.tray.colorRgb, INDICATOR_COLORS.idle);
  assert.equal(idleView.border.visible, false);
  assert.equal(idleView.cursorRing.visible, false);
  assert.equal(idleView.controllerBadge.visible, false);
  assert.equal(idleView.banner.visible, false);

  // yielding：全部 overlay 隐藏（无灰色残影），托盘保留切空闲绿
  const yieldingView = computeIndicatorView('yielding', '', { controller: 'muse' });
  assert.equal(yieldingView.tray.visible, true);
  assert.equal(yieldingView.tray.tone, 'idle');
  assert.deepEqual(yieldingView.tray.colorRgb, INDICATOR_COLORS.idle);
  assert.equal(yieldingView.tray.tooltip, 'Flick - 空闲');
  assert.equal(yieldingView.border.visible, false);
  assert.equal(yieldingView.cursorRing.visible, false);
  assert.equal(yieldingView.controllerBadge.visible, false);
  assert.equal(yieldingView.banner.visible, false);

  // idle-keep：托盘保持空闲绿，四周框与小圆环保持浅蓝，有 controller 显示名牌
  const keepView = computeIndicatorView('idle-keep', '', { controller: 'Muse' });
  assert.equal(keepView.tray.tone, 'idle');
  assert.deepEqual(keepView.tray.colorRgb, INDICATOR_COLORS.idle);
  assert.equal(keepView.border.visible, true);
  assert.deepEqual(keepView.border.colorRgb, INDICATOR_COLORS['idle-keep']);
  assert.equal(keepView.border.exStyle, OVERLAY_EX_STYLE);
  assert.equal(keepView.cursorRing.visible, true);
  assert.deepEqual(keepView.cursorRing.colorRgb, INDICATOR_COLORS['idle-keep']);
  assert.equal(keepView.cursorRing.radiusPx, 18);
  assert.equal(keepView.cursorRing.diameterPx, 36);
  assert.equal(keepView.cursorRing.thicknessPx, DEFAULT_RING_THICKNESS_PX);
  assert.equal(keepView.cursorRing.offsetGapPx, DEFAULT_RING_OFFSET_GAP_PX);
  assert.equal(keepView.cursorRing.icon, 'sparkle');
  assert.deepEqual(keepView.cursorRing.iconColorRgb, [255, 255, 255]);
  assert.equal(keepView.cursorRing.exStyle, OVERLAY_EX_STYLE);
  assert.equal(keepView.controllerBadge.visible, true);
  assert.equal(keepView.controllerBadge.text, 'muse');
  assert.equal(keepView.controllerBadge.heightPx, DEFAULT_BADGE_HEIGHT_PX);
  assert.equal(keepView.controllerBadge.exStyle, OVERLAY_EX_STYLE);
  assert.equal(keepView.banner.visible, false);

  // acting：蓝框 + 蓝小环 + antigravity 名牌；身份头缺失时不显示名牌
  const actingView = computeIndicatorView('acting', '填写表格', { controller: 'ANTIGRAVITY' });
  assert.equal(actingView.border.visible, true);
  assert.equal(actingView.border.thicknessPx, DEFAULT_BORDER_THICKNESS_PX);
  assert.deepEqual(actingView.border.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(actingView.cursorRing.visible, true);
  assert.deepEqual(actingView.cursorRing.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(actingView.controllerBadge.visible, true);
  assert.equal(actingView.controllerBadge.text, 'antigravity');
  assert.equal(actingView.banner.visible, false);

  const actingNoController = computeIndicatorView('acting', '无名牌', { controller: '' });
  assert.equal(actingNoController.cursorRing.visible, true);
  assert.equal(actingNoController.controllerBadge.visible, false);
  assert.equal(actingNoController.controllerBadge.text, '');

  // approval：橙框 + 橙环 + 名牌 + 审批浮窗
  const approvalView = computeIndicatorView('approval', '确认支付', { controller: 'muse' });
  assert.equal(approvalView.border.visible, true);
  assert.deepEqual(approvalView.border.colorRgb, INDICATOR_COLORS.approval);
  assert.equal(approvalView.cursorRing.visible, true);
  assert.deepEqual(approvalView.cursorRing.colorRgb, INDICATOR_COLORS.approval);
  assert.equal(approvalView.controllerBadge.visible, true);
  assert.equal(approvalView.controllerBadge.text, 'muse');
  assert.equal(approvalView.banner.visible, true);
  assert.equal(approvalView.banner.text, '待审批: 确认支付 · 按 Esc 急停');

  // stopped：提示全隐（边框/圆环/名牌/浮窗全隐），仅保留托盘红点
  const stoppedView = computeIndicatorView('stopped', '', {
    controller: 'muse',
    stopReason: 'tray_disable',
  });
  assert.equal(stoppedView.border.visible, false);
  assert.deepEqual(stoppedView.border.colorRgb, INDICATOR_COLORS.stopped);
  assert.equal(stoppedView.cursorRing.visible, false);
  assert.deepEqual(stoppedView.cursorRing.colorRgb, INDICATOR_COLORS.stopped);
  assert.equal(stoppedView.controllerBadge.visible, false);
  assert.equal(stoppedView.banner.visible, false);
  assert.equal(stoppedView.tray.visible, true);
  assert.equal(stoppedView.tray.tone, 'stopped');
  assert.deepEqual(stoppedView.tray.colorRgb, INDICATOR_COLORS.stopped);
  assert.equal(stoppedView.tray.tooltip, 'Flick - 急停（托盘禁用）');

  assert.throws(() => computeIndicatorView('unknown_state'), RangeError);

  // 四边边框矩形互不重叠且完整包住 1920x1080
  const rects = computeBorderRects({ x: 0, y: 0, width: 1920, height: 1080 }, 4);
  assert.deepEqual(rects, [
    { edge: 'top', x: 0, y: 0, width: 1920, height: 4 },
    { edge: 'bottom', x: 0, y: 1076, width: 1920, height: 4 },
    { edge: 'left', x: 0, y: 4, width: 4, height: 1072 },
    { edge: 'right', x: 1916, y: 4, width: 4, height: 1072 },
  ]);

  // 光标小圆环位置计算：直径 36px（窗口 40x40），默认在光标右侧不重叠，右边缘翻左
  const defaultSize = (DEFAULT_RING_RADIUS_PX + DEFAULT_RING_PADDING_PX) * 2;
  assert.equal(defaultSize, 40);
  const defaultHalf = defaultSize / 2;
  const defaultCenterOffset = DEFAULT_RING_RADIUS_PX + DEFAULT_RING_OFFSET_GAP_PX;
  const screen1080 = { x: 0, y: 0, width: 1920, height: 1080 };

  const rightRect = computeCursorRingRect({ x: 500, y: 300 }, { screenRect: screen1080 });
  assert.deepEqual(rightRect, {
    x: 500 + defaultCenterOffset - defaultHalf,
    y: 300 - defaultHalf,
    width: 40,
    height: 40,
    side: 'right',
  });
  // 圆环中心在光标右方（18 + 14 = 32px）且外圆左边缘距光标 14px 不重叠
  const rightRingCenterX = rightRect.x + defaultHalf;
  assert.equal(rightRingCenterX - 500, 32);
  assert.equal(rightRingCenterX - DEFAULT_RING_RADIUS_PX, 500 + DEFAULT_RING_OFFSET_GAP_PX);

  // 右边缘临界翻转到光标左侧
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
  assert.ok(flippedLeft.x + flippedLeft.width <= 1920);
  assert.equal(
    maxRightCursorX + 1 - (flippedLeft.x + defaultHalf + DEFAULT_RING_RADIUS_PX),
    DEFAULT_RING_OFFSET_GAP_PX
  );

  // 控制者名牌 pill 位置计算：右侧圆环时贴圆环右侧，左翻时贴左侧，水平不足时落圆环下方
  const museSize = measureBadgeSize('muse');
  const badgeRight = computeControllerBadgeRect(rightRect, museSize, {
    gap: DEFAULT_BADGE_GAP_PX,
    screenRect: screen1080,
  });
  assert.equal(badgeRight.placement, 'right');
  assert.equal(badgeRight.x, rightRect.x + rightRect.width + DEFAULT_BADGE_GAP_PX);
  assert.ok(badgeRight.x > 500, '名牌不得遮挡光标');

  const badgeLeft = computeControllerBadgeRect(flippedLeft, museSize, {
    gap: DEFAULT_BADGE_GAP_PX,
    screenRect: screen1080,
  });
  assert.equal(badgeLeft.placement, 'left');
  assert.equal(badgeLeft.x + badgeLeft.width + DEFAULT_BADGE_GAP_PX, flippedLeft.x);

  // 右边缘空间不足放名牌时，自动回退到圆环下方
  const badgeFallbackBottom = computeControllerBadgeRect(edgeRight, measureBadgeSize('antigravity'), {
    gap: DEFAULT_BADGE_GAP_PX,
    screenRect: screen1080,
  });
  assert.equal(badgeFallbackBottom.placement, 'bottom');
  assert.equal(badgeFallbackBottom.y, edgeRight.y + edgeRight.height + DEFAULT_BADGE_GAP_PX);
  assert.ok(badgeFallbackBottom.x + badgeFallbackBottom.width <= 1920);

  // 右下角审批浮窗避开任务栏
  const pos = computeBannerPosition({ x: 0, y: 0, width: 1920, height: 1040 }, 300, 40, 16);
  assert.deepEqual(pos, { x: 1604, y: 984 });
});

test('纯逻辑：圆环直径36px与环内白色居中四角星芒像素 + 控制者名牌 pill 像素', () => {
  const radius = DEFAULT_RING_RADIUS_PX; // 18px -> 直径 36px
  const thickness = DEFAULT_RING_THICKNESS_PX; // 3px
  const size = (radius + DEFAULT_RING_PADDING_PX) * 2; // 40px
  const center = size / 2; // 20
  const innerR = radius - thickness; // 15px

  assert.equal(radius * 2, 36);
  assert.equal(size, 40);

  // 验证 4 个状态色：执行蓝 / 空闲浅蓝 / 审批橙 / 急停红
  const activeStates = ['acting', 'idle-keep', 'approval', 'stopped'];
  for (const state of activeStates) {
    const view = computeIndicatorView(state, '测试', { controller: 'muse' });
    const colorRgb = view.cursorRing.colorRgb;
    const alpha = view.cursorRing.alpha;
    const buf = buildRingPixelsBGRA({
      size,
      radius,
      thickness,
      colorRgb,
      alpha,
      icon: view.cursorRing.icon,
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

    // 圆环带中线像素应为准确状态色预乘 BGRA
    const ringSampleX = Math.floor(center + radius - thickness / 2);
    const ringPx = pxAt(ringSampleX, Math.floor(center));
    assert.equal(ringPx.a, alpha);
    assert.equal(ringPx.b, Math.round((colorRgb[2] * alpha) / 255));
    assert.equal(ringPx.g, Math.round((colorRgb[1] * alpha) / 255));
    assert.equal(ringPx.r, Math.round((colorRgb[0] * alpha) / 255));

    // 环内中心像素应为清晰白色（四角星芒中心）
    const centerPx = pxAt(Math.floor(center), Math.floor(center));
    assert.equal(centerPx.a, alpha, `${state} 星芒中心 alpha 应饱满`);
    assert.equal(centerPx.r, alpha, `${state} 星芒中心 R 应为白色`);
    assert.equal(centerPx.g, alpha, `${state} 星芒中心 G 应为白色`);
    assert.equal(centerPx.b, alpha, `${state} 星芒中心 B 应为白色`);

    // 四向星臂（上/下/左/右 距中心 6px）均为清晰白色，且呈 4 向对称
    const armRight = pxAt(Math.floor(center + 6), Math.floor(center));
    const armLeft = pxAt(Math.floor(center - 7), Math.floor(center));
    const armDown = pxAt(Math.floor(center), Math.floor(center + 6));
    const armUp = pxAt(Math.floor(center), Math.floor(center - 7));
    for (const [label, px] of [
      ['right', armRight],
      ['left', armLeft],
      ['down', armDown],
      ['up', armUp],
    ]) {
      assert.ok(px.a >= Math.floor(alpha * 0.8), `${state} 星芒 ${label} 臂应有高不透明度`);
      assert.ok(
        px.r >= px.a * 0.85 && px.g >= px.a * 0.85 && px.b >= px.a * 0.85,
        `${state} 星芒 ${label} 臂应呈白色`
      );
    }

    // 环内四个对角象限（距中心 (±7, ±7)，dist ≈ 9.9 < innerR=15）完全透明，证明是四角星芒而非实心圆
    for (const [dx, dy] of [
      [7, 7],
      [-8, 7],
      [7, -8],
      [-8, -8],
    ]) {
      assert.deepEqual(
        pxAt(Math.floor(center + dx), Math.floor(center + dy)),
        { b: 0, g: 0, r: 0, a: 0 },
        `${state} 环内对角 (${dx},${dy}) 应保持透明底`
      );
    }

    // 统计环内白色星芒像素数、对称性与全图预乘约束
    let whiteStarPixels = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const px = pxAt(x, y);
        assert.ok(px.b <= px.a && px.g <= px.a && px.r <= px.a, '预乘 BGRA 通道不得超过 alpha');
        // 验证左右、上下对称性
        const mirrorX = pxAt(size - 1 - x, y);
        const mirrorY = pxAt(x, size - 1 - y);
        assert.deepEqual(px, mirrorX, `${state} 圆环与星芒应水平对称`);
        assert.deepEqual(px, mirrorY, `${state} 圆环与星芒应垂直对称`);

        const dist = Math.hypot(x + 0.5 - center, y + 0.5 - center);
        if (dist < innerR - 1 && px.a > 120 && px.r >= px.a * 0.9 && px.g >= px.a * 0.9 && px.b >= px.a * 0.9) {
          whiteStarPixels++;
        }
      }
    }
    assert.ok(whiteStarPixels >= 40, `${state} 环内白色四角星芒像素应充足清晰（实际 ${whiteStarPixels}）`);
  }

  // icon:'none' 时环内完全透明
  const noIconBuf = buildRingPixelsBGRA({
    size,
    radius,
    thickness,
    colorRgb: INDICATOR_COLORS.acting,
    alpha: 235,
    icon: 'none',
  });
  const centerOff = (Math.floor(center) * size + Math.floor(center)) * 4;
  assert.equal(noIconBuf[centerOff + 3], 0);

  // 控制者名牌 pill 像素生成验证（muse / antigravity）
  for (const name of ['muse', 'antigravity']) {
    const dim = measureBadgeSize(name);
    assert.ok(dim.width >= 36 && dim.height === DEFAULT_BADGE_HEIGHT_PX);
    const badgeBuf = buildBadgePixelsBGRA({
      width: dim.width,
      height: dim.height,
      text: name,
      colorRgb: INDICATOR_COLORS.acting,
      alpha: 235,
    });
    assert.equal(badgeBuf.length, dim.width * dim.height * 4);

    const bpx = (x, y) => {
      const off = (y * dim.width + x) * 4;
      return { b: badgeBuf[off], g: badgeBuf[off + 1], r: badgeBuf[off + 2], a: badgeBuf[off + 3] };
    };
    // 圆角四角完全透明
    assert.deepEqual(bpx(0, 0), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(bpx(dim.width - 1, 0), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(bpx(0, dim.height - 1), { b: 0, g: 0, r: 0, a: 0 });
    assert.deepEqual(bpx(dim.width - 1, dim.height - 1), { b: 0, g: 0, r: 0, a: 0 });

    let whiteTextPixels = 0;
    for (let y = 0; y < dim.height; y++) {
      for (let x = 0; x < dim.width; x++) {
        const px = bpx(x, y);
        assert.ok(px.b <= px.a && px.g <= px.a && px.r <= px.a, '名牌预乘 BGRA 通道不得超过 alpha');
        if (px.a > 120 && px.r >= px.a * 0.75 && px.g >= px.a * 0.75 && px.b >= px.a * 0.75) {
          whiteTextPixels++;
        }
      }
    }
    assert.ok(whiteTextPixels > 20, `名牌 "${name}" 应包含清晰白字像素`);
  }

  // GDI 黑底白字掩码提取 + 光学居中辅助仍正常工作
  const rawGdiBgra = Buffer.alloc(40 * 40 * 4);
  for (let y = 4; y < 10; y++) {
    for (let x = 10; x < 20; x++) {
      const off = (y * 40 + x) * 4;
      rawGdiBgra[off] = 255;
      rawGdiBgra[off + 1] = 255;
      rawGdiBgra[off + 2] = 255;
      rawGdiBgra[off + 3] = 0;
    }
  }
  const extracted = extractTextMaskFromBGRA(rawGdiBgra, 40, 40);
  const centeredMask = recenterTextMask(extracted, 40, 40);
  assert.ok(centeredMask);
  assert.equal(centeredMask[20 * 40 + 20], 255);
});

test('createIndicator 生命周期：小圆环、控制者名牌切换/缺失/超时消失、审批浮窗与 dispose', () => {
  const timers = createFakeTimers();
  const { native, calls, setCursorPos } = createNativeIndicatorStub({ cursorPos: { x: 500, y: 300 } });
  const warns = [];
  const indicator = createIndicator({
    native,
    logger: { warn: (m) => warns.push(m) },
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  // 1. 启动仅注册空闲托盘，不创建任何 overlay
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(calls.filter((c) => c.op === 'createTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'createOverlayWindow').length, 0);

  // 2. acting + controller:'muse' -> 创建 4 边框 + 1 圆环 + 1 名牌（共 6 窗），均为 click-through
  indicator.setState('acting', '导出报表', { controller: 'muse' });
  assert.equal(indicator.getState().state, 'acting');
  assert.equal(indicator.getState().controller, 'muse');
  const createdWindows = calls.filter((c) => c.op === 'createOverlayWindow');
  assert.equal(createdWindows.length, 6);
  for (const w of createdWindows) {
    assert.equal(w.opts.exStyle, OVERLAY_EX_STYLE);
  }
  const ringDraws = calls.filter((c) => c.op === 'renderRingOverlay');
  assert.equal(ringDraws.length, 1);
  assert.equal(ringDraws[0].opts.radius, 18);
  assert.equal(ringDraws[0].opts.icon, 'sparkle');
  assert.deepEqual(ringDraws[0].opts.colorRgb, INDICATOR_COLORS.acting);

  const badgeDraws = calls.filter((c) => c.op === 'renderBadgeOverlay');
  assert.equal(badgeDraws.length, 1);
  assert.equal(badgeDraws[0].opts.text, 'muse');
  assert.deepEqual(badgeDraws[0].opts.colorRgb, INDICATOR_COLORS.acting);

  // 3. 光标移动时圆环和名牌均走轻量 moveOverlayWindow（不重绘位图）
  setCursorPos(640, 420);
  indicator.pollCursorNow();
  assert.equal(calls.filter((c) => c.op === 'moveOverlayWindow').length, 2);
  assert.equal(calls.filter((c) => c.op === 'renderRingOverlay').length, 1);
  assert.equal(calls.filter((c) => c.op === 'renderBadgeOverlay').length, 1);

  // 4. 切换控制者 muse -> antigravity -> 缺失（隐藏名牌）
  indicator.setController('ANTIGRAVITY');
  assert.equal(indicator.getState().controller, 'antigravity');
  assert.equal(calls.filter((c) => c.op === 'renderBadgeOverlay').slice(-1)[0].opts.text, 'antigravity');

  const hidesBeforeClear = calls.filter((c) => c.op === 'hideOverlayWindow').length;
  indicator.setController('');
  assert.equal(indicator.getState().controller, '');
  assert.equal(indicator.getState().view.controllerBadge.visible, false);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBeforeClear + 1);

  // 恢复名牌 muse，acting -> idle 进入 idle-keep，超时后边框/圆环/名牌一起隐藏
  indicator.setController('muse');
  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle-keep');
  assert.equal(indicator.getState().view.controllerBadge.visible, true);
  assert.equal(indicator.getState().view.controllerBadge.text, 'muse');
  assert.equal(timers.pendingCount(), 1);

  const hidesBeforeTimeout = calls.filter((c) => c.op === 'hideOverlayWindow').length;
  assert.equal(timers.fireLatest(), true);
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(indicator.getState().view.border.visible, false);
  assert.equal(indicator.getState().view.cursorRing.visible, false);
  assert.equal(indicator.getState().view.controllerBadge.visible, false);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, hidesBeforeTimeout + 6);

  // 5. 非法状态忽略不抛错并记告警
  indicator.setState('invalid');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(warns.length, 1);

  // 6. dispose 幂等：销毁全部 6 窗与托盘
  indicator.dispose();
  indicator.dispose();
  assert.equal(calls.filter((c) => c.op === 'removeTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'destroyOverlayWindow').length, 6);
});

test('退让恢复原状：用户输入立即全隐（<300ms、无灰影、托盘切空闲绿）、合成输入不误触发、停手不自动重现', async () => {
  let tick = 10000;
  let lastInput = 1000;
  const nativeStub = createNativeIndicatorStub({ cursorPos: { x: 400, y: 300 } });
  const safetyNative = {
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
  };
  const timers = createFakeTimers();

  const indicator = createIndicator({
    native: nativeStub.native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 40, // 真实轮询，验证 <300ms 消失
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  // SafetyManager 自动将 isUserBusy（含合成宽限）接线到 indicator
  const safety = new SafetyManager({
    native: safetyNative,
    indicator,
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });

  try {
    // 1. 进入 acting + 名牌 muse
    indicator.setState('acting', '点击按钮', { controller: 'muse' });
    assert.equal(indicator.getState().state, 'acting');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);

    // 2. 模拟 agent 自己的合成输入（在合成宽限内）-> 绝不误判为用户介入
    safety.markSyntheticStart(10000);
    lastInput = 10020;
    tick = 10050;
    safety.markSyntheticEnd(10050);
    assert.equal(safety.isUserBusy().busy, false);
    assert.equal(safety.isUserBusy().synthetic, true);
    assert.equal(indicator.pollUserInputNow(), false);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(indicator.getState().state, 'acting', '合成输入不得触发退让');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);

    // 3. 切到 idle-keep 后，真实用户动鼠标/键盘（超出合成宽限）-> <300ms 内全部立即消失、无灰色残影、托盘切空闲绿
    indicator.setState('idle');
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(timers.pendingCount(), 1);

    const hidesBeforeYield = nativeStub.calls.filter((c) => c.op === 'hideOverlayWindow').length;
    const t0 = Date.now();
    tick = 11000;
    lastInput = 10950; // idleMs = 50 < 1500，且超出合成宽限

    while (indicator.getState().state !== 'yielding' && Date.now() - t0 < 300) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const elapsedMs = Date.now() - t0;

    assert.equal(indicator.getState().state, 'yielding', '检测到用户输入后应立即进入 yielding');
    assert.ok(elapsedMs < 300, `退让消失延迟必须 <300ms（实际 ${elapsedMs}ms）`);
    assert.equal(timers.pendingCount(), 0, '退让时应清除 idle-keep 计时器，不留灰色残影');

    const yView = indicator.getState().view;
    assert.equal(yView.border.visible, false);
    assert.equal(yView.cursorRing.visible, false);
    assert.equal(yView.controllerBadge.visible, false);
    assert.equal(yView.banner.visible, false);
    assert.equal(yView.tray.visible, true);
    assert.equal(yView.tray.tone, 'idle');
    assert.deepEqual(yView.tray.colorRgb, INDICATOR_COLORS.idle);
    assert.equal(yView.tray.tooltip, 'Flick - 空闲');

    // 4 个边框 + 1 圆环 + 1 名牌全部触发 hideOverlayWindow
    assert.equal(
      nativeStub.calls.filter((c) => c.op === 'hideOverlayWindow').length,
      hidesBeforeYield + 6
    );
    const lastTray = nativeStub.calls.filter((c) => c.op === 'updateTrayIcon').slice(-1)[0];
    assert.deepEqual(lastTray.opts.colorRgb, INDICATOR_COLORS.idle);
    assert.equal(lastTray.opts.tooltip, 'Flick - 空闲');

    // 4. 用户停手达到空闲阈值（idleMs >= 1500ms）后，无新动作时不自动重现
    tick = 15000; // idleMs = 4050 >= 1500
    assert.equal(safety.isUserBusy().busy, false);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(indicator.getState().state, 'yielding', '停手无动作时不得自动重现');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);

    // 5. 下一次 observe 动作才重新显示且名牌正确
    indicator.notifyObserve({ controller: 'antigravity' });
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'antigravity');
  } finally {
    indicator.dispose();
  }
});

test('端到端 HTTP 接线：退让期间 act 返回 busy 不闪烁、停手不重现、下次 act/observe 重现且身份头名牌切换（muse/antigravity/缺失）', async () => {
  const token = 'indicator-e2e-token-0123456789abcdef';
  const timers = createFakeTimers();
  let tick = 50000;
  let lastInput = 1000;
  let escPressed = false;
  const sentBatches = [];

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

  const uiStub = createNativeIndicatorStub({ cursorPos: { x: 300, y: 200 } });
  const indicator = createIndicator({
    native: uiStub.native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });

  const native = {
    ...uiStub.native,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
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
    sendInputs: (inputs) => {
      sentBatches.push(inputs);
      // 模拟 OS 在 SendInput 期间刷新 GetLastInputInfo，验证合成宽限不误触发退让
      lastInput = tick;
      return inputs.length;
    },
  };

  const safety = new SafetyManager({
    native,
    indicator,
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });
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
  const makeHeaders = (controller) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(controller !== undefined ? { 'X-Flick-Controller': controller } : {}),
  });

  try {
    // 1. muse 发起 observe -> 显示提示且名牌为 muse
    const obs1 = await fetch(`${baseUrl}/v1/observe`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: '{}',
    });
    assert.equal(obs1.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'muse');

    // 2. dryRun 不触发 acting 或 approval，不改变状态
    const dryRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: JSON.stringify({
        goal: '预演',
        dryRun: true,
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(dryRes.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');

    // 3. antigravity 发起真实 act -> 执行蓝 -> idle-keep，名牌切为 antigravity；合成输入不误触发退让
    const act1 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers: makeHeaders('Antigravity'),
      body: JSON.stringify({
        goal: '点下一步',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(act1.status, 200);
    assert.equal((await act1.json()).ok, true);
    assert.equal(indicator.pollUserInputNow(), false, 'SendInput 合成宽限内不应误触发退让');
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'antigravity');

    // 4. 用户手动动鼠标/键盘（超出合成宽限）-> pollUserInputNow 立即全部隐藏
    tick = 52000;
    lastInput = 51950;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);
    assert.equal(indicator.getState().view.tray.tone, 'idle');

    // 5. yielding 期间（用户仍在操作）act 继续返回 busy 不执行，且绝不闪烁/重现提示
    sentBatches.length = 0;
    const renderCountBeforeBusyAct = uiStub.calls.filter(
      (c) => c.op === 'renderSolidOverlay' || c.op === 'renderRingOverlay' || c.op === 'renderBadgeOverlay'
    ).length;

    const busyAct = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({
        goal: '退让期间尝试操作',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(busyAct.status, 200);
    const busyBody = await busyAct.json();
    assert.equal(busyBody.ok, false);
    assert.equal(busyBody.busy, true);
    assert.equal(sentBatches.length, 0, 'yielding 期间 act 不得执行任何注入');
    assert.equal(indicator.getState().state, 'yielding');
    const renderCountAfterBusyAct = uiStub.calls.filter(
      (c) => c.op === 'renderSolidOverlay' || c.op === 'renderRingOverlay' || c.op === 'renderBadgeOverlay'
    ).length;
    assert.equal(renderCountAfterBusyAct, renderCountBeforeBusyAct, 'yielding 期间 act 不得闪烁重绘提示');

    // 6. 用户停手达到空闲阈值（idleMs >= 1500ms）后，无新动作不自动重现
    tick = 55000; // idleMs = 3050 >= 1500
    assert.equal(safety.isUserBusy().busy, false);
    assert.equal(indicator.pollUserInputNow(), false);
    assert.equal(indicator.getState().state, 'yielding');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);

    // 7. 下一次 agent act（带 X-Flick-Controller: muse）-> 重新显示，名牌正确显示 muse
    const actAfterIdle = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({
        goal: '用户停手后继续',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(actAfterIdle.status, 200);
    assert.equal((await actAfterIdle.json()).ok, true);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'muse');

    // 8. 再次退让 -> 停手 -> 下一次 observe（带 X-Flick-Controller: antigravity）重现且名牌为 antigravity
    tick = 58000;
    lastInput = 57950;
    assert.equal(indicator.pollUserInputNow(), true);
    assert.equal(indicator.getState().state, 'yielding');
    tick = 61000; // 用户停手
    assert.equal(indicator.getState().state, 'yielding');

    const obsReappear = await fetch(`${baseUrl}/v1/observe`, {
      method: 'POST',
      headers: makeHeaders('antigravity'),
      body: '{}',
    });
    assert.equal(obsReappear.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'antigravity');

    // 9. 身份头缺失 -> 圆环与边框仍显示，但名牌不显示
    const obsNoHeader = await fetch(`${baseUrl}/v1/observe`, {
      method: 'POST',
      headers: makeHeaders(undefined),
      body: '{}',
    });
    assert.equal(obsNoHeader.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);
    assert.equal(indicator.getState().controller, '');

    // 10. 身份头只作显示不作鉴权：无 Bearer token 即使带 X-Flick-Controller 仍 401
    const unauth = await fetch(`${baseUrl}/v1/observe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Flick-Controller': 'muse',
      },
      body: '{}',
    });
    assert.equal(unauth.status, 401);

    // 11. 空闲超时到期 -> 边框、圆环、名牌全部消失
    await fetch(`${baseUrl}/v1/observe`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: '{}',
    });
    assert.equal(indicator.getState().view.controllerBadge.visible, true);
    assert.equal(timers.fireLatest(), true);
    assert.equal(indicator.getState().state, 'idle');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);

    // 12. 高风险挂起 -> approval（显示橙框+橙环+名牌+浮窗）-> 批准执行 -> idle-keep，保留控制者名牌
    const highRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers: makeHeaders('muse'),
      body: JSON.stringify({
        goal: '高风险支付',
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(highRes.status, 202);
    const batchId = (await highRes.json()).pendingApproval.batchId;
    assert.equal(indicator.getState().state, 'approval');
    assert.equal(indicator.getState().view.banner.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.text, 'muse');

    const appRes = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers: makeHeaders(undefined),
      body: JSON.stringify({ batchId, approve: true }),
    });
    assert.equal(appRes.status, 200);
    assert.equal(indicator.getState().state, 'idle-keep');
    assert.equal(indicator.getState().view.controllerBadge.text, 'muse');
    timers.fireLatest();

    // 13. Esc 急停 -> stopped（提示全隐、托盘红点，不被 Esc 按键误触发 yielding），resume -> idle
    escPressed = true;
    lastInput = tick; // Esc 本身也会刷新 GetLastInputInfo
    assert.equal(safety.checkEmergencyStop(), true);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(indicator.pollUserInputNow(), false, 'stopped 状态不得被 Esc 按键自身退让隐藏');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);
    assert.equal(indicator.getState().view.banner.visible, false);
    assert.equal(indicator.getState().view.tray.visible, true);
    assert.equal(indicator.getState().view.tray.tone, 'stopped');
    assert.deepEqual(indicator.getState().view.tray.colorRgb, INDICATOR_COLORS.stopped);

    const resumeRes = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers: makeHeaders(undefined),
      body: '{}',
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(indicator.getState().state, 'idle');
  } finally {
    indicator.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('indicatorIdleTimeoutMs=0 时关闭空闲保持，acting 结束立即回 idle', () => {
  const { native, calls } = createNativeIndicatorStub();
  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 0,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });

  indicator.setState('acting', '短动作', { controller: 'muse' });
  assert.equal(indicator.getState().state, 'acting');
  indicator.setState('idle');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(indicator.getState().idleTimerActive, false);
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, 6);
  indicator.dispose();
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
      userInputPollIntervalMs: 0,
      pumpIntervalMs: 0,
    });
    indicator.setState('acting', '测试容错', { controller: 'muse' });
    indicator.pollCursorNow();
    indicator.setState('idle-keep');
    indicator.setState('yielding');
    indicator.setState('approval', '高风险');
    indicator.setState('stopped');
    indicator.setState('idle');
    indicator.dispose();
  });
  assert.ok(warns.length > 0, '失败应记录告警日志');

  if (process.platform !== 'win32') {
    const nonWinWarns = [];
    assert.doesNotThrow(() => {
      const indicator = createIndicator({
        native: createNative(),
        logger: { warn: (m) => nonWinWarns.push(m) },
        indicatorIdleTimeoutMs: 0,
        cursorPollIntervalMs: 0,
        userInputPollIntervalMs: 0,
        pumpIntervalMs: 0,
      });
      indicator.setState('acting', '跨平台安全', { controller: 'muse' });
      indicator.pollCursorNow();
      indicator.setState('idle');
      indicator.dispose();
    });
    assert.ok(nonWinWarns.length > 0);
  }
});

test('托盘右键菜单与左键双击动作映射：查看状态、一键禁用（提示全隐+红点）与启用恢复', () => {
  // 1. 纯函数：菜单项构建与命令映射
  const idleItems = buildTrayMenuItems('idle');
  assert.equal(idleItems.length, 3);
  assert.equal(idleItems[0].id, TRAY_MENU_CMD.STATUS);
  assert.equal(idleItems[0].enabled, false);
  assert.match(idleItems[0].label, /空闲/);
  assert.equal(idleItems[1].type, 'separator');
  assert.equal(idleItems[2].id, TRAY_MENU_CMD.DISABLE);
  assert.equal(idleItems[2].enabled, true);

  const stoppedItems = buildTrayMenuItems('stopped', { stopReason: 'tray_disable' });
  assert.equal(stoppedItems[0].id, TRAY_MENU_CMD.STATUS);
  assert.equal(stoppedItems[0].enabled, false);
  assert.match(stoppedItems[0].label, /已禁用.*托盘禁用/);
  assert.equal(stoppedItems[2].id, TRAY_MENU_CMD.ENABLE);
  assert.equal(stoppedItems[2].enabled, true);

  assert.equal(mapTrayMenuCommand(TRAY_MENU_CMD.DISABLE), 'disable');
  assert.equal(mapTrayMenuCommand(TRAY_MENU_CMD.ENABLE), 'enable');
  assert.equal(mapTrayMenuCommand(TRAY_MENU_CMD.STATUS), 'status');
  assert.equal(mapTrayMenuCommand(0), null);
  assert.equal(mapTrayMenuCommand(9999), null);

  assert.equal(mapTrayIconEvent(TRAY_EVENTS.RBUTTONUP, { isStopped: false }), 'open_menu');
  assert.equal(mapTrayIconEvent(TRAY_EVENTS.CONTEXTMENU, { isStopped: true }), 'open_menu');
  assert.equal(mapTrayIconEvent(TRAY_EVENTS.LBUTTONDBLCLK, { isStopped: false }), 'disable');
  assert.equal(mapTrayIconEvent(TRAY_EVENTS.LBUTTONDBLCLK, { isStopped: true }), 'enable');
  assert.equal(mapTrayIconEvent(0x0200, { isStopped: false }), null);

  // tooltip 包含停法原因且无原因时保持兼容文案
  assert.equal(formatTrayTooltip('stopped'), 'Flick - 急停');
  assert.equal(
    formatTrayTooltip('stopped', '', { stopReason: 'tray_disable' }),
    'Flick - 急停（托盘禁用）'
  );
  assert.equal(
    formatTrayTooltip('stopped', '', { stopReason: 'hotkey_emergency_stop' }),
    'Flick - 急停（Ctrl+Alt+Esc）'
  );

  // 2. 与 SafetyManager 接线：右键菜单禁用 -> 提示全隐+红点；右键启用 -> 恢复；左键双击切换
  let nextMenuCmd = TRAY_MENU_CMD.DISABLE;
  let capturedTrayOnEvent = null;
  const shownMenus = [];
  const { native: baseNative, calls } = createNativeIndicatorStub();
  const native = {
    ...baseNative,
    createTrayIcon(opts) {
      capturedTrayOnEvent = opts.onEvent;
      return baseNative.createTrayIcon(opts);
    },
    showTrayMenu(handle, items) {
      shownMenus.push(items);
      return nextMenuCmd;
    },
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 30000,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });
  const safety = new SafetyManager({ native, indicator });

  try {
    assert.equal(typeof capturedTrayOnEvent, 'function');

    // 先进入 acting 显示边框/圆环/名牌
    indicator.setState('acting', '操作中', { controller: 'muse' });
    assert.equal(indicator.getState().view.border.visible, true);
    assert.equal(indicator.getState().view.cursorRing.visible, true);
    assert.equal(indicator.getState().view.controllerBadge.visible, true);

    // 模拟右键菜单选择「禁用」
    const hidesBefore = calls.filter((c) => c.op === 'hideOverlayWindow').length;
    nextMenuCmd = TRAY_MENU_CMD.DISABLE;
    capturedTrayOnEvent({ mouseMsg: TRAY_EVENTS.RBUTTONUP });

    assert.equal(shownMenus.length, 1);
    assert.equal(shownMenus[0][2].id, TRAY_MENU_CMD.DISABLE);
    assert.equal(safety.isStopped(), true);
    assert.equal(safety.getStopReason(), 'tray_disable');
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(indicator.getState().view.border.visible, false);
    assert.equal(indicator.getState().view.cursorRing.visible, false);
    assert.equal(indicator.getState().view.controllerBadge.visible, false);
    assert.equal(indicator.getState().view.banner.visible, false);
    assert.equal(indicator.getState().view.tray.tone, 'stopped');
    assert.deepEqual(indicator.getState().view.tray.colorRgb, INDICATOR_COLORS.stopped);
    assert.equal(indicator.getState().view.tray.tooltip, 'Flick - 急停（托盘禁用）');
    assert.ok(calls.filter((c) => c.op === 'hideOverlayWindow').length >= hidesBefore + 6);

    // 模拟右键菜单选择「启用」
    nextMenuCmd = TRAY_MENU_CMD.ENABLE;
    capturedTrayOnEvent({ mouseMsg: TRAY_EVENTS.RBUTTONUP });

    assert.equal(shownMenus.length, 2);
    assert.equal(shownMenus[1][2].id, TRAY_MENU_CMD.ENABLE);
    assert.equal(safety.isStopped(), false);
    assert.equal(safety.getStopReason(), null);
    assert.equal(indicator.getState().state, 'idle');
    assert.deepEqual(indicator.getState().view.tray.colorRgb, INDICATOR_COLORS.idle);
    assert.equal(indicator.getState().view.tray.tooltip, 'Flick - 空闲');

    // 模拟左键双击直接切换禁用 / 启用
    capturedTrayOnEvent({ mouseMsg: TRAY_EVENTS.LBUTTONDBLCLK });
    assert.equal(safety.isStopped(), true);
    assert.equal(safety.getStopReason(), 'tray_disable');
    assert.equal(indicator.getState().state, 'stopped');

    capturedTrayOnEvent({ mouseMsg: TRAY_EVENTS.LBUTTONDBLCLK });
    assert.equal(safety.isStopped(), false);
    assert.equal(safety.getStopReason(), null);
    assert.equal(indicator.getState().state, 'idle');
  } finally {
    indicator.dispose();
  }
});

test('高风险审批可点击直批卡：不抢焦点渲染双按钮，端到端原地点击批准与拒绝', async () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const layout = computeApprovalCardLayout(workArea, '关闭记事本');
  assert.equal(layout.exStyle, INTERACTIVE_OVERLAY_EX_STYLE);
  assert.equal(layout.buttons.length, 2);
  assert.equal(layout.buttons[0].id, 'approve');
  assert.equal(layout.buttons[1].id, 'reject');
  assert.equal(
    hitTestApprovalCard(layout, layout.buttons[0].x + 5, layout.buttons[0].y + 5),
    'approve'
  );
  assert.equal(
    hitTestApprovalCard(layout, layout.buttons[1].x + 5, layout.buttons[1].y + 5),
    'reject'
  );
  assert.equal(hitTestApprovalCard(layout, 0, 0), null);

  let renderedCard = null;
  let closedTargets = [];
  const winInfo = {
    hwnd: 500,
    pid: 99,
    title: 'Notepad',
    process: 'notepad.exe',
    rect: { x: 0, y: 0, width: 800, height: 600 },
  };
  const uiStub = createNativeIndicatorStub();
  const native = {
    ...uiStub.native,
    renderPersistPromptOverlay: (hwnd, opts) => {
      renderedCard = { hwnd, ...opts };
      return true;
    },
    getTickCount: () => 50000,
    getLastInputTime: () => 1000,
    isKeyDown: () => false,
    wasKeyPressed: () => false,
    getForegroundWindow: () => winInfo,
    getFocusedWindow: () => ({ hwnd: 500, hwndActive: 500, hwndFocus: 501 }),
    getWindowInfo: (h) => (h === 500 ? winInfo : null),
    listWindows: () => [winInfo],
    focusWindow: () => true,
    closeWindow: (hwnd) => {
      closedTargets.push(hwnd);
      return true;
    },
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => inputs.length,
  };

  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: 0,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });
  const safety = new SafetyManager({ native, indicator });
  const uia = { snapshot: () => ({ controls: [], truncated: false }) };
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
  const windowManager = createWindowManager({ native, safety, observer });
  const token = 'test-approval-card-token-123456';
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
    // 1. 触发 window:close 202 挂起 -> 渲染可点击审批卡
    const res1 = await fetch(`${baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:99' }),
    });
    assert.equal(res1.status, 202);
    assert.equal(safety.pendingCount(), 1);
    assert.ok(renderedCard, '应通过 renderPersistPromptOverlay 渲染审批卡');
    assert.equal(renderedCard.buttons[0].id, 'approve');

    // 原地点击「拒绝」按钮 -> 待审批清空，未执行 close
    const rejectBtn = renderedCard.buttons[1];
    renderedCard.onClick({ x: rejectBtn.x + 5, y: rejectBtn.y + 5 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(safety.pendingCount(), 0);
    assert.equal(closedTargets.length, 0);

    // 2. 再次触发挂起，原地点击「批准执行」按钮 -> 校验通过并原地执行 close
    const res2 = await fetch(`${baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:99' }),
    });
    assert.equal(res2.status, 202);
    assert.equal(safety.pendingCount(), 1);
    const approveBtn = renderedCard.buttons[0];
    renderedCard.onClick({ x: approveBtn.x + 5, y: approveBtn.y + 5 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(safety.pendingCount(), 0);
    assert.deepEqual(closedTargets, [500]);
  } finally {
    await new Promise((r) => server.close(r));
    indicator.dispose();
  }
});

test('托盘运维菜单项：注册 onTrayOpsAction 后展示打开目录与退出项并准确分发', () => {
  const opsCalled = [];
  const uiStub = createNativeIndicatorStub();
  const indicator = createIndicator({
    native: uiStub.native,
    cursorPollIntervalMs: 0,
    userInputPollIntervalMs: 0,
    pumpIntervalMs: 0,
  });

  try {
    // 默认不包含运维项（保持精简兼容）
    assert.equal(indicator.getTrayMenuItems().length, 3);

    indicator.setTrayOpsActionHandler((action) => opsCalled.push(action));
    const items = indicator.getTrayMenuItems();
    assert.ok(items.some((i) => i.id === TRAY_MENU_CMD.OPEN_SAVES));
    assert.ok(items.some((i) => i.id === TRAY_MENU_CMD.OPEN_LOGS));
    assert.ok(items.some((i) => i.id === TRAY_MENU_CMD.QUIT));

    assert.deepEqual(indicator.handleTrayMenuCommand(TRAY_MENU_CMD.OPEN_SAVES), {
      action: 'open_saves',
      handled: true,
    });
    assert.deepEqual(indicator.handleTrayMenuCommand(TRAY_MENU_CMD.OPEN_LOGS), {
      action: 'open_logs',
      handled: true,
    });
    assert.deepEqual(indicator.handleTrayMenuCommand(TRAY_MENU_CMD.QUIT), {
      action: 'quit',
      handled: true,
    });
    assert.deepEqual(opsCalled, ['open_saves', 'open_logs', 'quit']);
  } finally {
    indicator.dispose();
  }
});
