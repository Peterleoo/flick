// 被控提示模块：系统托盘图标 + 屏幕四边常显彩色边框 + 光标跟随小圆环（内置四角星芒图标）+ 控制者名牌 pill + 高风险审批浮窗 + 用户输入退让
// 纯状态机与视图计算逻辑与 Win32 调用彻底分离，便于单测；所有 Win32 异常只记日志绝不抛错。

import { measureBadgeSize } from './native.mjs';

export const INDICATOR_STATES = Object.freeze([
  'idle',
  'idle-keep',
  'acting',
  'approval',
  'stopped',
  'yielding',
]);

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

// 可交互分层窗口样式（非 click-through、不抢焦点、不进任务栏、置顶）：用于 persist 介入保存提示卡
export const INTERACTIVE_OVERLAY_EX_STYLE =
  WS_EX.LAYERED | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE;

export const DEFAULT_BORDER_THICKNESS_PX = 4;
export const DEFAULT_RING_RADIUS_PX = 18; // 直径 36px
export const DEFAULT_RING_THICKNESS_PX = 3;
export const DEFAULT_RING_PADDING_PX = 2;
export const DEFAULT_RING_OFFSET_GAP_PX = 14; // 圆环中心相对光标水平偏移 = 环半径 + 14px，与光标不重叠
export const DEFAULT_RING_ICON = 'sparkle'; // 环内白色居中四角星芒小图标
export const DEFAULT_BADGE_HEIGHT_PX = 22;
export const DEFAULT_BADGE_GAP_PX = 6;
export const MAX_CONTROLLER_NAME_LENGTH = 24;
export const CONTROLLER_HEADER_NAME = 'x-flick-controller';
export const DEFAULT_INDICATOR_IDLE_TIMEOUT_MS = 30000;
export const DEFAULT_CURSOR_POLL_INTERVAL_MS = 40;
export const DEFAULT_USER_INPUT_POLL_INTERVAL_MS = 80; // <300ms 退让消失延迟
export const DEFAULT_MAX_GOAL_LENGTH = 48;
export const MAX_TRAY_TOOLTIP_LENGTH = 127; // NOTIFYICONDATAW.szTip 最大 127 个 UTF-16 字符 + '\0'

// 高风险审批可点击直批卡尺寸与按钮定义（复用 INTERACTIVE_OVERLAY_EX_STYLE，不抢焦点）
export const APPROVAL_CARD_WIDTH = 340;
export const APPROVAL_CARD_HEIGHT = 88;
export const APPROVAL_CARD_ACTIONS = Object.freeze([
  Object.freeze({ id: 'approve', label: '批准执行', variant: 'primary' }),
  Object.freeze({ id: 'reject', label: '拒绝 (Esc)', variant: 'danger' }),
]);

// 系统托盘右键菜单命令 ID 与回调鼠标事件常量
export const TRAY_MENU_CMD = Object.freeze({
  STATUS: 1000,
  DISABLE: 1001,
  ENABLE: 1002,
  OPEN_SAVES: 1003,
  OPEN_LOGS: 1004,
  QUIT: 1005,
});

export const TRAY_EVENTS = Object.freeze({
  RBUTTONUP: 0x0205, // WM_RBUTTONUP
  CONTEXTMENU: 0x007b, // WM_CONTEXTMENU
  LBUTTONDBLCLK: 0x0203, // WM_LBUTTONDBLCLK
});

const STOP_REASON_LABELS = Object.freeze({
  tray_disable: '托盘禁用',
  hotkey_emergency_stop: 'Ctrl+Alt+Esc',
  esc_emergency_stop: 'Esc',
  api_stop: 'API',
});

export function formatStopReasonLabel(stopReason) {
  if (typeof stopReason !== 'string') return '';
  const trimmed = stopReason.trim();
  if (!trimmed) return '';
  if (Object.prototype.hasOwnProperty.call(STOP_REASON_LABELS, trimmed)) {
    return STOP_REASON_LABELS[trimmed];
  }
  return truncateGoal(trimmed, 24);
}

// 各状态配色（RGB）
export const INDICATOR_COLORS = Object.freeze({
  idle: Object.freeze([34, 197, 94]), // 绿色：空闲就绪（托盘）
  'idle-keep': Object.freeze([125, 165, 215]), // 浅蓝/灰蓝：会话空闲保持
  acting: Object.freeze([37, 99, 235]), // 蓝色：执行中
  approval: Object.freeze([249, 115, 22]), // 橙色：高风险等待审批
  stopped: Object.freeze([239, 68, 68]), // 红色：急停
  ringIcon: Object.freeze([255, 255, 255]), // 环内四角星芒图标白字
  badgeBg: Object.freeze([24, 24, 28]), // 控制者名牌 pill 深色底
  badgeText: Object.freeze([255, 255, 255]), // 控制者名牌 pill 白字
  bannerBg: Object.freeze([24, 24, 28]), // 审批浮窗深色底
  bannerText: Object.freeze([255, 255, 255]), // 审批浮窗白字
});

/**
 * 规范化控制者名称（来自 X-Flick-Controller 请求头，仅作展示不作鉴权）：
 * 去控制字符、压缩空白、全小写、限长；缺失或空白返回空串（表示不显示名牌）。
 */
