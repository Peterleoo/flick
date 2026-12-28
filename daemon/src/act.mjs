import { isProcessAllowed, normalizeProcessName } from './config.mjs';
import { computeControlDiff } from './observe.mjs';
import {
  classifyBatchRisk,
  isSensitiveControl,
  RISK_LEVELS,
  summarizeAction,
} from './safety.mjs';

export const MAX_ACT_STEPS = 32;
export const RECT_TOLERANCE_PX = 4;
export const DEFAULT_WAIT_FOR_TIMEOUT_MS = 5000;
export const MAX_WAIT_MS = 30000;
export const DEFAULT_POST_ACT_SETTLE_MS = 120;

const UI_MUTATING_ACTIONS = new Set([
  'click',
  'doubleClick',
  'rightClick',
  'type',
  'key',
  'scroll',
  'drag',
]);

export const SUPPORTED_ACTIONS = new Set([
  'click',
  'doubleClick',
  'rightClick',
  'move',
  'type',
  'key',
  'scroll',
  'drag',
  'wait',
  'waitFor',
]);

export class ActValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ActValidationError';
    this.statusCode = 400;
    this.details = details;
  }
}

function isFinitePoint(pt) {
  return (
    pt !== null &&
    typeof pt === 'object' &&
    typeof pt.x === 'number' &&
    Number.isFinite(pt.x) &&
    typeof pt.y === 'number' &&
    Number.isFinite(pt.y)
  );
}

function validateTarget(target, index, { optional = false } = {}) {
  if (target === undefined) {
    if (optional) return;
    throw new ActValidationError(`第 ${index} 步缺少 target`, { index });
  }
  if (!target || typeof target !== 'object') {
    throw new ActValidationError(`第 ${index} 步 target 格式非法`, { index });
  }
  const hasControl = typeof target.control === 'string' && target.control.trim().length > 0;
  const hasCoords = isFinitePoint(target);
  if (!hasControl && !hasCoords) {
    throw new ActValidationError(
      `第 ${index} 步 target 必须包含 control 编号或合法 {x, y} 坐标`,
      { index }
    );
  }
}

export const SUPPORTED_EXPECT_FIELDS = new Set([
  'windowTitleIncludes',
  'processName',
  'controlNameIncludes',
]);

function validateExpect(expect) {
  if (expect === undefined) return;
  if (expect === null || typeof expect !== 'object' || Array.isArray(expect)) {
    throw new ActValidationError('expect 必须为对象');
  }
  const keys = Object.keys(expect);
  if (keys.length === 0) {
    throw new ActValidationError('expect 至少需要包含一个断言字段');
  }
  for (const key of keys) {
    if (!SUPPORTED_EXPECT_FIELDS.has(key)) {
      throw new ActValidationError(`expect 包含未知字段: "${key}"`, { field: key });
    }
    const val = expect[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new ActValidationError(`expect.${key} 必须为非空字符串`, { field: key });
    }
  }
}

/**
 * 校验 POST /v1/act 请求体（步数上限 32、未知动作、参数合法性）。
 */
