import crypto from 'node:crypto';
import http from 'node:http';
import { getDisplayInfo } from './capture.mjs';
import { BUILD_ID } from './build.mjs';
import { assertAllowedBindAddress, DAEMON_VERSION, rotateToken } from './config.mjs';
import { CONTROLLER_HEADER_NAME, normalizeControllerName } from './indicator.mjs';
import { verifyBearerToken } from './safety.mjs';
import { displayOff } from './display.mjs';

const MAX_BODY_BYTES = 1024 * 1024; // 1MB

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * 读取并解析 JSON 请求体（带大小限制）。
 */
async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, '请求体过大');
    }
    chunks.push(chunk);
  }
  if (total === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, '非法 JSON 请求体');
  }
}

function sendJson(res, statusCode, payload) {
  if (res.destroyed || res.writableEnded) return;
  const data = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

/**
 * 创建 daemon HTTP 服务（纯路由 + Bearer 鉴权，所有执行层通过参数注入）。
 */
export function createDaemonServer({
  token,
  tokenFile = null,
  rotateTokenFn = null,
  elevated = false,
  version = DAEMON_VERSION,
  build = BUILD_ID,
  safety,
  observer,
  actRunner,
  windowManager,
  drawManager = null,
  indicator = safety?.indicator ?? null,
  native = null,
  startTimeMs = Date.now(),
} = {}) {
  if (typeof token !== 'string' || !token) {
    throw new Error('启动 HTTP 服务必须提供有效的 Bearer token');
  }

  let activeToken = token;

  function extractControllerHeader(req) {
    // X-Flick-Controller 仅用于被控提示名牌显示，绝不作鉴权用途
    return normalizeControllerName(req?.headers?.[CONTROLLER_HEADER_NAME]);
  }

  function syncPostResolutionIndicator() {
    if (!indicator) return;
    if (safety?.isStopped?.()) {
      indicator.setState('stopped');
    } else if ((safety?.pendingCount?.() ?? 0) > 0) {
      indicator.setState('approval', safety?.getLatestPendingGoal?.() ?? '');
    } else {
      indicator.setState('idle');
    }
  }

  async function resolvePendingApproval({ batchId, approve, source = 'api' }) {
    const pending = safety.consumePendingApproval(batchId);
    if (!pending) {
      return { statusCode: 404, body: { ok: false, error: 'batch_not_found' } };
    }
    if (!approve) {
      safety.logAction({
        tool: 'approve',
        batchId,
        goal: pending.goal,
        source,
        result: 'rejected',
      });
      syncPostResolutionIndicator();
      return { statusCode: 200, body: { ok: true, batchId, approved: false } };
    }
    if (safety.checkEmergencyStop()) {
      syncPostResolutionIndicator();
      const stopReason = safety.getStopReason?.() ?? null;
      return {
        statusCode: 409,
        body: {
          ok: false,
          stopped: true,
          ...(stopReason ? { stopReason } : {}),
          error: 'daemon 处于急停状态，无法执行已批准批次',
        },
      };
    }
    const validation = safety.validatePendingApproval(pending, { observer });
    if (!validation.valid) {
      safety.logAction({
        tool: 'approve',
        batchId,
        goal: pending.goal,
        kind: pending.kind,
        source,
        result: 'approval_invalid',
        reason: validation.reason,
        error: validation.error,
        binding: pending.binding,
        actual: validation.actual,
      });
      syncPostResolutionIndicator();
      if (safety?.indicator && safety.indicator !== indicator) {
        if (safety.isStopped()) {
          safety.indicator.setState('stopped');
        } else if (safety.pendingCount() > 0) {
          safety.indicator.setState('approval', safety.getLatestPendingGoal?.() ?? '');
        } else {
          safety.indicator.setState('idle');
        }
      }
      return {
        statusCode: 409,
        body: {
          ok: false,
          approvalInvalid: true,
          reason: validation.reason,
          error: validation.error,
        },
      };
    }
    if (pending.kind === 'act') {
      const result = await actRunner.execute(pending.payload, {
        approved: true,
        controller: pending.controller,
      });
      return result;
    }
    if (pending.kind === 'window') {
      indicator?.setState(
        'acting',
        pending.goal ?? '',
        pending.controller !== undefined ? { controller: pending.controller } : undefined
      );
      try {
        const result = await windowManager.handle(pending.payload, { approved: true });
        return result;
      } finally {
        syncPostResolutionIndicator();
      }
    }
    throw new HttpError(500, `未知待审批类型: ${pending.kind}`);
  }

  // 绑定桌面高风险审批卡片的点击回调（无需切回聊天窗，直接原地批准/拒绝）
  const onDesktopApprovalAction = (action) => {
    if (action !== 'approve' && action !== 'reject') return;
    const batchId = safety?.getLatestPendingBatchId?.();
    if (!batchId) return;
    Promise.resolve(
      resolvePendingApproval({
        batchId,
        approve: action === 'approve',
        source: 'desktop_card',
      })
    ).catch(() => {
      // 桌面卡片异步回调异常不抛出未处理拒绝
    });
  };
  indicator?.setApprovalActionHandler?.(onDesktopApprovalAction);
  if (safety?.indicator && safety.indicator !== indicator) {
    safety.indicator.setApprovalActionHandler?.(onDesktopApprovalAction);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      // 全量强制 Bearer 鉴权；无 token 或错 token 一律 401，且绝不记录 token
      if (!verifyBearerToken(req.headers.authorization, activeToken)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }

      if (method === 'GET' && pathname === '/v1/status') {
        const busy = Boolean(safety?.isUserBusy?.().busy);
        const stopped = Boolean(safety?.isStopped?.());
        const stopReason = stopped ? (safety?.getStopReason?.() ?? null) : null;
        const display =
          typeof observer?.getDisplayInfo === 'function'
            ? observer.getDisplayInfo()
            : getDisplayInfo(native ?? safety?.native ?? null);
        sendJson(res, 200, {
          ok: true,
          version,
          build,
          busy,
          stopped,
          stopReason,
          elevated: Boolean(elevated),
          pendingApprovals: safety?.pendingCount?.() ?? 0,
          uptimeSec: Math.max(0, Math.floor((Date.now() - startTimeMs) / 1000)),
          display,
        });
        return;
      }

      if (method === 'GET' && pathname === '/v1/log/verify') {
        if (!safety || typeof safety.verifyLog !== 'function' || !safety.logFile) {
          throw new HttpError(501, '动作日志文件未配置');
        }
        const result = safety.verifyLog();
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/v1/token/rotate') {
        await readJsonBody(req);
        let nextToken;
        if (typeof rotateTokenFn === 'function') {
          const out = await rotateTokenFn();
          nextToken = typeof out === 'string' ? out : out?.token;
        } else if (tokenFile) {
          nextToken = rotateToken(tokenFile).token;
        } else {
          nextToken = crypto.randomBytes(32).toString('hex');
        }
        if (typeof nextToken !== 'string' || nextToken.length < 16) {
          throw new HttpError(500, '生成新 token 失败');
        }
        activeToken = nextToken;
        safety?.logAction({
          tool: 'token:rotate',
          result: 'ok',
        });
        sendJson(res, 200, {
          ok: true,
          token: activeToken,
          rotatedAt: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/observe') {
        const body = await readJsonBody(req);
        const controller = extractControllerHeader(req);
        const obs = observer.observe(body);
        indicator?.setController?.(controller);
        if (
          !safety?.isStopped?.() &&
          (safety?.pendingCount?.() ?? 0) === 0 &&
          !safety?.isUserBusy?.().busy
        ) {
          indicator?.notifyObserve?.({ controller });
        }
        sendJson(res, 200, obs);
        return;
      }

      if (method === 'POST' && pathname === '/v1/act') {
        const body = await readJsonBody(req);
        const controller = extractControllerHeader(req);
        const result = await actRunner.execute(body, { approved: false, controller });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/approve') {
        const body = await readJsonBody(req);
        if (typeof body.batchId !== 'string' || !body.batchId) {
          throw new HttpError(400, '缺少有效 batchId');
        }
        if (typeof body.approve !== 'boolean') {
          throw new HttpError(400, 'approve 必须为布尔值');
        }
        const result = await resolvePendingApproval({
          batchId: body.batchId,
          approve: body.approve,
          source: 'api',
        });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/window') {
        const body = await readJsonBody(req);
        const result = await windowManager.handle(body, { approved: false });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/draw') {
        if (!drawManager) {
          throw new HttpError(501, '标注 overlay 未启用');
        }
        const body = await readJsonBody(req);
        const controller = extractControllerHeader(req);
        const result = await drawManager.draw(body, { controller });
        const responseBody =
          result.body && typeof result.body === 'object' && !Array.isArray(result.body)
            ? { ...result.body, build }
            : result.body;
        sendJson(res, result.statusCode, responseBody);
        return;
      }

      if (method === 'POST' && pathname === '/v1/draw/measure') {
        if (!drawManager) {
          throw new HttpError(501, '标注 overlay 未启用');
        }
        const body = await readJsonBody(req);
        const result = await drawManager.measure(body);
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/draw/clear') {
        if (!drawManager) {
          throw new HttpError(501, '标注 overlay 未启用');
        }
        const body = await readJsonBody(req);
        const result = await drawManager.clear(body, { reason: 'api_clear' });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/draw/save') {
        if (!drawManager) {
          throw new HttpError(501, '标注 overlay 未启用');
        }
        const body = await readJsonBody(req);
        const result = await drawManager.save(body, { source: 'api' });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/v1/display/off') {
        await readJsonBody(req);
        const out = displayOff();
        sendJson(res, out.ok ? 200 : 500, { ...out, locked: false });
        return;
      }

      if (method === 'POST' && pathname === '/v1/stop') {
        const body = await readJsonBody(req);
        const clear = body.clear === undefined ? true : Boolean(body.clear);
        const out = safety.stop({ clear, reason: 'api_stop' });
        if (indicator && indicator !== safety?.indicator) {
          indicator.setState('stopped');
        }
        sendJson(res, 200, {
          ok: true,
          stopped: out.stopped,
          stopReason: out.stopReason ?? null,
          clearedPending: out.clearedPending,
          pendingApprovals: safety.pendingCount(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/resume') {
        const out = safety.resume({ reason: 'api_resume' });
        if (indicator && indicator !== safety?.indicator) {
          indicator.setState('idle');
        }
        sendJson(res, 200, { ok: true, stopped: out.stopped });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      const status =
        typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
          ? err.statusCode
          : 500;
      sendJson(res, status, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * 绑定并监听 HTTP 服务：强制校验 bind 地址，拒绝 0.0.0.0 与公网地址；
 * 启用 exclusive: true 独占端口，避免同端口多实例共存应答。
 */
export function listenDaemonServer(server, { bind, port }) {
  assertAllowedBindAddress(bind);
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address());
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host: bind, port, exclusive: true });
  });
}
