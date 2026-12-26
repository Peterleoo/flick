// 被控提示模块：系统托盘图标 + 屏幕四边常显彩色边框 + 光标跟随彩色圆环 + 高风险审批浮窗
// 纯状态机与视图计算逻辑与 Win32 调用彻底分离，便于单测；所有 Win32 异常只记日志绝不抛错。

export const INDICATOR_STATES = Object.freeze(['idle', 'idle-keep', 'acting', 'approval', 'stopped']);

const INDICATOR_STATE_SET = new Set(INDICATOR_STATES);

// Win32 扩展窗口样式：分层 + 鼠标穿透 + 置顶 + 工具窗（不进任务栏/Alt-Tab）+ 不抢焦点
export const WS_EX = Object.freeze({
  TOPMOST: 0x00000008,
  TRANSPARENT: 0x00000020,
  TOOLWINDOW: 0x00000080,
  LAYERED: 0x00080000,
  NOACTIVATE: 0x08000000,
});

export const OVERLAY_EX_STYLE =
  WS_EX.LAYERED | WS_EX.TRANSPARENT | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE;

export const DEFAULT_BORDER_THICKNESS_PX = 4;
export const DEFAULT_RING_RADIUS_PX = 34; // 直径 68px（64-76px 区间，容纳环内居中「Peter」字样）
export const DEFAULT_RING_THICKNESS_PX = 4;
export const DEFAULT_RING_PADDING_PX = 2;
export const DEFAULT_RING_OFFSET_GAP_PX = 14; // 圆环中心相对光标水平偏移 = 环半径 + 14px，与光标不重叠
export const DEFAULT_RING_LABEL = 'Peter';
export const DEFAULT_INDICATOR_IDLE_TIMEOUT_MS = 30000;
export const DEFAULT_CURSOR_POLL_INTERVAL_MS = 40;
export const DEFAULT_MAX_GOAL_LENGTH = 48;
export const MAX_TRAY_TOOLTIP_LENGTH = 127; // NOTIFYICONDATAW.szTip 最大 127 个 UTF-16 字符 + '\0'

// 各状态配色（RGB）
export const INDICATOR_COLORS = Object.freeze({
  idle: Object.freeze([34, 197, 94]), // 绿色：空闲就绪（托盘）
  'idle-keep': Object.freeze([125, 165, 215]), // 浅蓝/灰蓝：会话空闲保持
  acting: Object.freeze([37, 99, 235]), // 蓝色：执行中
  approval: Object.freeze([249, 115, 22]), // 橙色：高风险等待审批
  stopped: Object.freeze([239, 68, 68]), // 红色：急停
  bannerBg: Object.freeze([24, 24, 28]), // 审批浮窗深色底
  bannerText: Object.freeze([255, 255, 255]), // 审批浮窗白字
});

/**
 * 清洗并按 Unicode 码点截断 goal 文本（不拆断 emoji 代理对）。
 */
export function truncateGoal(goal, maxLen = DEFAULT_MAX_GOAL_LENGTH) {
  if (typeof goal !== 'string') return '';
  const normalized = goal.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  const limit = Math.max(1, Math.floor(maxLen));
  const chars = Array.from(normalized);
  if (chars.length <= limit) return normalized;
  if (limit === 1) return '…';
  return `${chars.slice(0, limit - 1).join('')}…`;
}

/**
 * 按 UTF-16 码元上限安全截断托盘 tooltip（不超过 127 码元且不拆断代理对）。
 */
export function clampTrayTooltip(text, maxUnits = MAX_TRAY_TOOLTIP_LENGTH) {
  if (typeof text !== 'string') return '';
  if (text.length <= maxUnits) return text;
  let cut = Math.max(0, maxUnits - 1);
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      cut -= 1;
    }
  }
  return `${text.slice(0, cut)}…`;
}

/**
 * 生成右下角浮窗文案。
 * 浮窗已简化为仅在高风险挂起审批时显示：
 * - approval：提示待审批 + goal +「按 Esc 急停」
 * - acting / idle / idle-keep / stopped：空串（不显示浮窗）
 */