export function validateActRequest(body) {
  if (!body || typeof body !== 'object') {
    throw new ActValidationError('请求体必须为 JSON 对象');
  }
  const { actions, goal, dryRun, risk, expect } = body;
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new ActValidationError('actions 必须为非空数组');
  }
  if (actions.length > MAX_ACT_STEPS) {
    throw new ActValidationError(
      `actions 步数超出上限（最多 ${MAX_ACT_STEPS} 步，当前 ${actions.length} 步）`,
      { maxSteps: MAX_ACT_STEPS, count: actions.length }
    );
  }
  if (goal !== undefined && typeof goal !== 'string') {
    throw new ActValidationError('goal 必须为字符串');
  }
  if (dryRun !== undefined && typeof dryRun !== 'boolean') {
    throw new ActValidationError('dryRun 必须为布尔值');
  }
  if (risk !== undefined && !(risk in RISK_LEVELS)) {
    throw new ActValidationError(`非法 risk 等级: ${String(risk)}`);
  }
  validateExpect(expect);

  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    if (!act || typeof act !== 'object') {
      throw new ActValidationError(`第 ${i} 步动作必须为对象`, { index: i });
    }
    if (!SUPPORTED_ACTIONS.has(act.type)) {
      throw new ActValidationError(`第 ${i} 步包含未知动作类型: "${String(act.type)}"`, {
        index: i,
        type: act.type,
      });
    }
    if (act.risk !== undefined && !(act.risk in RISK_LEVELS)) {
      throw new ActValidationError(`第 ${i} 步包含非法 risk 等级: "${String(act.risk)}"`, {
        index: i,
      });
    }

    switch (act.type) {
      case 'click':
      case 'doubleClick':
      case 'rightClick':
      case 'move':
        validateTarget(act.target, i);
        break;
      case 'type':
        if (typeof act.text !== 'string') {
          throw new ActValidationError(`第 ${i} 步 type 缺少字符串 text`, { index: i });
        }
        break;
      case 'key':
        if (typeof act.keys !== 'string' || !act.keys.trim()) {
          throw new ActValidationError(`第 ${i} 步 key 缺少非空字符串 keys`, { index: i });
        }
        break;
      case 'scroll':
        if (typeof act.dy !== 'number' || !Number.isFinite(act.dy)) {
          throw new ActValidationError(`第 ${i} 步 scroll 缺少合法数字 dy`, { index: i });
        }
        if (act.dx !== undefined && (typeof act.dx !== 'number' || !Number.isFinite(act.dx))) {
          throw new ActValidationError(`第 ${i} 步 scroll 的 dx 必须为数字`, { index: i });
        }
        validateTarget(act.target, i, { optional: true });
        break;
      case 'drag':
        if (!isFinitePoint(act.from) || !isFinitePoint(act.to)) {
          throw new ActValidationError(`第 ${i} 步 drag 需要合法 from 与 to 坐标`, { index: i });
        }
        break;
      case 'wait':
        if (
          typeof act.ms !== 'number' ||
          !Number.isFinite(act.ms) ||
          act.ms < 0 ||
          act.ms > MAX_WAIT_MS
        ) {
          throw new ActValidationError(`第 ${i} 步 wait 的 ms 必须在 0..${MAX_WAIT_MS} 之间`, {
            index: i,
          });
        }
        break;
      case 'waitFor':
        if (act.controlName !== undefined && typeof act.controlName !== 'string') {
          throw new ActValidationError(`第 ${i} 步 waitFor 的 controlName 必须为字符串`, {
            index: i,
          });
        }
        if (
          act.timeoutMs !== undefined &&
          (typeof act.timeoutMs !== 'number' ||
            !Number.isFinite(act.timeoutMs) ||
            act.timeoutMs <= 0 ||
            act.timeoutMs > MAX_WAIT_MS)
        ) {
          throw new ActValidationError(
            `第 ${i} 步 waitFor 的 timeoutMs 必须在 1..${MAX_WAIT_MS} 之间`,
            { index: i }
          );
        }
        break;
    }
  }

  return true;
}

/**
 * 核对两个矩形是否在像素容差范围内（默认 4px）。
 */
export function isRectWithinTolerance(a, b, tolerance = RECT_TOLERANCE_PX) {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

function rectCenter(rect) {
  return {
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + rect.height / 2),
  };
}

/**
 * 复核控件位置并在位移时按 name+role 重定位；找不到返回 null（绝不盲点）。
 */
