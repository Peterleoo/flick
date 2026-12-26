import crypto from 'node:crypto';
import { sanitizeControl } from './safety.mjs';

export const DEFAULT_MAX_NODES = 120;
export const MAX_NODES_LIMIT = 400;
export const DEFAULT_TIME_BUDGET_MS = 150;

export class ObserveError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ObserveError';
    this.statusCode = statusCode;
  }
}

/**
 * 解析窗口目标字符串："foreground" 或 "hwnd:pid"。
 */
export function parseWindowTarget(target = 'foreground') {
  if (target === undefined || target === null || target === 'foreground') {
    return { mode: 'foreground' };
  }
  if (typeof target !== 'string') {
    throw new ObserveError('window 参数必须为 "foreground" 或 "hwnd:pid"', 400);
  }
  const m = /^(\d+):(\d+)$/.exec(target.trim());
  if (!m) {
    throw new ObserveError(`非法的 window 参数: "${target}"，应为 "foreground" 或 "hwnd:pid"`, 400);
  }
  const hwnd = Number(m[1]);
  const pid = Number(m[2]);
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || !Number.isSafeInteger(pid) || pid <= 0) {
    throw new ObserveError(`非法的窗口句柄或 PID: "${target}"`, 400);
  }
  return { mode: 'handle', hwnd, pid };
}

/**
 * 对控件列表执行密码脱敏、稳定排序，并分配本次观察内唯一编号（c1..cN）。
 */
export function sortAndAssignIds(rawControls) {
  const sanitized = (Array.isArray(rawControls) ? rawControls : []).map((ctrl, originalIndex) => ({
    ctrl: sanitizeControl(ctrl),
    originalIndex,
  }));

  sanitized.sort((a, b) => {
    const ra = a.ctrl.rect;
    const rb = b.ctrl.rect;
    if (ra.y !== rb.y) return ra.y - rb.y;
    if (ra.x !== rb.x) return ra.x - rb.x;
    if (ra.height !== rb.height) return ra.height - rb.height;
    if (ra.width !== rb.width) return ra.width - rb.width;
    if (a.ctrl.role !== b.ctrl.role) return a.ctrl.role.localeCompare(b.ctrl.role);
    if (a.ctrl.name !== b.ctrl.name) return a.ctrl.name.localeCompare(b.ctrl.name);
    return a.originalIndex - b.originalIndex;
  });

  return sanitized.map((item, idx) => ({
    ...item.ctrl,
    id: `c${idx + 1}`,
  }));
}

/**
 * 比较两个脱敏控件的关键属性是否完全相同。
 */
function isControlEqual(a, b) {
  if (!a || !b) return false;
  if (
    a.role !== b.role ||
    a.name !== b.name ||
    a.enabled !== b.enabled ||
    a.focused !== b.focused ||
    a.selected !== b.selected ||
    a.checked !== b.checked ||
    a.expanded !== b.expanded ||
    a.sensitive !== b.sensitive
  ) {
    return false;
  }
  const ra = a.rect;
  const rb = b.rect;
  return (
    ra.x === rb.x &&
    ra.y === rb.y &&
    ra.width === rb.width &&
    ra.height === rb.height
  );
}

/**
 * 计算两次观察控件树的 diff 摘要：{ changed: [...], removed: [ids] }。
 */
export function computeControlDiff(prevControls = [], nextControls = []) {
  const prevMap = new Map();
  for (const ctrl of prevControls) {
    prevMap.set(ctrl.id, ctrl);
  }
  const nextMap = new Map();
  const changed = [];

  for (const ctrl of nextControls) {
    nextMap.set(ctrl.id, ctrl);
    const old = prevMap.get(ctrl.id);
    if (!old || !isControlEqual(old, ctrl)) {
      changed.push(ctrl);
    }
  }

  const removed = [];
  for (const ctrl of prevControls) {
    if (!nextMap.has(ctrl.id)) {
      removed.push(ctrl.id);
    }
  }

  return { changed, removed };
}

/**
 * 创建观察器（纯逻辑，依赖全部通过参数注入）。
 */
export function createObserver({ native, uia, capture, safety } = {}) {
  let obsCounter = 0;
  let lastObservation = null;

  function resolveWindow(targetSpec) {
    const parsed = parseWindowTarget(targetSpec);
    if (parsed.mode === 'foreground') {
      const win = native.getForegroundWindow();
      if (!win) {
        throw new ObserveError('当前无可用前台窗口', 404);
      }
      return {
        hwnd: win.hwnd,
        pid: win.pid,
        title: String(win.title ?? ''),
        process: String(win.process ?? ''),
        rect: win.rect,
      };
    }
    const win = native.getWindowInfo(parsed.hwnd);
    if (!win || win.pid !== parsed.pid) {
      throw new ObserveError(`未找到目标窗口 ${targetSpec}`, 404);
    }
    return {
      hwnd: win.hwnd,
      pid: win.pid,
      title: String(win.title ?? ''),
      process: String(win.process ?? ''),
      rect: win.rect,
    };
  }

  const observer = {
    observe(params = {}) {
      if (params !== null && typeof params !== 'object') {
        throw new ObserveError('observe 请求体必须为 JSON 对象', 400);
      }

      const rawMaxNodes = params.maxNodes ?? DEFAULT_MAX_NODES;
      if (typeof rawMaxNodes !== 'number' || !Number.isFinite(rawMaxNodes) || rawMaxNodes < 1) {
        throw new ObserveError('maxNodes 必须为正整数', 400);
      }
      const maxNodes = Math.min(MAX_NODES_LIMIT, Math.floor(rawMaxNodes));

      const rawBudget = params.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
      const timeBudgetMs =
        typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget > 0
          ? rawBudget
          : DEFAULT_TIME_BUDGET_MS;

      const wantScreenshot = Boolean(params.screenshot);
      const win = resolveWindow(params.window);

      const snapshot = uia.snapshot(win.hwnd, { maxNodes, timeBudgetMs });
      const rawList = Array.isArray(snapshot?.controls) ? snapshot.controls : [];
      let truncated = Boolean(snapshot?.truncated);
      let sliced = rawList;
      if (rawList.length > maxNodes) {
        sliced = rawList.slice(0, maxNodes);
        truncated = true;
      }

      const controls = sortAndAssignIds(sliced);
      obsCounter += 1;
      const observationId = `obs_${obsCounter}_${crypto.randomBytes(4).toString('hex')}`;

      const result = {
        ok: true,
        observationId,
        window: win,
        controls,
        truncated,
      };

      if (wantScreenshot) {
        const region = params.region ?? win.rect;
        if (!capture || typeof capture.captureRegion !== 'function') {
          throw new ObserveError('截图服务不可用', 500);
        }
        result.screenshot = capture.captureRegion(region);
      }

      if (params.recordLast !== false) {
        lastObservation = result;
      }
      if (params.log !== false) {
        safety?.logAction({
          tool: 'observe',
          risk: 'low',
          target: `${win.hwnd}:${win.pid}`,
          controlCount: controls.length,
          truncated,
          screenshot: wantScreenshot,
          result: 'ok',
        });
      }

      return result;
    },

    getLastObservation() {
      return lastObservation;
    },

    findSavedControl(controlId) {
      if (!lastObservation || !Array.isArray(lastObservation.controls)) return null;
      return lastObservation.controls.find((c) => c.id === controlId) ?? null;
    },
  };

  safety?.setObserver?.(observer);
  return observer;
}