export function formatBannerText(state, goal = '', maxGoalLength = DEFAULT_MAX_GOAL_LENGTH) {
  if (state !== 'approval') return '';
  const shortGoal = truncateGoal(goal, maxGoalLength);
  return shortGoal ? `待审批: ${shortGoal} · 按 Esc 急停` : 'Flick 待审批 · 按 Esc 急停';
}

/**
 * 生成系统托盘 tooltip 文案（覆盖空闲/执行中/待审批/急停，限长 127 UTF-16 码元）。
 * idle-keep 时托盘保持现有空闲状态显示。
 */
export function formatTrayTooltip(state, goal = '') {
  const shortGoal = truncateGoal(goal, 64);
  if (state === 'acting') {
    return clampTrayTooltip(shortGoal ? `Flick - 执行中: ${shortGoal}` : 'Flick - 执行中');
  }
  if (state === 'approval') {
    return clampTrayTooltip(shortGoal ? `Flick - 待审批: ${shortGoal}` : 'Flick - 待审批');
  }
  if (state === 'stopped') {
    return 'Flick - 急停';
  }
  return 'Flick - 空闲';
}

/**
 * 纯函数：根据状态和 goal 计算完整的提示视图模型（托盘 + 四周框 + 光标圆环 + 审批浮窗）。
 */
export function computeIndicatorView(
  state,
  goal = '',
  {
    maxGoalLength = DEFAULT_MAX_GOAL_LENGTH,
    borderThickness = DEFAULT_BORDER_THICKNESS_PX,
    ringRadius = DEFAULT_RING_RADIUS_PX,
    ringThickness = DEFAULT_RING_THICKNESS_PX,
    ringOffsetGap = DEFAULT_RING_OFFSET_GAP_PX,
    ringLabel = DEFAULT_RING_LABEL,
  } = {}
) {
  if (!INDICATOR_STATE_SET.has(state)) {
    throw new RangeError(`非法指示器状态: "${String(state)}"`);
  }
  const cleanGoal = truncateGoal(goal, maxGoalLength);
  const showSessionOverlay = state !== 'idle';
  const showBanner = state === 'approval';
  const overlayColor = INDICATOR_COLORS[state];
  const trayTone = state === 'idle-keep' ? 'idle' : state;
  const trayColor = INDICATOR_COLORS[trayTone];
  const borderAlpha = state === 'idle-keep' ? 190 : 230;
  const ringAlpha = state === 'idle-keep' ? 195 : 235;

  return {
    state,
    goal: cleanGoal,
    tray: {
      visible: true,
      tooltip: formatTrayTooltip(state, goal),
      colorRgb: trayColor,
      tone: trayTone,
    },
    border: {
      visible: showSessionOverlay,
      thicknessPx: borderThickness,
      colorRgb: overlayColor,
      alpha: borderAlpha,
      exStyle: OVERLAY_EX_STYLE,
    },
    cursorRing: {
      visible: showSessionOverlay,
      radiusPx: ringRadius,
      thicknessPx: ringThickness,
      offsetGapPx: ringOffsetGap,
      label: typeof ringLabel === 'string' ? ringLabel : DEFAULT_RING_LABEL,
      colorRgb: overlayColor,
      alpha: ringAlpha,
      exStyle: OVERLAY_EX_STYLE,
    },
    banner: {
      visible: showBanner,
      text: formatBannerText(state, goal, maxGoalLength),
      borderColorRgb: overlayColor,
      bgColorRgb: INDICATOR_COLORS.bannerBg,
      textColorRgb: INDICATOR_COLORS.bannerText,
      alpha: 235,
      exStyle: OVERLAY_EX_STYLE,
    },
  };
}

/**
 * 纯函数：计算主屏幕四条不重叠边框矩形（top / bottom / left / right）。
 */