export function relocateControl(saved, currentControls, tolerance = RECT_TOLERANCE_PX) {
  if (!saved || !Array.isArray(currentControls)) return null;

  // 1. 优先检查原位（同 id、同 role、rect 容差 <= 4px 且名称未突变）
  const sameId = currentControls.find((c) => c.id === saved.id);
  if (
    sameId &&
    sameId.role === saved.role &&
    isRectWithinTolerance(saved.rect, sameId.rect, tolerance) &&
    (isSensitiveControl(saved) || sameId.name === saved.name)
  ) {
    return { control: sameId, relocated: false };
  }

  // 2. 位移则按 name + role 重新定位
  if (isSensitiveControl(saved)) {
    // 密码控件名称已脱敏为空，仅在同 role 敏感控件唯一时允许重定位
    const candidates = currentControls.filter(
      (c) => c.role === saved.role && isSensitiveControl(c)
    );
    if (candidates.length === 1) {
      return { control: candidates[0], relocated: true };
    }
    return null;
  }

  if (!saved.name) {
    // 匿名控件且已偏移超过容差：仅在同 role 唯一时匹配，否则拒绝盲点
    const candidates = currentControls.filter((c) => c.role === saved.role && !c.name);
    if (candidates.length === 1) {
      return { control: candidates[0], relocated: true };
    }
    return null;
  }

  const matched = currentControls.filter(
    (c) => c.role === saved.role && c.name === saved.name && !isSensitiveControl(c)
  );
  if (matched.length === 0) return null;
  if (matched.length === 1) return { control: matched[0], relocated: true };

  // 多个同 name+role 时选离原中心最近者
  const origCenter = rectCenter(saved.rect);
  matched.sort((a, b) => {
    const ca = rectCenter(a.rect);
    const cb = rectCenter(b.rect);
    const da = Math.hypot(ca.x - origCenter.x, ca.y - origCenter.y);
    const db = Math.hypot(cb.x - origCenter.x, cb.y - origCenter.y);
    return da - db;
  });
  return { control: matched[0], relocated: true };
}

/**
 * 创建 act 批量执行器（纯逻辑，依赖全部注入）。
 */