export function normalizeControllerName(raw, maxLen = MAX_CONTROLLER_NAME_LENGTH) {
  let value = raw;
  if (Array.isArray(value)) {
    value = value.find((entry) => typeof entry === 'string' && entry.trim().length > 0) ?? '';
  }
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return '';
  const limit = Math.max(1, Math.floor(maxLen));
  const chars = Array.from(cleaned);
  if (chars.length <= limit) return cleaned;
  return chars.slice(0, limit).join('');
}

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
 * 浮窗仅在高风险挂起审批时显示：
 * - approval：提示待审批 + goal +「按 Esc 急停」
 * - acting / idle / idle-keep / stopped / yielding：空串（不显示浮窗）
 */
export function formatBannerText(state, goal = '', maxGoalLength = DEFAULT_MAX_GOAL_LENGTH) {
  if (state !== 'approval') return '';
  const shortGoal = truncateGoal(goal, maxGoalLength);
  return shortGoal ? `待审批: ${shortGoal} · 按 Esc 急停` : 'Flick 待审批 · 按 Esc 急停';
}

/**
 * 生成系统托盘 tooltip 文案（覆盖空闲/执行中/待审批/急停，限长 127 UTF-16 码元）。
 * idle-keep / yielding 时托盘保持空闲状态显示。
 */
export function formatTrayTooltip(state, goal = '', { stopReason = null } = {}) {
  const shortGoal = truncateGoal(goal, 64);
  if (state === 'acting') {
    return clampTrayTooltip(shortGoal ? `Flick - 执行中: ${shortGoal}` : 'Flick - 执行中');
  }
  if (state === 'approval') {
    return clampTrayTooltip(shortGoal ? `Flick - 待审批: ${shortGoal}` : 'Flick - 待审批');
  }
  if (state === 'stopped') {
    const reasonLabel = formatStopReasonLabel(stopReason);
    return clampTrayTooltip(reasonLabel ? `Flick - 急停（${reasonLabel}）` : 'Flick - 急停');
  }
  return 'Flick - 空闲';
}

/**
 * 纯函数：生成托盘右键菜单项（顶部只读状态项 + 分隔线 + 一键禁用/启用切换项）。
 */
export function buildTrayMenuItems(
  state,
  { goal = '', stopReason = null, includeOps = false } = {}
) {
  const isStopped = state === 'stopped';
  const shortGoal = truncateGoal(goal, 32);
  let statusLabel = '状态: 空闲（已启用）';
  if (isStopped) {
    const reasonLabel = formatStopReasonLabel(stopReason);
    statusLabel = reasonLabel ? `状态: 已禁用（${reasonLabel}）` : '状态: 已禁用（急停）';
  } else if (state === 'acting') {
    statusLabel = shortGoal ? `状态: 执行中（${shortGoal}）` : '状态: 执行中';
  } else if (state === 'approval') {
    statusLabel = shortGoal ? `状态: 待审批（${shortGoal}）` : '状态: 待审批';
  }

  const items = [
    { id: TRAY_MENU_CMD.STATUS, label: statusLabel, enabled: false },
    { type: 'separator' },
    isStopped
      ? { id: TRAY_MENU_CMD.ENABLE, label: '启用 Flick（恢复）', enabled: true }
      : { id: TRAY_MENU_CMD.DISABLE, label: '禁用 Flick（急停）', enabled: true },
  ];

  if (includeOps) {
    items.push(
      { type: 'separator' },
      { id: TRAY_MENU_CMD.OPEN_SAVES, label: '打开标注保存目录', enabled: true },
      { id: TRAY_MENU_CMD.OPEN_LOGS, label: '打开动作日志目录', enabled: true },
      { type: 'separator' },
      { id: TRAY_MENU_CMD.QUIT, label: '退出 Flick', enabled: true }
    );
  }

  return items;
}

/**
 * 纯函数：将 Win32 托盘菜单命令 ID 映射为语义动作（'disable' | 'enable' | 'status' | 'open_saves' | 'open_logs' | 'quit' | null）。
 */
export function mapTrayMenuCommand(commandId) {
  const id = Number(commandId);
  if (id === TRAY_MENU_CMD.DISABLE) return 'disable';
  if (id === TRAY_MENU_CMD.ENABLE) return 'enable';
  if (id === TRAY_MENU_CMD.STATUS) return 'status';
  if (id === TRAY_MENU_CMD.OPEN_SAVES) return 'open_saves';
  if (id === TRAY_MENU_CMD.OPEN_LOGS) return 'open_logs';
  if (id === TRAY_MENU_CMD.QUIT) return 'quit';
  return null;
}

/**
 * 纯函数：将 Win32 托盘鼠标回调事件映射为交互意图（右键弹出菜单，左键双击切换禁用/启用）。
 */
export function mapTrayIconEvent(mouseMsg, { isStopped = false } = {}) {
  const code = Number(mouseMsg);
  if (code === TRAY_EVENTS.RBUTTONUP || code === TRAY_EVENTS.CONTEXTMENU) {
    return 'open_menu';
  }
  if (code === TRAY_EVENTS.LBUTTONDBLCLK) {
    return isStopped ? 'enable' : 'disable';
  }
  return null;
}

