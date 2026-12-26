// 被控提示模块：系统托盘图标 + 屏幕四边彩色边框 + 右下角小浮窗
// 纯状态机与视图计算逻辑与 Win32 调用彻底分离，便于单测；所有 Win32 异常只记日志绝不抛错。

export const INDICATOR_STATES = Object.freeze(['idle', 'acting', 'approval', 'stopped']);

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
export const DEFAULT_MAX_GOAL_LENGTH = 48;
export const MAX_TRAY_TOOLTIP_LENGTH = 127; // NOTIFYICONDATAW.szTip 最大 127 个 UTF-16 字符 + '\0'

// 各状态配色（RGB）
export const INDICATOR_COLORS = Object.freeze({
  idle: Object.freeze([34, 197, 94]), // 绿色：空闲就绪
  acting: Object.freeze([37, 99, 235]), // 蓝色：执行中
  approval: Object.freeze([249, 115, 22]), // 橙色：高风险等待审批
  stopped: Object.freeze([239, 68, 68]), // 红色：急停
  bannerBg: Object.freeze([24, 24, 28]), // 小浮窗深色底
  bannerText: Object.freeze([255, 255, 255]), // 小浮窗白字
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
 * 生成右下角小浮窗文案。
 * - acting 且 goal 为空：固定「Flick 执行中 · 按 Esc 急停」
 * - acting 且有 goal：「<截断后 goal> · 按 Esc 急停」
 * - approval：提示待审批 + goal +「按 Esc 急停」
 * - idle / stopped：空串（不显示浮窗）
 */
export function formatBannerText(state, goal = '', maxGoalLength = DEFAULT_MAX_GOAL_LENGTH) {
  const shortGoal = truncateGoal(goal, maxGoalLength);
  if (state === 'acting') {
    return shortGoal ? `${shortGoal} · 按 Esc 急停` : 'Flick 执行中 · 按 Esc 急停';
  }
  if (state === 'approval') {
    return shortGoal ? `待审批: ${shortGoal} · 按 Esc 急停` : 'Flick 待审批 · 按 Esc 急停';
  }
  return '';
}

/**
 * 生成系统托盘 tooltip 文案（覆盖空闲/执行中/待审批/急停，限长 127 UTF-16 码元）。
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
 * 纯函数：根据状态和 goal 计算完整的提示视图模型（托盘 + 边框 + 小浮窗）。
 */
export function computeIndicatorView(
  state,
  goal = '',
  { maxGoalLength = DEFAULT_MAX_GOAL_LENGTH, borderThickness = DEFAULT_BORDER_THICKNESS_PX } = {}
) {
  if (!INDICATOR_STATE_SET.has(state)) {
    throw new RangeError(`非法指示器状态: "${String(state)}"`);
  }
  const cleanGoal = truncateGoal(goal, maxGoalLength);
  const showOverlay = state === 'acting' || state === 'approval';
  const accentColor = INDICATOR_COLORS[state];

  return {
    state,
    goal: cleanGoal,
    tray: {
      visible: true,
      tooltip: formatTrayTooltip(state, goal),
      colorRgb: accentColor,
      tone: state,
    },
    border: {
      visible: showOverlay,
      thicknessPx: borderThickness,
      colorRgb: accentColor,
      alpha: 230,
      exStyle: OVERLAY_EX_STYLE,
    },
    banner: {
      visible: showOverlay,
      text: formatBannerText(state, goal, maxGoalLength),
      borderColorRgb: accentColor,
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
 * - setState(state, goal) 驱动状态机并同步托盘、四边边框与右下角小浮窗
 * - dispose() 清理托盘图标、overlay 窗口与消息泵定时器（幂等）
 * - 所有 Win32 失败只记录日志，绝不向调用方抛错
 */
export function createIndicator({
  native = null,
  logger = console,
  maxGoalLength = DEFAULT_MAX_GOAL_LENGTH,
  borderThickness = DEFAULT_BORDER_THICKNESS_PX,
  pumpIntervalMs = 200,
  trayId = 1,
} = {}) {
  let currentState = 'idle';
  let currentGoal = '';
  let currentView = computeIndicatorView('idle', '', { maxGoalLength, borderThickness });
  let disposed = false;

  let trayHandle = null;
  let borderHwnds = null; // 4 个边窗句柄 [top, bottom, left, right]
  let bannerHwnd = 0;
  let pumpTimer = null;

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

  function safeCall(opName, fn) {
    try {
      return fn();
    } catch (err) {
      logWarn(`${opName} 失败: ${err instanceof Error ? err.message : String(err)}`);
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

  function ensureOverlayWindows() {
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

  function hideOverlays() {
    if (!native || typeof native.hideOverlayWindow !== 'function') return;
    if (Array.isArray(borderHwnds)) {
      for (let i = 0; i < borderHwnds.length; i++) {
        const hwnd = borderHwnds[i];
        if (hwnd) {
          safeCall(`hideOverlayWindow(border[${i}])`, () => native.hideOverlayWindow(hwnd));
        }
      }
    }
    if (bannerHwnd) {
      safeCall('hideOverlayWindow(banner)', () => native.hideOverlayWindow(bannerHwnd));
    }
  }

  function syncOverlays(view) {
    if (!native) return;
    if (!view.border.visible) {
      hideOverlays();
      return;
    }

    ensureOverlayWindows();

    const screenInfo =
      typeof native.getPrimaryScreenInfo === 'function'
        ? safeCall('getPrimaryScreenInfo', () => native.getPrimaryScreenInfo())
        : null;
    if (!screenInfo || !(screenInfo.width > 0) || !(screenInfo.height > 0)) {
      return;
    }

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

    if (bannerHwnd && view.banner.visible && typeof native.renderBannerOverlay === 'function') {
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
  }

  function pumpOnce() {
    if (native && typeof native.pumpMessages === 'function') {
      safeCall('pumpMessages', () => native.pumpMessages());
    }
  }

  // 启动即注册托盘图标（空闲状态）
  syncTray(currentView);
  pumpOnce();

  return {
    setState(nextState, goal = '') {
      if (disposed) return currentView;
      if (!INDICATOR_STATE_SET.has(nextState)) {
        logWarn(`忽略非法状态: "${String(nextState)}"`);
        return currentView;
      }

      currentState = nextState;
      currentGoal = typeof goal === 'string' ? goal : '';
      currentView = computeIndicatorView(currentState, currentGoal, {
        maxGoalLength,
        borderThickness,
      });

      syncTray(currentView);
      syncOverlays(currentView);
      pumpOnce();

      return currentView;
    },

    getState() {
      return {
        state: currentState,
        goal: currentGoal,
        disposed,
        view: currentView,
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      stopPump();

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
        if (bannerHwnd) {
          safeCall('destroyOverlayWindow(banner)', () => native.destroyOverlayWindow(bannerHwnd));
        }
      }
      borderHwnds = null;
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