export function createActRunner({
  observer,
  injector,
  safety,
  native,
  indicator = safety?.indicator ?? null,
  appAllowlist = [],
  postActSettleMs = DEFAULT_POST_ACT_SETTLE_MS,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
} = {}) {
  const allowlist = Array.isArray(appAllowlist) ? [...appAllowlist] : [];
  const settleMs =
    Number.isFinite(postActSettleMs) && postActSettleMs >= 0
      ? Math.floor(postActSettleMs)
      : DEFAULT_POST_ACT_SETTLE_MS;

  function checkTargetIntegrity(fgWindow, goal) {
    const hasCurrentFn = typeof native?.getCurrentProcessIntegrityLevel === 'function';
    const hasTargetFn = typeof native?.getProcessIntegrityLevel === 'function';
    if (!hasCurrentFn && !hasTargetFn) {
      return { blocked: false };
    }
    if (!hasCurrentFn || !hasTargetFn) {
      safety.logAction({
        tool: 'act',
        goal,
        process: fgWindow?.process ?? '',
        pid: fgWindow?.pid ?? null,
        result: 'integrity_check_failed',
        reason: 'missing_integrity_api',
      });
      return { blocked: false };
    }
    if (!fgWindow || !Number.isInteger(fgWindow.pid) || fgWindow.pid <= 0) {
      safety.logAction({
        tool: 'act',
        goal,
        process: fgWindow?.process ?? '',
        pid: fgWindow?.pid ?? null,
        result: 'integrity_check_failed',
        reason: 'missing_foreground_pid',
      });
      return { blocked: false };
    }

    try {
      const daemonLevel = native.getCurrentProcessIntegrityLevel();
      const targetLevel = native.getProcessIntegrityLevel(fgWindow.pid);
      if (
        typeof daemonLevel !== 'number' ||
        !Number.isFinite(daemonLevel) ||
        typeof targetLevel !== 'number' ||
        !Number.isFinite(targetLevel)
      ) {
        safety.logAction({
          tool: 'act',
          goal,
          process: fgWindow.process ?? '',
          pid: fgWindow.pid,
          result: 'integrity_check_failed',
          reason: 'integrity_level_unavailable',
        });
        return { blocked: false };
      }

      if (targetLevel > daemonLevel) {
        safety.logAction({
          tool: 'act',
          goal,
          process: fgWindow.process ?? '',
          pid: fgWindow.pid,
          daemonIntegrityLevel: daemonLevel,
          targetIntegrityLevel: targetLevel,
          result: 'elevated_target_denied',
        });
        return {
          blocked: true,
          statusCode: 403,
          body: {
            ok: false,
            elevatedTarget: true,
            error: '禁止向提权窗口注入',
          },
        };
      }
      return { blocked: false };
    } catch (err) {
      safety.logAction({
        tool: 'act',
        goal,
        process: fgWindow.process ?? '',
        pid: fgWindow.pid,
        result: 'integrity_check_failed',
        reason: err instanceof Error ? err.message : String(err),
      });
      return { blocked: false };
    }
  }
  function captureFocusSnapshot() {
    const fg = native?.getForegroundWindow?.();
    if (!fg) return null;
    const focused = native?.getFocusedWindow?.(fg.hwnd);
    return {
      hwnd: fg.hwnd,
      hwndFocus: focused?.hwndFocus ?? 0,
    };
  }

  async function waitWithGuards(ms, abortSignal) {
    const end = nowFn() + ms;
    while (nowFn() < end) {
      if (abortSignal.aborted || safety.checkEmergencyStop()) {
        return { stopped: true };
      }
      if (safety.isUserBusy().busy) {
        return { busy: true };
      }
      const remain = Math.min(50, end - nowFn());
      if (remain > 0) {
        await sleepFn(remain);
      }
    }
    return { ok: true };
  }

  async function runWaitFor(action, abortSignal) {
    const timeoutMs = action.timeoutMs ?? DEFAULT_WAIT_FOR_TIMEOUT_MS;
    const targetName = action.controlName ?? '';
    const deadline = nowFn() + timeoutMs;

    while (true) {
      if (abortSignal.aborted || safety.checkEmergencyStop()) {
        return { stopped: true };
      }
      if (safety.isUserBusy().busy) {
        return { busy: true };
      }
      const obs = observer.observe();
      const found = obs.controls.find(
        (c) => !isSensitiveControl(c) && (targetName ? c.name === targetName || c.name.includes(targetName) : true)
      );
      if (found) {
        return { ok: true, control: found };
      }
      if (nowFn() >= deadline) {
        return { ok: false, error: `waitFor 超时（${timeoutMs}ms）未找到控件: "${targetName}"` };
      }
      await sleepFn(Math.min(100, Math.max(10, deadline - nowFn())));
    }
  }

  function resolvePointTarget(target) {
    if (!target) return { ok: true, point: null };
    if (typeof target.control === 'string') {
      const saved = observer.findSavedControl(target.control);
      if (!saved) {
        return {
          ok: false,
          error: `控件 ${target.control} 不在最近观察记录中，拒绝盲点`,
        };
      }
      const freshObs = observer.observe();
      const relocated = relocateControl(saved, freshObs.controls, RECT_TOLERANCE_PX);
      if (!relocated) {
        return {
          ok: false,
          error: `控件 ${target.control} (${saved.role}) 已消失或位移无法重新定位，停止执行`,
        };
      }
      return {
        ok: true,
        point: rectCenter(relocated.control.rect),
        control: relocated.control,
      };
    }
    return { ok: true, point: { x: target.x, y: target.y } };
  }

  function checkExpect(expect) {
    let obs = null;
    let observeErr = null;
    try {
      obs = observer.observe({ window: 'foreground', recordLast: false });
    } catch (err) {
      observeErr = err;
    }

    const actual = {
      windowTitle: String(obs?.window?.title ?? ''),
      processName: String(obs?.window?.process ?? ''),
    };
    const controls = Array.isArray(obs?.controls) ? obs.controls : [];
    const reasons = [];

    if (observeErr) {
      reasons.push(observeErr instanceof Error ? observeErr.message : String(observeErr));
    } else {
      if (expect.windowTitleIncludes !== undefined) {
        if (!actual.windowTitle.toLowerCase().includes(expect.windowTitleIncludes.toLowerCase())) {
          reasons.push(
            `窗口标题 "${actual.windowTitle}" 未包含 "${expect.windowTitleIncludes}"`
          );
        }
      }
      if (expect.processName !== undefined) {
        if (normalizeProcessName(actual.processName) !== normalizeProcessName(expect.processName)) {
          reasons.push(
            `进程名 "${actual.processName}" 与预期 "${expect.processName}" 不符`
          );
        }
      }
      if (expect.controlNameIncludes !== undefined) {
        const needle = expect.controlNameIncludes.toLowerCase();
        const found = controls.some(
          (c) =>
            !isSensitiveControl(c) &&
            typeof c?.name === 'string' &&
            c.name.toLowerCase().includes(needle)
        );
        if (!found) {
          reasons.push(
            `前台控件树中未找到名称包含 "${expect.controlNameIncludes}" 的控件`
          );
        }
      }
    }

    const ok = reasons.length === 0;
    return {
      ok,
      actual,
      window: obs?.window ?? null,
      ...(ok ? {} : { error: `上下文不符：${reasons.join('；')}` }),
    };
  }

  return {
    async execute(body, { approved = false, controller } = {}) {
      validateActRequest(body);
      const { actions, goal = '', dryRun = false, risk: batchRisk, expect } = body;

      // 预解析控件以便风险分级和摘要
      const resolvedControls = actions.map((act) => {
        if (act.target && typeof act.target.control === 'string') {
          return observer.findSavedControl(act.target.control);
        }
        return null;
      });
      const fgWindow = native?.getForegroundWindow?.() ?? null;

      // 可选 expect 上下文断言（高风险挂起判断之前、dryRun 时也核对）
      const expectRes = expect !== undefined ? checkExpect(expect) : null;

      const riskEval = classifyBatchRisk(actions, {
        resolvedControls,
        window: expectRes?.window ?? fgWindow,
        batchRisk,
      });

      const stepsSummary = actions.map((act, i) => summarizeAction(act, resolvedControls[i]));

      // dryRun：仅校验与风险汇报，不执行任何一步
      if (dryRun) {
        return {
          statusCode: 200,
          body: {
            ok: expectRes ? expectRes.ok : true,
            dryRun: true,
            risk: riskEval.risk,
            highRiskSteps: riskEval.highRiskSteps,
            steps: riskEval.stepRisks.map((sr, i) => ({
              index: sr.index,
              risk: sr.risk,
              reasons: sr.reasons,
              action: stepsSummary[i],
            })),
            ...(expectRes
              ? {
                  expectCheck: {
                    ok: expectRes.ok,
                    actual: expectRes.actual,
                  },
                }
              : {}),
          },
        };
      }

      // 急停状态下拒绝执行
      if (safety.checkEmergencyStop()) {
        const stopReason = safety.getStopReason?.() ?? null;
        return {
          statusCode: 409,
          body: {
            ok: false,
            stopped: true,
            ...(stopReason ? { stopReason } : {}),
            error: 'daemon 处于急停状态，请先通过托盘启用或调用 /v1/resume 恢复',
          },
        };
      }

      // 应用 allowlist 校验（非空时，目标前台进程不在清单内整批拒绝 403）
      if (allowlist.length > 0 && !isProcessAllowed(fgWindow?.process, allowlist)) {
        safety.logAction({
          tool: 'act',
          goal,
          risk: riskEval.risk,
          approved,
          process: fgWindow?.process ?? '',
          result: 'allowlist_denied',
        });
        return {
          statusCode: 403,
          body: {
            ok: false,
            error: '目标应用不在 allowlist',
          },
        };
      }

      // 禁向提权窗口注入（目标窗口进程完整性级别高于 daemon 自身时拒绝整批 403；检测失败放行并记日志）
      const integrityCheck = checkTargetIntegrity(fgWindow, goal);
      if (integrityCheck.blocked) {
        return {
          statusCode: integrityCheck.statusCode,
          body: integrityCheck.body,
        };
      }

      // 上下文不符：整批中止、不执行任何一步（位于高风险挂起判断之前）
      if (expectRes && !expectRes.ok) {
        safety.logAction({
          tool: 'act',
          goal,
          risk: riskEval.risk,
          approved,
          steps: stepsSummary,
          expect,
          actual: expectRes.actual,
          result: 'context_mismatch',
        });
        return {
          statusCode: 409,
          body: {
            ok: false,
            contextMismatch: true,
            error: expectRes.error,
            expected: expect,
            actual: expectRes.actual,
          },
        };
      }

      // 高风险整批挂起：返回 202，不执行任何一步
      if (riskEval.risk === 'high' && !approved) {
        const pendingApproval = safety.createPendingApproval({
          kind: 'act',
          goal,
          payload: body,
          steps: stepsSummary,
          highRiskSteps: riskEval.highRiskSteps,
          observer,
          controller,
        });
        if (indicator && indicator !== safety?.indicator) {
          indicator.setState(
            'approval',
            goal,
            controller !== undefined ? { controller } : undefined
          );
        }
        return {
          statusCode: 202,
          body: {
            ok: false,
            pendingApproval,
          },
        };
      }

      // 执行前若用户正在手动操作（含 yielding 期间），直接忙碌让行，不闪烁被控提示、不执行任何一步
      if (safety.isUserBusy().busy) {
        indicator?.setState('yielding');
        const results = [{ index: 0, ok: false, error: '用户正在手动操作，忙碌让行' }];
        safety.logAction({
          tool: 'act',
          goal,
          risk: riskEval.risk,
          result: 'busy',
          completedSteps: 0,
          totalSteps: actions.length,
          stoppedAt: 0,
        });
        return {
          statusCode: 200,
          body: {
            ok: false,
            busy: true,
            results,
            stoppedAt: 0,
          },
        };
      }

      // 整批报备日志（type 只记长度，不含原文）
      safety.logAction({
        tool: 'act',
        goal,
        risk: riskEval.risk,
        approved,
        steps: stepsSummary,
        result: 'started',
      });

      // 捕获执行前基线观察用于 diff
      const beforeObs = observer.getLastObservation() ?? observer.observe();
      let expectedFocus = captureFocusSnapshot();

      const abortController = safety.beginBatch();
      indicator?.setState(
        'acting',
        goal,
        controller !== undefined ? { controller } : undefined
      );
      const results = [];
      let stoppedAt;
      let stopped = false;
      let busy = false;
      let allOk = true;

      try {
        for (let i = 0; i < actions.length; i++) {
          if (abortController.signal.aborted || safety.checkEmergencyStop()) {
            stopped = true;
            allOk = false;
            stoppedAt = i;
            results.push({ index: i, ok: false, error: '急停中止' });
            break;
          }

          const busyCheck = safety.isUserBusy();
          if (busyCheck.busy) {
            busy = true;
            allOk = false;
            stoppedAt = i;
            results.push({ index: i, ok: false, error: '用户正在手动操作，忙碌让行' });
            break;
          }

          const act = actions[i];
          try {
            if (act.type === 'click' || act.type === 'doubleClick' || act.type === 'rightClick') {
              const targetRes = resolvePointTarget(act.target);
              if (!targetRes.ok) {
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: targetRes.error });
                break;
              }
              const opts =
                act.type === 'doubleClick'
                  ? { button: 'left', count: 2 }
                  : act.type === 'rightClick'
                    ? { button: 'right', count: 1 }
                    : { button: 'left', count: 1 };
              await injector.click(targetRes.point.x, targetRes.point.y, opts);
              // 点击可能合法切换同一窗口内子焦点，刷新供后续 type/key 核对
              expectedFocus = captureFocusSnapshot();
            } else if (act.type === 'move') {
              const targetRes = resolvePointTarget(act.target);
              if (!targetRes.ok) {
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: targetRes.error });
                break;
              }
              await injector.move(targetRes.point.x, targetRes.point.y);
            } else if (act.type === 'type') {
              await injector.type(act.text, { expectedFocus });
            } else if (act.type === 'key') {
              await injector.key(act.keys, { expectedFocus });
              // 按键（如 ctrl+n/tab）可能合法切换子焦点，刷新供后续 type/key 核对
              expectedFocus = captureFocusSnapshot();
            } else if (act.type === 'scroll') {
              const targetRes = resolvePointTarget(act.target);
              if (!targetRes.ok) {
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: targetRes.error });
                break;
              }
              await injector.scroll({
                dx: act.dx ?? 0,
                dy: act.dy,
                ...(targetRes.point ? { x: targetRes.point.x, y: targetRes.point.y } : {}),
              });
            } else if (act.type === 'drag') {
              await injector.drag({ from: act.from, to: act.to });
              expectedFocus = captureFocusSnapshot();
            } else if (act.type === 'wait') {
              const w = await waitWithGuards(act.ms, abortController.signal);
              if (w.stopped) {
                stopped = true;
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: '急停中止' });
                break;
              }
              if (w.busy) {
                busy = true;
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: '用户正在手动操作，忙碌让行' });
                break;
              }
              // 等待期间子焦点可能异步落定（如 ctrl+n 后新标签控件延迟获焦），刷新供后续 type/key 核对
              expectedFocus = captureFocusSnapshot();
            } else if (act.type === 'waitFor') {
              const wf = await runWaitFor(act, abortController.signal);
              if (wf.stopped) {
                stopped = true;
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: '急停中止' });
                break;
              }
              if (wf.busy) {
                busy = true;
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: '用户正在手动操作，忙碌让行' });
                break;
              }
              if (!wf.ok) {
                allOk = false;
                stoppedAt = i;
                results.push({ index: i, ok: false, error: wf.error });
                break;
              }
              // 等待目标控件就绪期间子焦点可能异步落定，刷新供后续 type/key 核对
              expectedFocus = captureFocusSnapshot();
            }

            results.push({ index: i, ok: true });
          } catch (err) {
            allOk = false;
            stoppedAt = i;
            if (err?.code === 'BUSY') {
              busy = true;
            } else if (err?.code === 'STOPPED') {
              stopped = true;
            }
            results.push({
              index: i,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
            break;
          }
        }
      } finally {
        safety.endBatch(abortController);
        if (safety.isStopped()) {
          indicator?.setState('stopped');
        } else if (safety.pendingCount() > 0) {
          indicator?.setState('approval', safety.getLatestPendingGoal?.() ?? '');
        } else if (busy) {
          indicator?.setState('yielding');
        } else {
          indicator?.setState('idle');
        }
      }

      // 动作后观察并生成控件树 diff 摘要（含 UI 变更动作时先短 settle，避免抓到渲染半成品）
      let observation;
      try {
        const hasMutatingSuccess = results.some(
          (r) => r.ok && UI_MUTATING_ACTIONS.has(actions[r.index]?.type)
        );
        if (hasMutatingSuccess && settleMs > 0 && !stopped && !busy && !safety.isStopped()) {
          await sleepFn(settleMs);
        }
        const afterObs = observer.observe();
        const diff = computeControlDiff(beforeObs?.controls ?? [], afterObs.controls);
        observation = {
          ...afterObs,
          changed: diff.changed,
          removed: diff.removed,
        };
      } catch {
        // 若动作关闭了窗口导致无法观察，不影响返回主体结果
      }

      safety.logAction({
        tool: 'act',
        goal,
        risk: riskEval.risk,
        result: allOk ? 'ok' : busy ? 'busy' : stopped ? 'stopped' : 'failed',
        completedSteps: results.filter((r) => r.ok).length,
        totalSteps: actions.length,
        ...(stoppedAt !== undefined ? { stoppedAt } : {}),
      });

      return {
        statusCode: 200,
        body: {
          ok: allOk,
          ...(busy ? { busy: true } : {}),
          ...(stopped ? { stopped: true } : {}),
          results,
          ...(stoppedAt !== undefined ? { stoppedAt } : {}),
          ...(observation ? { observation } : {}),
        },
      };
    },
  };
}