export function computeBorderRects(screenRect, thickness = DEFAULT_BORDER_THICKNESS_PX) {
  const sx = Math.floor(screenRect?.x ?? 0);
  const sy = Math.floor(screenRect?.y ?? 0);
  const w = Math.max(0, Math.floor(screenRect?.width ?? 0));
  const h = Math.max(0, Math.floor(screenRect?.height ?? 0));
  const t = Math.max(1, Math.min(Math.floor(thickness), Math.floor(Math.min(w, h) / 2) || 1));
  const sideH = Math.max(0, h - t * 2);

  return [
    { edge: 'top', x: sx, y: sy, width: w, height: t },
    { edge: 'bottom', x: sx, y: sy + Math.max(0, h - t), width: w, height: t },
    { edge: 'left', x: sx, y: sy + t, width: t, height: sideH },
    { edge: 'right', x: sx + Math.max(0, w - t), y: sy + t, width: t, height: sideH },
  ];
}

/**
 * 纯函数：根据光标物理坐标计算圆环 overlay 窗口矩形。
 * - 默认位于光标右方：圆环中心 X = cursorX + radius + offsetGap（默认半径 + 14px），与光标不重叠
 * - 当提供 screenRect 且右侧摆放会超出屏幕右边缘时，自动翻到光标左侧（中心 X = cursorX - radius - offsetGap）
 * - 支持负坐标多屏；提供 screenRect 时也会钳制垂直/极端边界避免出屏
 */
export function computeCursorRingRect(
  cursorPos,
  {
    radius = DEFAULT_RING_RADIUS_PX,
    padding = DEFAULT_RING_PADDING_PX,
    offsetGap = DEFAULT_RING_OFFSET_GAP_PX,
    screenRect = null,
  } = {}
) {
  const cx = Number.isFinite(cursorPos?.x) ? cursorPos.x : 0;
  const cy = Number.isFinite(cursorPos?.y) ? cursorPos.y : 0;
  const r = Math.max(2, Math.ceil(Number(radius) || DEFAULT_RING_RADIUS_PX));
  const pad = Math.max(0, Math.ceil(Number(padding) || 0));
  const gap = Number.isFinite(offsetGap)
    ? Math.max(0, Number(offsetGap))
    : DEFAULT_RING_OFFSET_GAP_PX;
  const size = (r + pad) * 2;
  const half = size / 2;
  const centerOffset = r + gap;

  const hasScreenBounds =
    Boolean(screenRect) &&
    Number.isFinite(screenRect.width) &&
    screenRect.width > 0 &&
    Number.isFinite(screenRect.height) &&
    screenRect.height > 0;

  let side = 'right';
  let x = Math.round(cx + centerOffset - half);
  let y = Math.round(cy - half);

  if (hasScreenBounds) {
    const screenLeft = Math.floor(Number.isFinite(screenRect.x) ? screenRect.x : 0);
    const screenTop = Math.floor(Number.isFinite(screenRect.y) ? screenRect.y : 0);
    const screenRight = screenLeft + Math.floor(screenRect.width);
    const screenBottom = screenTop + Math.floor(screenRect.height);

    if (x + size > screenRight) {
      side = 'left';
      x = Math.round(cx - centerOffset - half);
    }

    const maxX = Math.max(screenLeft, screenRight - size);
    const maxY = Math.max(screenTop, screenBottom - size);
    x = Math.max(screenLeft, Math.min(x, maxX));
    y = Math.max(screenTop, Math.min(y, maxY));
  }

  return {
    x,
    y,
    width: size,
    height: size,
    side,
  };
}

/**
 * 纯函数：计算右下角小浮窗位置（位于 workArea 内，自动避开任务栏）。
 */
export function computeBannerPosition(workArea, bannerWidth, bannerHeight, margin = 16) {
  const wx = Math.floor(workArea?.x ?? 0);
  const wy = Math.floor(workArea?.y ?? 0);
  const ww = Math.max(0, Math.floor(workArea?.width ?? 0));
  const wh = Math.max(0, Math.floor(workArea?.height ?? 0));
  const bw = Math.max(0, Math.floor(bannerWidth));
  const bh = Math.max(0, Math.floor(bannerHeight));

  return {
    x: Math.max(wx, wx + ww - bw - margin),
    y: Math.max(wy, wy + wh - bh - margin),
  };
}

