import { spawn } from 'node:child_process';
import { isProcessAllowed } from './config.mjs';
import { classifyActionRisk, summarizeAction } from './safety.mjs';

export class WindowError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'WindowError';
    this.statusCode = statusCode;
  }
}

/**
 * 解析 "hwnd:pid" 窗口目标。
 */
export function parseWindowHandle(target) {
  if (typeof target !== 'string') {
    throw new WindowError('target 必须为 "hwnd:pid" 字符串', 400);
  }
  const m = /^(\d+):(\d+)$/.exec(target.trim());
  if (!m) {
    throw new WindowError(`非法窗口目标 "${target}"，格式应为 "hwnd:pid"`, 400);
  }
  const hwnd = Number(m[1]);
  const pid = Number(m[2]);
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || !Number.isSafeInteger(pid) || pid <= 0) {
    throw new WindowError(`非法窗口句柄或 PID: "${target}"`, 400);
  }
  return { hwnd, pid };
}

function defaultSpawnProcess(execPath, args) {
  const child = spawn(execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { pid: child.pid ?? null };
}

/**
 * 创建窗口管理器（list / focus / launch / close）。
 * close 属高风险，必须走挂起审批（202）。
 */
export function createWindowManager({
  native,
  safety,
  observer = null,
  appAllowlist = [],
  spawnProcess = defaultSpawnProcess,
} = {}) {
  const allowlist = Array.isArray(appAllowlist) ? [...appAllowlist] : [];
  return {
    async handle(body, { approved = false } = {}) {
      if (!body || typeof body !== 'object') {
        throw new WindowError('请求体必须为 JSON 对象', 400);
      }
      const { op, target, path: execPath, args = [], goal = '' } = body;

      if (op === 'list') {
        const windows = native.listWindows();
        safety?.logAction({
          tool: 'window:list',
          risk: 'low',
          count: windows.length,
          result: 'ok',
        });
        return {
          statusCode: 200,
          body: { ok: true, windows },
        };
      }

      if (op === 'focus') {
        const { hwnd, pid } = parseWindowHandle(target);
        const info = native.getWindowInfo(hwnd);
        if (!info || info.pid !== pid) {
          throw new WindowError(`未找到窗口 ${target}`, 404);
        }
        if (allowlist.length > 0 && !isProcessAllowed(info.process, allowlist)) {
          safety?.logAction({
            tool: 'window:focus',
            target,
            process: info.process ?? '',
            result: 'allowlist_denied',
          });
          return {
            statusCode: 403,
            body: { ok: false, error: '目标应用不在 allowlist' },
          };
        }
        const ok = Boolean(native.focusWindow(hwnd));
        safety?.logAction({
          tool: 'window:focus',
          risk: 'low',
          target,
          result: ok ? 'ok' : 'failed',
        });
        return {
          statusCode: 200,
          body: { ok, target, window: info },
        };
      }

      if (op === 'launch') {
        if (safety?.checkEmergencyStop()) {
          return {
            statusCode: 409,
            body: { ok: false, stopped: true, error: 'daemon 处于急停状态' },
          };
        }
        if (typeof execPath !== 'string' || !execPath.trim()) {
          throw new WindowError('launch 需要非空字符串 path', 400);
        }
        if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
          throw new WindowError('launch 的 args 必须为字符串数组', 400);
        }
        const launched = await spawnProcess(execPath, args);
        safety?.logAction({
          tool: 'window:launch',
          goal,
          risk: 'medium',
          path: execPath,
          result: 'ok',
          pid: launched?.pid ?? null,
        });
        return {
          statusCode: 200,
          body: { ok: true, pid: launched?.pid ?? null, path: execPath },
        };
      }

      if (op === 'close') {
        if (safety?.checkEmergencyStop()) {
          return {
            statusCode: 409,
            body: { ok: false, stopped: true, error: 'daemon 处于急停状态' },
          };
        }
        const { hwnd, pid } = parseWindowHandle(target);
        const info = native.getWindowInfo(hwnd);
        if (!info || info.pid !== pid) {
          throw new WindowError(`未找到窗口 ${target}`, 404);
        }
        if (allowlist.length > 0 && !isProcessAllowed(info.process, allowlist)) {
          safety?.logAction({
            tool: 'window:close',
            goal,
            target,
            process: info.process ?? '',
            result: 'allowlist_denied',
          });
          return {
            statusCode: 403,
            body: { ok: false, error: '目标应用不在 allowlist' },
          };
        }

        const actionObj = { type: 'window:close', target, risk: body.risk };
        const { risk } = classifyActionRisk(actionObj, { window: info });
        const summary = summarizeAction(actionObj);

        if (risk === 'high' && !approved) {
          const pendingApproval = safety.createPendingApproval({
            kind: 'window',
            goal: goal || `close window ${target}`,
            payload: body,
            steps: [summary],
            highRiskSteps: [0],
            observer,
          });
          return {
            statusCode: 202,
            body: {
              ok: false,
              pendingApproval,
            },
          };
        }

        const ok = Boolean(native.closeWindow(hwnd));
        safety?.logAction({
          tool: 'window:close',
          goal,
          risk: 'high',
          approved,
          target,
          result: ok ? 'ok' : 'failed',
        });
        return {
          statusCode: 200,
          body: { ok, target, closed: ok },
        };
      }

      throw new WindowError(`未知 window 操作: "${String(op)}"`, 400);
    },
  };
}