/**
 * 纯函数：根据状态、goal 与控制者名称计算完整的提示视图模型（托盘 + 四周框 + 光标圆环 + 控制者名牌 + 审批浮窗）。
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
    ringIcon = DEFAULT_RING_ICON,
    controller = '',
    badgeHeight = DEFAULT_BADGE_HEIGHT_PX,
    badgeGap = DEFAULT_BADGE_GAP_PX,
    stopReason = null,
  } = {}
) {
  if (!INDICATOR_STATE_SET.has(state)) {
    throw new RangeError(`非法指示器状态: "${String(state)}"`);
  }
  const cleanGoal = truncateGoal(goal, maxGoalLength);
  const cleanController = normalizeControllerName(controller);
  // idle / yielding / stopped（禁用急停）均隐藏全部屏幕提示（边框/圆环/名牌/浮窗），仅留托盘图标
  const showSessionOverlay = state !== 'idle' && state !== 'yielding' && state !== 'stopped';
  const showBanner = state === 'approval';
  const showControllerBadge = showSessionOverlay && cleanController.length > 0;
  const overlayColor = INDICATOR_COLORS[state] ?? INDICATOR_COLORS.idle;
  const trayTone = state === 'idle-keep' || state === 'yielding' ? 'idle' : state;
  const trayColor = INDICATOR_COLORS[trayTone];
  const borderAlpha = state === 'idle-keep' ? 190 : 230;
  const ringAlpha = state === 'idle-keep' ? 195 : 235;
  const badgeSize = showControllerBadge
    ? measureBadgeSize(cleanController, { height: badgeHeight })
    : { width: 0, height: 0 };

  return {
    state,
    goal: cleanGoal,
    controller: cleanController,
    tray: {
      visible: true,
      tooltip: formatTrayTooltip(state, goal, { stopReason }),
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
      diameterPx: ringRadius * 2,
      thicknessPx: ringThickness,
      offsetGapPx: ringOffsetGap,
      icon: typeof ringIcon === 'string' ? ringIcon : DEFAULT_RING_ICON,
      iconColorRgb: INDICATOR_COLORS.ringIcon,
      colorRgb: overlayColor,
      alpha: ringAlpha,
      exStyle: OVERLAY_EX_STYLE,
    },
    controllerBadge: {
      visible: showControllerBadge,
      text: cleanController,
      widthPx: badgeSize.width,
      heightPx: badgeSize.height,
      gapPx: badgeGap,
      colorRgb: overlayColor,
      bgColorRgb: INDICATOR_COLORS.badgeBg,
      textColorRgb: INDICATOR_COLORS.badgeText,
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
 * - 默认直径 36px（半径 18px），位于光标右方：圆环中心 X = cursorX + radius + offsetGap（默认半径 + 14px），与光标不重叠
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
 * 纯函数：计算控制者名牌 pill 标签位置（紧贴圆环右侧，左翻时贴左侧；水平空间不足时落圆环下方/上方，绝不遮挡光标与圆环）。
 */