/**
 * 创建被控提示器实例。
 * - 启动即尝试注册托盘图标（空闲状态）
 * - setState(state, goal, opts) 驱动状态机并同步托盘、四周边框、光标圆环与审批浮窗
 *   - acting -> idle 自动转入 idle-keep（边框与光标圆环保持浅蓝/灰蓝），超时 indicatorIdleTimeoutMs 后回 idle 消失
 *   - idle-keep 期间新动作重置计时
 *   - approval 保持橙框 + 橙环 + 审批浮窗直至审批结束
 *   - stopped 保持红框 + 红环直至 resume（无浮窗）
 * - dispose() 清理托盘图标、overlay 窗口与所有定时器（幂等）
 * - 所有 Win32 失败只记录日志，绝不向调用方抛错
 */
export function createIndicator({
  native = null,
  logger = console,
  maxGoalLength = DEFAULT_MAX_GOAL_LENGTH,
  borderThickness = DEFAULT_BORDER_THICKNESS_PX,
  ringRadius = DEFAULT_RING_RADIUS_PX,
  ringThickness = DEFAULT_RING_THICKNESS_PX,
  ringOffsetGap = DEFAULT_RING_OFFSET_GAP_PX,
  ringLabel = DEFAULT_RING_LABEL,
  indicatorIdleTimeoutMs = DEFAULT_INDICATOR_IDLE_TIMEOUT_MS,
  cursorPollIntervalMs = DEFAULT_CURSOR_POLL_INTERVAL_MS,
  pumpIntervalMs = 200,
  trayId = 1,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const idleTimeoutMs =
    Number.isFinite(indicatorIdleTimeoutMs) && indicatorIdleTimeoutMs >= 0
      ? Math.floor(indicatorIdleTimeoutMs)
      : DEFAULT_INDICATOR_IDLE_TIMEOUT_MS;

  const viewOpts = {
    maxGoalLength,
    borderThickness,
    ringRadius,
    ringThickness,
    ringOffsetGap,
    ringLabel,
  };

  let currentState = 'idle';
  let currentGoal = '';
  let currentView = computeIndicatorView('idle', '', viewOpts);
  let disposed = false;

  let trayHandle = null;
  let borderHwnds = null; // 4 个边窗句柄 [top, bottom, left, right]
  let ringHwnd = 0; // 光标圆环分层窗句柄
  let bannerHwnd = 0; // 审批浮窗句柄（仅 approval 按需创建）
  let pumpTimer = null;
  let cursorTimer = null;
  let idleTimer = null;

  let lastRingStyleKey = null;
  let lastRingPos = null;
  let lastRingBounds = null;
  let cursorPollErrLogged = false;

  function logWarn(msg) {
    try {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[indicator] ${msg}`);
      } else if (logger && typeof logger.error === 'function') {
        logger.error(`[indicator] ${msg}`);
      }
    } catch {
      // 日志记录本身异常也不得影响主流程
    }
  }

  function safeCall(opName, fn, { silent = false } = {}) {
    try {
      return fn();
    } catch (err) {
      if (!silent) {
        logWarn(`${opName} 失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
  }

  function startPumpIfNeeded() {
    if (pumpTimer || disposed) return;
    if (!native || typeof native.pumpMessages !== 'function') return;
    if (!(pumpIntervalMs > 0)) return;
    pumpTimer = setInterval(() => {
      safeCall('pumpMessages', () => native.pumpMessages());
    }, pumpIntervalMs);
    if (typeof pumpTimer.unref === 'function') {
      pumpTimer.unref();
    }
  }

  function stopPump() {
    if (pumpTimer) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
  }

  function clearIdleTimer() {
    if (idleTimer !== null) {
      clearTimeoutFn(idleTimer);
      idleTimer = null;
    }
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (disposed || !(idleTimeoutMs > 0)) return;
    idleTimer = setTimeoutFn(() => {
      idleTimer = null;
      if (disposed || currentState !== 'idle-keep') return;
      applyState('idle', '');
    }, idleTimeoutMs);
    if (idleTimer && typeof idleTimer.unref === 'function') {
      idleTimer.unref();
    }
  }

  function stopCursorPolling() {
    if (cursorTimer) {
      clearInterval(cursorTimer);
      cursorTimer = null;
    }
  }

  function startCursorPollingIfNeeded() {
    if (cursorTimer || disposed) return;
    if (!native || typeof native.getCursorPos !== 'function') return;
    if (!ringHwnd) return;
    if (!(cursorPollIntervalMs > 0)) return;
    cursorTimer = setInterval(() => {
      syncCursorRing(currentView, { forceRedraw: false, fromPoll: true });
    }, cursorPollIntervalMs);
    if (typeof cursorTimer.unref === 'function') {
      cursorTimer.unref();
    }
  }

  function syncTray(view) {
    if (!native) return;
    if (!trayHandle) {
      if (typeof native.createTrayIcon === 'function') {
        trayHandle = safeCall('createTrayIcon', () =>
          native.createTrayIcon({
            id: trayId,
            tooltip: view.tray.tooltip,
            colorRgb: view.tray.colorRgb,
          })
        );
        if (trayHandle) {
          startPumpIfNeeded();
        }
      }
      return;
    }
    if (typeof native.updateTrayIcon === 'function') {
      safeCall('updateTrayIcon', () =>
        native.updateTrayIcon(trayHandle, {
          tooltip: view.tray.tooltip,
          colorRgb: view.tray.colorRgb,
        })
      );
    }
  }

  function ensureBorderAndRingWindows() {
    if (!native || typeof native.createOverlayWindow !== 'function') return;
    if (!borderHwnds) {
      borderHwnds = [0, 0, 0, 0];
    }
    for (let i = 0; i < 4; i++) {
      if (!borderHwnds[i]) {
        const hwnd = safeCall(`createOverlayWindow(border[${i}])`, () =>
          native.createOverlayWindow({ exStyle: OVERLAY_EX_STYLE })
        );
        if (hwnd) {
          borderHwnds[i] = hwnd;
          startPumpIfNeeded();
        }
      }
    }
    if (!ringHwnd) {
      const hwnd = safeCall('createOverlayWindow(cursorRing)', () =>
        native.createOverlayWindow({ exStyle: OVERLAY_EX_STYLE })
      );
      if (hwnd) {
        ringHwnd = hwnd;
        startPumpIfNeeded();
      }
    }
  }

  function ensureBannerWindow() {
    if (!native || typeof native.createOverlayWindow !== 'function') return;
    if (!bannerHwnd) {
      const hwnd = safeCall('createOverlayWindow(banner)', () =>
        native.createOverlayWindow({ exStyle: OVERLAY_EX_STYLE })
      );
      if (hwnd) {
        bannerHwnd = hwnd;
        startPumpIfNeeded();
      }
    }
  }

  function hideBannerWindow() {
    if (bannerHwnd && native && typeof native.hideOverlayWindow === 'function') {
      safeCall('hideOverlayWindow(banner)', () => native.hideOverlayWindow(bannerHwnd));
    }
  }

  function hideOverlays() {
    stopCursorPolling();
    lastRingStyleKey = null;
    lastRingPos = null;
    if (!native || typeof native.hideOverlayWindow !== 'function') return;
    if (Array.isArray(borderHwnds)) {
      for (let i = 0; i < borderHwnds.length; i++) {
        const hwnd = borderHwnds[i];
        if (hwnd) {
          safeCall(`hideOverlayWindow(border[${i}])`, () => native.hideOverlayWindow(hwnd));
        }
      }
    }
    if (ringHwnd) {
      safeCall('hideOverlayWindow(cursorRing)', () => native.hideOverlayWindow(ringHwnd));
    }
    hideBannerWindow();
  }

  function syncCursorRing(view, { forceRedraw = false, fromPoll = false } = {}) {
    if (disposed || !native || !view.cursorRing.visible || !ringHwnd) return;
    if (typeof native.getCursorPos !== 'function') return;

    const silent = fromPoll && cursorPollErrLogged;
    const pos = safeCall('getCursorPos', () => native.getCursorPos(), { silent });
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      if (fromPoll) cursorPollErrLogged = true;
      return;
    }

    const rect = computeCursorRingRect(pos, {
      radius: view.cursorRing.radiusPx,
      offsetGap: view.cursorRing.offsetGapPx,
      screenRect: lastRingBounds,
    });
    const styleKey = `${view.state}:${view.cursorRing.colorRgb.join(',')}:${view.cursorRing.alpha}:${view.cursorRing.radiusPx}:${view.cursorRing.thicknessPx}:${view.cursorRing.label}:${rect.width}`;

    if (
      !forceRedraw &&
      lastRingStyleKey === styleKey &&
      lastRingPos &&
      lastRingPos.x === rect.x &&
      lastRingPos.y === rect.y
    ) {
      cursorPollErrLogged = false;
      return;
    }

    const needsRedraw =
      forceRedraw ||
      lastRingStyleKey !== styleKey ||
      typeof native.moveOverlayWindow !== 'function';

    if (needsRedraw) {
      if (typeof native.renderRingOverlay !== 'function') return;
      const ok = safeCall(
        'renderRingOverlay',
        () =>
          native.renderRingOverlay(ringHwnd, {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            radius: view.cursorRing.radiusPx,
            thickness: view.cursorRing.thicknessPx,
            label: view.cursorRing.label,
            colorRgb: view.cursorRing.colorRgb,
            alpha: view.cursorRing.alpha,
          }),
        { silent }
      );
      if (ok !== null && ok !== false) {
        lastRingStyleKey = styleKey;
        lastRingPos = { x: rect.x, y: rect.y };
        cursorPollErrLogged = false;
      } else if (fromPoll) {
        cursorPollErrLogged = true;
      }
      return;
    }

    const ok = safeCall(
      'moveOverlayWindow(cursorRing)',
      () => native.moveOverlayWindow(ringHwnd, { x: rect.x, y: rect.y }),
      { silent }
    );
    if (ok !== null && ok !== false) {
      lastRingPos = { x: rect.x, y: rect.y };
      cursorPollErrLogged = false;
    } else if (fromPoll) {
      cursorPollErrLogged = true;
    }
  }

  function syncOverlays(view) {
    if (!native) return;
    if (!view.border.visible && !view.cursorRing.visible && !view.banner.visible) {
      hideOverlays();
      return;
    }

    ensureBorderAndRingWindows();

    const screenInfo =
      typeof native.getPrimaryScreenInfo === 'function'
        ? safeCall('getPrimaryScreenInfo', () => native.getPrimaryScreenInfo())
        : null;
    const virtualScreen =
      typeof native.getVirtualScreenRect === 'function'
        ? safeCall('getVirtualScreenRect', () => native.getVirtualScreenRect())
        : null;
    lastRingBounds =
      virtualScreen && virtualScreen.width > 0 && virtualScreen.height > 0
        ? virtualScreen
        : screenInfo && screenInfo.width > 0 && screenInfo.height > 0
          ? screenInfo
          : null;

    if (screenInfo && screenInfo.width > 0 && screenInfo.height > 0) {
      const rects = computeBorderRects(screenInfo, view.border.thicknessPx);
      if (Array.isArray(borderHwnds) && typeof native.renderSolidOverlay === 'function') {
        for (let i = 0; i < rects.length; i++) {
          const hwnd = borderHwnds[i];
          if (!hwnd) continue;
          const r = rects[i];
          safeCall(`renderSolidOverlay(${r.edge})`, () =>
            native.renderSolidOverlay(hwnd, {
              x: r.x,
              y: r.y,
              width: r.width,
              height: r.height,
              colorRgb: view.border.colorRgb,
              alpha: view.border.alpha,
            })
          );
        }
      }
    }

    // 光标圆环独立于 screenInfo，避免单点失败连带影响圆环
    cursorPollErrLogged = false;
    syncCursorRing(view, { forceRedraw: true, fromPoll: false });
    startCursorPollingIfNeeded();

    if (view.banner.visible) {
      ensureBannerWindow();
      if (
        bannerHwnd &&
        screenInfo &&
        screenInfo.width > 0 &&
        screenInfo.height > 0 &&
        typeof native.renderBannerOverlay === 'function'
      ) {
        safeCall('renderBannerOverlay', () =>
          native.renderBannerOverlay(bannerHwnd, {
            text: view.banner.text,
            workArea: screenInfo.workArea ?? {
              x: screenInfo.x ?? 0,
              y: screenInfo.y ?? 0,
              width: screenInfo.width,
              height: screenInfo.height,
            },
            borderColorRgb: view.banner.borderColorRgb,
            bgColorRgb: view.banner.bgColorRgb,
            textColorRgb: view.banner.textColorRgb,
            alpha: view.banner.alpha,
          })
        );
      }
    } else {
      hideBannerWindow();
    }
  }

  function pumpOnce() {
    if (native && typeof native.pumpMessages === 'function') {
      safeCall('pumpMessages', () => native.pumpMessages());
    }
  }

  function applyState(nextState, goal = '') {
    currentState = nextState;
    currentGoal = typeof goal === 'string' ? goal : '';
    currentView = computeIndicatorView(currentState, currentGoal, viewOpts);

    syncTray(currentView);
    syncOverlays(currentView);
    pumpOnce();

    return currentView;
  }

  // 启动即注册托盘图标（空闲状态）
  syncTray(currentView);
  pumpOnce();

  return {
    setState(nextState, goal = '', { immediate = false } = {}) {
      if (disposed) return currentView;
      if (!INDICATOR_STATE_SET.has(nextState)) {
        logWarn(`忽略非法状态: "${String(nextState)}"`);
        return currentView;
      }

      // acting 完成后转入 idle-keep，保持边框与光标圆环直至空闲超时
      if (nextState === 'idle' && currentState === 'acting' && !immediate && idleTimeoutMs > 0) {
        const view = applyState('idle-keep', '');
        armIdleTimer();
        return view;
      }

      if (nextState === 'idle-keep') {
        const view = applyState('idle-keep', '');
        armIdleTimer();
        return view;
      }

      // 新动作 / 审批挂起 / 急停 / 显式空闲均清除空闲保持计时器
      clearIdleTimer();
      return applyState(nextState, goal);
    },

    /**
     * 主动触发一次光标位置同步（供测试或外部手动刷新使用）。
     */
    pollCursorNow() {
      if (disposed) return;
      syncCursorRing(currentView, { forceRedraw: false, fromPoll: false });
    },

    getState() {
      return {
        state: currentState,
        goal: currentGoal,
        disposed,
        idleTimerActive: idleTimer !== null,
        view: currentView,
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearIdleTimer();
      stopCursorPolling();
      stopPump();
      lastRingStyleKey = null;
      lastRingPos = null;
      lastRingBounds = null;

      if (native && typeof native.destroyOverlayWindow === 'function') {
        if (Array.isArray(borderHwnds)) {
          for (let i = 0; i < borderHwnds.length; i++) {
            const hwnd = borderHwnds[i];
            if (hwnd) {
              safeCall(`destroyOverlayWindow(border[${i}])`, () =>
                native.destroyOverlayWindow(hwnd)
              );
            }
          }
        }
        if (ringHwnd) {
          safeCall('destroyOverlayWindow(cursorRing)', () =>
            native.destroyOverlayWindow(ringHwnd)
          );
        }
        if (bannerHwnd) {
          safeCall('destroyOverlayWindow(banner)', () => native.destroyOverlayWindow(bannerHwnd));
        }
      }
      borderHwnds = null;
      ringHwnd = 0;
      bannerHwnd = 0;

      if (trayHandle && native && typeof native.removeTrayIcon === 'function') {
        const handle = trayHandle;
        trayHandle = null;
        safeCall('removeTrayIcon', () => native.removeTrayIcon(handle));
      } else {
        trayHandle = null;
      }

      pumpOnce();
    },
  };
}