export function computeControllerBadgeRect(
  ringRect,
  badgeSize,
  { gap = DEFAULT_BADGE_GAP_PX, screenRect = null } = {}
) {
  const rx = Math.floor(ringRect?.x ?? 0);
  const ry = Math.floor(ringRect?.y ?? 0);
  const rw = Math.max(0, Math.floor(ringRect?.width ?? 0));
  const rh = Math.max(0, Math.floor(ringRect?.height ?? 0));
  const bw = Math.max(0, Math.floor(badgeSize?.width ?? 0));
  const bh = Math.max(0, Math.floor(badgeSize?.height ?? 0));
  const g = Math.max(0, Math.floor(Number.isFinite(gap) ? gap : DEFAULT_BADGE_GAP_PX));

  const hasScreenBounds =
    Boolean(screenRect) &&
    Number.isFinite(screenRect.width) &&
    screenRect.width > 0 &&
    Number.isFinite(screenRect.height) &&
    screenRect.height > 0;

  const screenLeft = hasScreenBounds ? Math.floor(Number.isFinite(screenRect.x) ? screenRect.x : 0) : -Infinity;
  const screenTop = hasScreenBounds ? Math.floor(Number.isFinite(screenRect.y) ? screenRect.y : 0) : -Infinity;
  const screenRight = hasScreenBounds ? screenLeft + Math.floor(screenRect.width) : Infinity;
  const screenBottom = hasScreenBounds ? screenTop + Math.floor(screenRect.height) : Infinity;

  const preferLeft = ringRect?.side === 'left';
  let placement = preferLeft ? 'left' : 'right';
  let x = preferLeft ? rx - g - bw : rx + rw + g;
  let y = ry + Math.round((rh - bh) / 2);

  if (hasScreenBounds) {
    const horizontalOverflow = preferLeft ? x < screenLeft : x + bw > screenRight;
    if (horizontalOverflow) {
      placement = 'bottom';
      x = rx + Math.round((rw - bw) / 2);
      y = ry + rh + g;
      if (y + bh > screenBottom) {
        placement = 'top';
        y = ry - g - bh;
      }
    }

    const maxX = Math.max(screenLeft, screenRight - bw);
    const maxY = Math.max(screenTop, screenBottom - bh);
    x = Math.max(screenLeft, Math.min(x, maxX));
    y = Math.max(screenTop, Math.min(y, maxY));
  }

  return {
    x,
    y,
    width: bw,
    height: bh,
    placement,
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
 * 纯函数：计算右下角高风险可点击审批卡片布局（位于 workArea 内，不抢焦点）。
 */
export function computeApprovalCardLayout(
  workArea,
  goal = '',
  {
    width = APPROVAL_CARD_WIDTH,
    height = APPROVAL_CARD_HEIGHT,
    margin = 16,
    maxGoalLength = DEFAULT_MAX_GOAL_LENGTH,
  } = {}
) {
  const pos = computeBannerPosition(workArea, width, height, margin);
  const padX = 14;
  const gap = 10;
  const btnHeight = 30;
  const btnY = height - btnHeight - 12;
  const innerW = Math.max(80, width - padX * 2 - gap);
  const approveW = Math.floor(innerW * 0.52);
  const rejectW = innerW - approveW;
  const shortGoal = truncateGoal(goal, maxGoalLength);
  const title = shortGoal ? `待审批: ${shortGoal}` : 'Flick 高风险操作待审批';

  return {
    x: pos.x,
    y: pos.y,
    width,
    height,
    title,
    exStyle: INTERACTIVE_OVERLAY_EX_STYLE,
    buttons: [
      {
        ...APPROVAL_CARD_ACTIONS[0],
        x: padX,
        y: btnY,
        width: approveW,
        height: btnHeight,
      },
      {
        ...APPROVAL_CARD_ACTIONS[1],
        x: padX + approveW + gap,
        y: btnY,
        width: rejectW,
        height: btnHeight,
      },
    ],
  };
}

/**
 * 纯函数：根据卡片内局部坐标命中测试高风险审批按钮。
 */
export function hitTestApprovalCard(layout, localX, localY) {
  if (!layout || !Array.isArray(layout.buttons)) return null;
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) return null;
  for (const btn of layout.buttons) {
    if (
      localX >= btn.x &&
      localX < btn.x + btn.width &&
      localY >= btn.y &&
      localY < btn.y + btn.height
    ) {
      return btn.id;
    }
  }
  return null;
}

/**
 * 创建被控提示器实例。
 * - 启动即尝试注册托盘图标（空闲状态）
 * - setState(state, goal, opts) 驱动状态机并同步托盘、四周边框、光标小圆环、控制者名牌 pill 与审批浮窗
 *   - acting -> idle 自动转入 idle-keep（边框/圆环/名牌保持浅蓝），超时 indicatorIdleTimeoutMs 后回 idle 全隐
 *   - idle-keep 期间新动作重置计时
 *   - 退让恢复原状：在 acting / idle-keep 期间按 userInputPollIntervalMs（默认 80ms < 300ms）轮询用户输入；
 *     检测到非合成用户输入立即切 yielding、隐藏全部 overlay（无灰色残影）、托盘切空闲绿，且用户停手后不自动重现，
 *     直至下一次 agent 动作（act / observe）才重新显示
 *   - approval 保持橙框 + 橙环 + 名牌 + 审批浮窗直至审批结束
 *   - stopped（禁用/急停）隐藏全部屏幕提示（边框/圆环/名牌/浮窗全隐），仅留托盘红点直至启用/resume
 *   - 托盘支持右键菜单（查看状态 + 一键禁用/启用）与左键双击切换禁用/启用
 * - dispose() 清理托盘图标、overlay 窗口与所有定时器（幂等）
 * - 所有 Win32 失败只记录日志，绝不向调用方抛错
 */
export function createIndicator({
  native = null,
  safety = null,
  isUserBusy = null,
  onTrayAction = null,
  getStopReason = null,
  logger = console,
  maxGoalLength = DEFAULT_MAX_GOAL_LENGTH,
  borderThickness = DEFAULT_BORDER_THICKNESS_PX,
  ringRadius = DEFAULT_RING_RADIUS_PX,
  ringThickness = DEFAULT_RING_THICKNESS_PX,
  ringOffsetGap = DEFAULT_RING_OFFSET_GAP_PX,
  ringIcon = DEFAULT_RING_ICON,
  badgeHeight = DEFAULT_BADGE_HEIGHT_PX,
  badgeGap = DEFAULT_BADGE_GAP_PX,
  indicatorIdleTimeoutMs = DEFAULT_INDICATOR_IDLE_TIMEOUT_MS,
  cursorPollIntervalMs = DEFAULT_CURSOR_POLL_INTERVAL_MS,
  userInputPollIntervalMs = DEFAULT_USER_INPUT_POLL_INTERVAL_MS,
  pumpIntervalMs = 200,
  trayId = 1,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const idleTimeoutMs =
    Number.isFinite(indicatorIdleTimeoutMs) && indicatorIdleTimeoutMs >= 0
      ? Math.floor(indicatorIdleTimeoutMs)
      : DEFAULT_INDICATOR_IDLE_TIMEOUT_MS;

  const baseViewOpts = {
    maxGoalLength,
    borderThickness,
    ringRadius,
    ringThickness,
    ringOffsetGap,
    ringIcon,
    badgeHeight,
    badgeGap,
  };

  let currentState = 'idle';
  let currentGoal = '';
  let currentController = '';
  let currentView = computeIndicatorView('idle', '', { ...baseViewOpts, controller: '' });
  let disposed = false;

  let userBusyChecker =
    typeof isUserBusy === 'function'
      ? isUserBusy
      : safety && typeof safety.isUserBusy === 'function'
        ? () => safety.isUserBusy()
        : null;
  let trayOpsActionHandler = null;
  let trayActionHandler =
    typeof onTrayAction === 'function'
      ? onTrayAction
      : safety && typeof safety.stop === 'function' && typeof safety.resume === 'function'
        ? (action) => {
            if (action === 'disable') return safety.stop({ clear: true, reason: 'tray_disable' });
            if (action === 'enable') return safety.resume({ reason: 'tray_enable' });
            return null;
          }
        : null;
  let stopReasonGetter =
    typeof getStopReason === 'function'
      ? getStopReason
      : safety && typeof safety.getStopReason === 'function'
        ? () => safety.getStopReason()
        : null;
  let externalOverlayChecker = null;
  let trayMenuOpen = false;
  const stateListeners = new Set();

  let trayHandle = null;
  let borderHwnds = null; // 4 个边窗句柄 [top, bottom, left, right]
  let ringHwnd = 0; // 光标圆环分层窗句柄
  let badgeHwnd = 0; // 控制者名牌 pill 分层窗句柄（按需创建）
  let bannerHwnd = 0; // 审批浮窗句柄（仅 approval 按需创建）
  let bannerInteractive = false;
  let approvalCardLayout = null;
  let approvalActionHandler = null;
  let pumpTimer = null;
  let cursorTimer = null;
  let userInputTimer = null;
  let idleTimer = null;

  let lastRingStyleKey = null;
  let lastRingPos = null;
  let lastRingRect = null;
  let lastRingBounds = null;
  let lastBadgeStyleKey = null;
  let lastBadgePos = null;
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

  function readStopReason() {
    if (typeof stopReasonGetter !== 'function') return null;
    const reason = safeCall('getStopReason', () => stopReasonGetter(), { silent: true });
    return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
  }

  function buildView(state, goal) {
    return computeIndicatorView(state, goal, {
      ...baseViewOpts,
      controller: currentController,
      stopReason: state === 'stopped' ? readStopReason() : null,
    });
  }

  function dispatchTrayMenuCommand(commandId) {
    if (disposed) return { action: null, handled: false };
    const action = mapTrayMenuCommand(commandId);
    if (!action || action === 'status') {
      return { action, handled: false };
    }
    if (action === 'open_saves' || action === 'open_logs' || action === 'quit') {
      if (typeof trayOpsActionHandler === 'function') {
        safeCall(`onTrayOpsAction(${action})`, () => trayOpsActionHandler(action));
        return { action, handled: true };
      }
      return { action, handled: false };
    }
    if (typeof trayActionHandler === 'function') {
      safeCall(`onTrayAction(${action})`, () => trayActionHandler(action));
    } else if (action === 'disable') {
      clearIdleTimer();
      applyState('stopped', '');
    } else if (action === 'enable') {
      clearIdleTimer();
      applyState('idle', '');
    }
    return { action, handled: true };
  }

  function dispatchTrayEvent(mouseMsg) {
    if (disposed) return { intent: null, action: null, handled: false };
    const intent = mapTrayIconEvent(mouseMsg, { isStopped: currentState === 'stopped' });
    if (!intent) return { intent: null, action: null, handled: false };

    if (intent === 'open_menu') {
      if (trayMenuOpen) {
        return { intent, items: [], commandId: 0, action: null, handled: false };
      }
      const items = buildTrayMenuItems(currentState, {
        goal: currentGoal,
        stopReason: currentState === 'stopped' ? readStopReason() : null,
        includeOps: typeof trayOpsActionHandler === 'function',
      });
      if (!trayHandle || !native || typeof native.showTrayMenu !== 'function') {
        return { intent, items, commandId: 0, action: null, handled: false };
      }
      trayMenuOpen = true;
      let cmdId = 0;
      try {
        const res = safeCall('showTrayMenu', () => native.showTrayMenu(trayHandle, items));
        cmdId = typeof res === 'number' && Number.isFinite(res) ? res : 0;
      } finally {
        trayMenuOpen = false;
      }
      if (cmdId > 0) {
        const out = dispatchTrayMenuCommand(cmdId);
        return { intent, items, commandId: cmdId, ...out };
      }
      return { intent, items, commandId: 0, action: null, handled: false };
    }

    const cmdId = intent === 'disable' ? TRAY_MENU_CMD.DISABLE : TRAY_MENU_CMD.ENABLE;
    const out = dispatchTrayMenuCommand(cmdId);
    return { intent, commandId: cmdId, ...out };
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

  function stopUserInputPolling() {
    if (userInputTimer) {
      clearInterval(userInputTimer);
      userInputTimer = null;
    }
  }

  function isYieldableState(state) {
    return state === 'acting' || state === 'idle-keep';
  }

  function hasExternalOverlay() {
    if (typeof externalOverlayChecker !== 'function') return false;
    return Boolean(safeCall('externalOverlayChecker', () => externalOverlayChecker(), { silent: true }));
  }

  function shouldPollUserInput() {
    return isYieldableState(currentState) || (currentState === 'idle' && hasExternalOverlay());
  }

  function checkAndYieldIfUserBusy() {
    if (disposed || !userBusyChecker || !shouldPollUserInput()) return false;
    const res = safeCall('isUserBusy', () => userBusyChecker(), { silent: true });
    const busy = typeof res === 'boolean' ? res : Boolean(res?.busy);
    if (!busy) return false;
    clearIdleTimer();
    applyState('yielding', '');
    return true;
  }

  function startUserInputPollingIfNeeded() {
    if (userInputTimer || disposed) return;
    if (!userBusyChecker) return;
    if (!shouldPollUserInput()) return;
    if (!(userInputPollIntervalMs > 0)) return;
    userInputTimer = setInterval(() => {
      checkAndYieldIfUserBusy();
    }, userInputPollIntervalMs);
    if (typeof userInputTimer.unref === 'function') {
      userInputTimer.unref();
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
            onEvent: (ev) => {
              const mouseMsg = ev && typeof ev === 'object' ? ev.mouseMsg : ev;
              dispatchTrayEvent(mouseMsg);
            },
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

  function ensureBadgeWindow() {
    if (!native || typeof native.createOverlayWindow !== 'function') return;
    if (!badgeHwnd) {
      const hwnd = safeCall('createOverlayWindow(controllerBadge)', () =>
        native.createOverlayWindow({ exStyle: OVERLAY_EX_STYLE })
      );
      if (hwnd) {
        badgeHwnd = hwnd;
        startPumpIfNeeded();
      }
    }
  }

  function hideBadgeWindow() {
    lastBadgeStyleKey = null;
    lastBadgePos = null;
    if (badgeHwnd && native && typeof native.hideOverlayWindow === 'function') {
      safeCall('hideOverlayWindow(controllerBadge)', () => native.hideOverlayWindow(badgeHwnd));
    }
  }

  function ensureBannerWindow() {
    if (!native || typeof native.createOverlayWindow !== 'function') return;
    if (!bannerHwnd) {
      const canClick = typeof native.renderPersistPromptOverlay === 'function';
      const hwnd = safeCall('createOverlayWindow(banner)', () =>
        native.createOverlayWindow(
          canClick
            ? { exStyle: INTERACTIVE_OVERLAY_EX_STYLE, clickable: true }
            : { exStyle: OVERLAY_EX_STYLE }
        )
      );
      if (hwnd) {
        bannerHwnd = hwnd;
        bannerInteractive = canClick;
        startPumpIfNeeded();
      }
    }
  }

  function hideBannerWindow() {
    approvalCardLayout = null;
    if (bannerHwnd && native && typeof native.hideOverlayWindow === 'function') {
      safeCall('hideOverlayWindow(banner)', () => native.hideOverlayWindow(bannerHwnd));
    }
  }

  function handleApprovalCardClickInternal(localX, localY) {
    if (disposed || currentState !== 'approval' || !approvalCardLayout) return null;
    const action = hitTestApprovalCard(approvalCardLayout, localX, localY);
    if (!action) return null;
    if (typeof approvalActionHandler === 'function') {
      safeCall('onApprovalAction', () => approvalActionHandler(action));
    }
    return action;
  }

  function hideOverlays() {
    stopCursorPolling();
    stopUserInputPolling();
    lastRingStyleKey = null;
    lastRingPos = null;
    lastRingRect = null;
    lastBadgeStyleKey = null;
    lastBadgePos = null;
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
    if (badgeHwnd) {
      safeCall('hideOverlayWindow(controllerBadge)', () => native.hideOverlayWindow(badgeHwnd));
    }
    hideBannerWindow();
  }

  function syncControllerBadge(view, ringRect, { forceRedraw = false, fromPoll = false } = {}) {
    if (disposed || !native) return;
    if (!view.controllerBadge.visible || !ringRect) {
      hideBadgeWindow();
      return;
    }

    ensureBadgeWindow();
    if (!badgeHwnd) return;

    const badgeRect = computeControllerBadgeRect(
      ringRect,
      {
        width: view.controllerBadge.widthPx,
        height: view.controllerBadge.heightPx,
      },
      {
        gap: view.controllerBadge.gapPx,
        screenRect: lastRingBounds,
      }
    );

    const styleKey = `${view.state}:${view.controllerBadge.text}:${view.controllerBadge.colorRgb.join(',')}:${view.controllerBadge.alpha}:${badgeRect.width}x${badgeRect.height}`;

    if (
      !forceRedraw &&
      lastBadgeStyleKey === styleKey &&
      lastBadgePos &&
      lastBadgePos.x === badgeRect.x &&
      lastBadgePos.y === badgeRect.y
    ) {
      return;
    }

    const silent = fromPoll && cursorPollErrLogged;
    const needsRedraw =
      forceRedraw ||
      lastBadgeStyleKey !== styleKey ||
      typeof native.moveOverlayWindow !== 'function';

    if (needsRedraw) {
      if (typeof native.renderBadgeOverlay !== 'function') return;
      const ok = safeCall(
        'renderBadgeOverlay',
        () =>
          native.renderBadgeOverlay(badgeHwnd, {
            x: badgeRect.x,
            y: badgeRect.y,
            width: badgeRect.width,
            height: badgeRect.height,
            text: view.controllerBadge.text,
            colorRgb: view.controllerBadge.colorRgb,
            bgColorRgb: view.controllerBadge.bgColorRgb,
            textColorRgb: view.controllerBadge.textColorRgb,
            alpha: view.controllerBadge.alpha,
          }),
        { silent }
      );
      if (ok !== null && ok !== false) {
        lastBadgeStyleKey = styleKey;
        lastBadgePos = { x: badgeRect.x, y: badgeRect.y };
      }
      return;
    }

    const ok = safeCall(
      'moveOverlayWindow(controllerBadge)',
      () => native.moveOverlayWindow(badgeHwnd, { x: badgeRect.x, y: badgeRect.y }),
      { silent }
    );
    if (ok !== null && ok !== false) {
      lastBadgePos = { x: badgeRect.x, y: badgeRect.y };
    }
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
    lastRingRect = rect;
    const styleKey = `${view.state}:${view.cursorRing.colorRgb.join(',')}:${view.cursorRing.alpha}:${view.cursorRing.radiusPx}:${view.cursorRing.thicknessPx}:${view.cursorRing.icon}:${rect.width}`;

    const ringUnchanged =
      !forceRedraw &&
      lastRingStyleKey === styleKey &&
      lastRingPos &&
      lastRingPos.x === rect.x &&
      lastRingPos.y === rect.y;

    if (!ringUnchanged) {
      const needsRedraw =
        forceRedraw ||
        lastRingStyleKey !== styleKey ||
        typeof native.moveOverlayWindow !== 'function';

      if (needsRedraw) {
        if (typeof native.renderRingOverlay === 'function') {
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
                icon: view.cursorRing.icon,
                iconColorRgb: view.cursorRing.iconColorRgb,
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
        }
      } else {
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
    } else {
      cursorPollErrLogged = false;
    }

    syncControllerBadge(view, rect, { forceRedraw, fromPoll });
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

    // 光标圆环与名牌独立于 screenInfo，避免单点失败连带影响圆环
    cursorPollErrLogged = false;
    syncCursorRing(view, { forceRedraw: true, fromPoll: false });
    startCursorPollingIfNeeded();

    if (view.banner.visible) {
      ensureBannerWindow();
      const workArea =
        screenInfo && screenInfo.width > 0 && screenInfo.height > 0
          ? (screenInfo.workArea ?? {
              x: screenInfo.x ?? 0,
              y: screenInfo.y ?? 0,
              width: screenInfo.width,
              height: screenInfo.height,
            })
          : null;
      if (
        bannerHwnd &&
        workArea &&
        bannerInteractive &&
        typeof native.renderPersistPromptOverlay === 'function'
      ) {
        const layout = computeApprovalCardLayout(workArea, view.goal, {
          maxGoalLength,
        });
        approvalCardLayout = layout;
        safeCall('renderPersistPromptOverlay(approval)', () =>
          native.renderPersistPromptOverlay(bannerHwnd, {
            x: layout.x,
            y: layout.y,
            width: layout.width,
            height: layout.height,
            title: layout.title,
            buttons: layout.buttons,
            onClick: ({ x, y }) => {
              handleApprovalCardClickInternal(x, y);
            },
          })
        );
      } else if (
        bannerHwnd &&
        workArea &&
        typeof native.renderBannerOverlay === 'function'
      ) {
        approvalCardLayout = null;
        safeCall('renderBannerOverlay', () =>
          native.renderBannerOverlay(bannerHwnd, {
            text: view.banner.text,
            workArea,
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
    const prevState = currentState;
    currentState = nextState;
    currentGoal = typeof goal === 'string' ? goal : '';
    currentView = buildView(currentState, currentGoal);

    syncTray(currentView);
    syncOverlays(currentView);

    if (shouldPollUserInput()) {
      startUserInputPollingIfNeeded();
    } else {
      stopUserInputPolling();
    }

    for (const listener of stateListeners) {
      safeCall('onStateChange', () => listener(currentState, prevState));
    }

    pumpOnce();

    return currentView;
  }

  // 启动即注册托盘图标（空闲状态）
  syncTray(currentView);
  pumpOnce();

  return {
    setController(rawController) {
      if (disposed) return currentController;
      const next = normalizeControllerName(rawController);
      const changed = next !== currentController;
      currentController = next;
      currentView = buildView(currentState, currentGoal);
      if (changed && currentView.cursorRing.visible) {
        if (lastRingRect) {
          syncControllerBadge(currentView, lastRingRect, { forceRedraw: true, fromPoll: false });
        } else {
          syncCursorRing(currentView, { forceRedraw: false, fromPoll: false });
        }
        pumpOnce();
      }
      return currentController;
    },

    setUserBusyChecker(fn) {
      userBusyChecker = typeof fn === 'function' ? fn : null;
      if (userBusyChecker && shouldPollUserInput()) {
        startUserInputPollingIfNeeded();
      } else if (!userBusyChecker) {
        stopUserInputPolling();
      }
    },

    setTrayActionHandler(fn) {
      trayActionHandler = typeof fn === 'function' ? fn : null;
    },

    setTrayOpsActionHandler(fn) {
      trayOpsActionHandler = typeof fn === 'function' ? fn : null;
    },

    setApprovalActionHandler(fn) {
      approvalActionHandler = typeof fn === 'function' ? fn : null;
    },

    handleApprovalCardClick(localX, localY) {
      return handleApprovalCardClickInternal(localX, localY);
    },

    getApprovalCardLayout() {
      return approvalCardLayout;
    },

    setStopReasonGetter(fn) {
      stopReasonGetter = typeof fn === 'function' ? fn : null;
    },

    getTrayMenuItems() {
      return buildTrayMenuItems(currentState, {
        goal: currentGoal,
        stopReason: currentState === 'stopped' ? readStopReason() : null,
        includeOps: typeof trayOpsActionHandler === 'function',
      });
    },

    handleTrayMenuCommand(commandId) {
      return dispatchTrayMenuCommand(commandId);
    },

    handleTrayEvent(mouseMsg) {
      return dispatchTrayEvent(mouseMsg);
    },

    setExternalOverlayChecker(fn) {
      externalOverlayChecker = typeof fn === 'function' ? fn : null;
      if (shouldPollUserInput()) {
        startUserInputPollingIfNeeded();
      } else {
        stopUserInputPolling();
      }
    },

    onStateChange(fn) {
      if (typeof fn !== 'function') return () => {};
      stateListeners.add(fn);
      return () => {
        stateListeners.delete(fn);
      };
    },

    setState(nextState, goal = '', { immediate = false, controller } = {}) {
      if (disposed) return currentView;
      if (!INDICATOR_STATE_SET.has(nextState)) {
        logWarn(`忽略非法状态: "${String(nextState)}"`);
        return currentView;
      }

      if (controller !== undefined) {
        currentController = normalizeControllerName(controller);
      }

      // acting 完成后转入 idle-keep，保持边框/圆环/名牌直至空闲超时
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

      // 新动作 / 审批挂起 / 急停 / 退让 / 显式空闲均清除空闲保持计时器
      clearIdleTimer();
      return applyState(nextState, goal);
    },

    /**
     * 响应一次外部 observe 动作：更新控制者名牌；若当前为 idle/idle-keep/yielding 且启用空闲保持，则显示/刷新提示。
     */
    notifyObserve({ controller } = {}) {
      if (disposed) return currentView;
      if (controller !== undefined) {
        currentController = normalizeControllerName(controller);
      }
      if (currentState === 'idle' || currentState === 'idle-keep' || currentState === 'yielding') {
        if (idleTimeoutMs > 0) {
          const view = applyState('idle-keep', '');
          armIdleTimer();
          return view;
        }
        currentView = buildView(currentState, currentGoal);
        return currentView;
      }
      // 处于 acting / approval / stopped 时不覆盖主状态，仅同步名牌变更
      currentView = buildView(currentState, currentGoal);
      if (currentView.cursorRing.visible) {
        if (lastRingRect) {
          syncControllerBadge(currentView, lastRingRect, { forceRedraw: true, fromPoll: false });
        } else {
          syncCursorRing(currentView, { forceRedraw: false, fromPoll: false });
        }
        pumpOnce();
      }
      return currentView;
    },

    /**
     * 响应一次屏幕标注绘制：同步控制者名牌，并确保用户输入退让检测处于激活状态。
     */
    notifyDraw({ controller } = {}) {
      if (disposed) return currentView;
      if (controller !== undefined) {
        currentController = normalizeControllerName(controller);
      }
      if (currentState === 'idle' || currentState === 'idle-keep' || currentState === 'yielding') {
        if (idleTimeoutMs > 0) {
          const view = applyState('idle-keep', '');
          armIdleTimer();
          return view;
        }
        if (currentState === 'yielding') {
          const view = applyState('idle', '');
          return view;
        }
        currentView = buildView(currentState, currentGoal);
        if (shouldPollUserInput()) {
          startUserInputPollingIfNeeded();
        }
        return currentView;
      }
      currentView = buildView(currentState, currentGoal);
      if (currentView.cursorRing.visible) {
        if (lastRingRect) {
          syncControllerBadge(currentView, lastRingRect, { forceRedraw: true, fromPoll: false });
        } else {
          syncCursorRing(currentView, { forceRedraw: false, fromPoll: false });
        }
        pumpOnce();
      }
      return currentView;
    },

    /**
     * 主动触发一次光标位置同步（供测试或外部手动刷新使用）。
     */
    pollCursorNow() {
      if (disposed) return;
      syncCursorRing(currentView, { forceRedraw: false, fromPoll: false });
    },

    /**
     * 主动触发一次用户输入退让检测（供测试或外部手动刷新使用）。
     */
    pollUserInputNow() {
      return checkAndYieldIfUserBusy();
    },

    getState() {
      return {
        state: currentState,
        goal: currentGoal,
        controller: currentController,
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
      stopUserInputPolling();
      stopPump();
      stateListeners.clear();
      externalOverlayChecker = null;
      lastRingStyleKey = null;
      lastRingPos = null;
      lastRingRect = null;
      lastRingBounds = null;
      lastBadgeStyleKey = null;
      lastBadgePos = null;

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
        if (badgeHwnd) {
          safeCall('destroyOverlayWindow(controllerBadge)', () =>
            native.destroyOverlayWindow(badgeHwnd)
          );
        }
        if (bannerHwnd) {
          safeCall('destroyOverlayWindow(banner)', () => native.destroyOverlayWindow(bannerHwnd));
        }
      }
      borderHwnds = null;
      ringHwnd = 0;
      badgeHwnd = 0;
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
