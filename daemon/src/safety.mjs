// Adapted patterns from Valen-Team/open-skydive (Apache License 2.0).
// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RISK_LEVELS = Object.freeze({
  low: 0,
  medium: 1,
  high: 2,
});

// 虚拟键码：Esc
export const VK_ESCAPE = 0x1b;

// 高风险控件名称关键词（中英文，大小写不敏感，宁严勿松）
export const HIGH_RISK_KEYWORD_RE =
  /(发送|删除|付款|支付|提交|确认支付|send|delete|pay|submit|remove)/i;

// 文件管理器类进程名
const FILE_MANAGER_PROCESS_RE =
  /^(explorer|totalcmd|totalcmd64|doublecmd|files|onecommander|dopus)(\.exe)?$/i;

// 敏感键名过滤（防止日志泄露凭据或明文）
const REDACTED_LOG_KEYS = new Set([
  'token',
  'authorization',
  'password',
  'passwd',
  'secret',
]);

/**
 * 常量时间比较 Bearer token，防时序侧信道。
 */
export function verifyBearerToken(authHeader, expectedToken) {
  if (typeof authHeader !== 'string' || typeof expectedToken !== 'string') {
    return false;
  }
  if (!expectedToken) return false;
  const match = /^Bearer\s+(\S+)$/.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1];
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expectedToken).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * 比较两个风险等级，返回更高者（仅允许升级，不可降级）。
 */
export function maxRisk(a, b) {
  const rankA = RISK_LEVELS[a] ?? 0;
  const rankB = RISK_LEVELS[b] ?? 0;
  if (rankB > rankA) return b;
  return a in RISK_LEVELS ? a : 'low';
}

/**
 * 判断控件是否为密码/敏感控件。
 */
export function isSensitiveControl(ctrl) {
  if (!ctrl || typeof ctrl !== 'object') return false;
  if (ctrl.sensitive === true || ctrl.isPassword === true) return true;
  if (typeof ctrl.role === 'string' && /password/i.test(ctrl.role)) return true;
  return false;
}

/**
 * 脱敏控件对象：密码/敏感控件 name 强制为空字符串并标 sensitive:true，绝不保留 value/text。
 */
export function sanitizeControl(ctrl) {
  const sensitive = isSensitiveControl(ctrl);
  const out = {
    id: ctrl.id,
    role: ctrl.role ?? 'unknown',
    name: sensitive ? '' : String(ctrl.name ?? ''),
    rect: ctrl.rect
      ? {
          x: Math.round(ctrl.rect.x),
          y: Math.round(ctrl.rect.y),
          width: Math.round(ctrl.rect.width),
          height: Math.round(ctrl.rect.height),
        }
      : { x: 0, y: 0, width: 0, height: 0 },
    enabled: Boolean(ctrl.enabled),
    focused: Boolean(ctrl.focused),
  };
  if (ctrl.selected !== undefined) out.selected = Boolean(ctrl.selected);
  if (ctrl.checked !== undefined) out.checked = Boolean(ctrl.checked);
  if (ctrl.expanded !== undefined) out.expanded = Boolean(ctrl.expanded);
  if (sensitive) out.sensitive = true;
  return out;
}

/**
 * 判断按键组合是否包含 delete 键。
 */
function hasDeleteKey(keysStr) {
  if (typeof keysStr !== 'string') return false;
  const tokens = keysStr
    .toLowerCase()
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.includes('delete') || tokens.includes('del');
}

/**
 * 判断单个动作的风险等级。
 * 调用方可显式标 risk:"high" 升级，绝不可降级 daemon 判定。
 */
export function classifyActionRisk(action, context = {}) {
  const type = action?.type;
  const reasons = [];
  let risk = 'low';

  if (
    type === 'observe' ||
    type === 'scroll' ||
    type === 'move' ||
    type === 'wait' ||
    type === 'waitFor' ||
    type === 'window:list' ||
    type === 'window:focus'
  ) {
    risk = 'low';
  } else if (
    type === 'click' ||
    type === 'doubleClick' ||
    type === 'rightClick' ||
    type === 'type' ||
    type === 'key' ||
    type === 'drag' ||
    type === 'window:launch'
  ) {
    risk = 'medium';
  } else if (type === 'window:close') {
    risk = 'high';
    reasons.push('window_close');
  } else {
    // 未知类型按高风险兜底（宁严勿松）
    risk = 'high';
    reasons.push('unknown_action');
  }

  // 检查目标控件名称是否命中高风险关键词
  const targetName =
    context.targetControl?.name ??
    action?.target?.name ??
    action?.controlName ??
    '';
  if (typeof targetName === 'string' && targetName && HIGH_RISK_KEYWORD_RE.test(targetName)) {
    risk = maxRisk(risk, 'high');
    reasons.push('high_risk_keyword');
  }

  // 检查文件管理器窗口中的 delete 按键
  const procName = context.window?.process ?? '';
  if (type === 'key' && hasDeleteKey(action?.keys) && FILE_MANAGER_PROCESS_RE.test(procName)) {
    risk = maxRisk(risk, 'high');
    reasons.push('file_manager_delete');
  }

  // 调用方显式升级（只允许升，不允许降）
  const callerRisk = action?.risk;
  if (callerRisk && callerRisk in RISK_LEVELS) {
    if (RISK_LEVELS[callerRisk] > RISK_LEVELS[risk]) {
      risk = callerRisk;
      reasons.push('caller_escalated');
    }
  }

  return { risk, reasons };
}

/**
 * 对一整批动作进行风险分级。
 */
export function classifyBatchRisk(actions, { resolvedControls = [], window, batchRisk } = {}) {
  const stepRisks = [];
  const highRiskSteps = [];
  let overall = 'low';

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const targetControl = resolvedControls[i] ?? null;
    const res = classifyActionRisk(action, { targetControl, window });
    let stepRisk = res.risk;
    const reasons = [...res.reasons];

    if (batchRisk && batchRisk in RISK_LEVELS && RISK_LEVELS[batchRisk] > RISK_LEVELS[stepRisk]) {
      stepRisk = batchRisk;
      reasons.push('batch_escalated');
    }

    overall = maxRisk(overall, stepRisk);
    if (stepRisk === 'high') {
      highRiskSteps.push(i);
    }
    stepRisks.push({ index: i, risk: stepRisk, reasons });
  }

  return {
    risk: overall,
    highRiskSteps,
    stepRisks,
  };
}

/**
 * 生成安全的动作日志摘要：type 只记长度、敏感控件不记名称。
 */
export function summarizeAction(action, targetControl = null) {
  if (!action || typeof action !== 'object') return { type: 'unknown' };
  const summary = { type: action.type };
  if (action.type === 'type') {
    summary.textLength = typeof action.text === 'string' ? action.text.length : 0;
  } else if (action.type === 'key') {
    summary.keys = String(action.keys ?? '');
  } else if (action.type === 'wait') {
    summary.ms = action.ms;
  } else if (action.type === 'waitFor') {
    summary.controlName = action.controlName ?? '';
    summary.timeoutMs = action.timeoutMs;
  } else if (action.type === 'scroll') {
    summary.dx = action.dx ?? 0;
    summary.dy = action.dy ?? 0;
  } else if (action.type === 'drag') {
    summary.from = action.from;
    summary.to = action.to;
  } else if (action.type === 'window:close' || action.type === 'window:focus') {
    summary.target = action.target;
  } else if (action.type === 'window:launch') {
    summary.path = action.path;
  }

  if (action.target && typeof action.target === 'object') {
    if ('control' in action.target) {
      summary.target = {
        control: action.target.control,
        ...(targetControl
          ? {
              role: targetControl.role,
              name: isSensitiveControl(targetControl) ? '' : String(targetControl.name ?? ''),
              ...(isSensitiveControl(targetControl) ? { sensitive: true } : {}),
            }
          : {}),
      };
    } else if ('x' in action.target && 'y' in action.target) {
      summary.target = { x: action.target.x, y: action.target.y };
    }
  }
  return summary;
}

/**
 * 递归清洗日志字段，确保 token/password/明文永不落盘。
 */
function stripSecretsForLog(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(stripSecretsForLog);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (REDACTED_LOG_KEYS.has(k.toLowerCase())) continue;
      out[k] = stripSecretsForLog(v);
    }
    return out;
  }
  return value;
}

/**
 * 安全闸状态机：挂起审批、Esc 急停、忙碌让行（含合成宽限）、JSONL 动作日志。
 */
export class SafetyManager {
  constructor({
    native = null,
    logFile = null,
    logSink = null,
    indicator = null,
    syntheticGraceMs = 400,
    userIdleThresholdMs = 1500,
    nowFn = () => Date.now(),
  } = {}) {
    this.native = native;
    this.logFile = logFile;
    this.logSink = logSink;
    this.indicator = indicator;
    this.syntheticGraceMs = syntheticGraceMs;
    this.userIdleThresholdMs = userIdleThresholdMs;
    this.nowFn = nowFn;

    this.stopped = false;
    this.pendingApprovals = new Map();
    this.activeBatchAbort = null;
    this.escTimer = null;

    // 合成输入宽限追踪（采用 uint32 tick 避免系统校时干扰）
    this.lastSyntheticStartTick = null;
    this.lastSyntheticEndTick = null;
  }

  isStopped() {
    return this.stopped;
  }

  pendingCount() {
    return this.pendingApprovals.size;
  }

  /**
   * 获取最近一条待审批记录的 goal（供提示层在多审批队列中保持文案）。
   */
  getLatestPendingGoal() {
    let latest = '';
    for (const record of this.pendingApprovals.values()) {
      latest = record.goal ?? '';
    }
    return latest;
  }

  /**
   * 标记一次合成输入开始/结束，用于区分合成事件与用户手动操作。
   */
  markSyntheticStart(tick = this._getTick()) {
    if (typeof tick === 'number') {
      this.lastSyntheticStartTick = tick >>> 0;
      this.lastSyntheticEndTick = tick >>> 0;
    }
  }

  markSyntheticEnd(tick = this._getTick()) {
    if (typeof tick === 'number') {
      if (this.lastSyntheticStartTick === null) {
        this.lastSyntheticStartTick = tick >>> 0;
      }
      this.lastSyntheticEndTick = tick >>> 0;
    }
  }

  _getTick() {
    if (this.native && typeof this.native.getTickCount === 'function') {
      return this.native.getTickCount() >>> 0;
    }
    return this.nowFn() >>> 0;
  }

  /**
   * 忙碌让行判定：检测 GetLastInputInfo 是否存在非合成的用户手动输入。
   */
  isUserBusy() {
    if (!this.native || typeof this.native.getLastInputTime !== 'function') {
      return { busy: false, idleMs: Infinity };
    }
    const lastInput = this.native.getLastInputTime() >>> 0;
    const now = this._getTick();

    // 若最后一次输入时间落在合成宽限区间内，视为本 daemon 合成输入，不算忙碌
    if (this.lastSyntheticStartTick !== null && this.lastSyntheticEndTick !== null) {
      const fromStart = (lastInput - this.lastSyntheticStartTick) >>> 0;
      const synthSpan = (this.lastSyntheticEndTick - this.lastSyntheticStartTick) >>> 0;
      const inSyntheticWindow =
        fromStart <= synthSpan + this.syntheticGraceMs ||
        ((this.lastSyntheticStartTick - lastInput) >>> 0) <= 50;
      if (inSyntheticWindow) {
        return { busy: false, idleMs: Infinity, synthetic: true };
      }
    }

    const idleMs = (now - lastInput) >>> 0;
    const busy = idleMs < this.userIdleThresholdMs;
    return { busy, idleMs };
  }

  /**
   * 检查物理 Esc 急停。按下或自上次检查后曾短按则立即中止当前批、取消挂起审批、置 stopped。
   */
  checkEmergencyStop() {
    if (this.stopped) return true;
    const escTriggered =
      this.native && typeof this.native.wasKeyPressed === 'function'
        ? this.native.wasKeyPressed(VK_ESCAPE)
        : this.native && typeof this.native.isKeyDown === 'function'
          ? this.native.isKeyDown(VK_ESCAPE)
          : false;
    if (escTriggered) {
      this.stop({ clear: true, reason: 'esc_emergency_stop' });
      return true;
    }
    return false;
  }

  /**
   * 启动后台 Esc 轮询。
   */
  startEscPolling(intervalMs = 50) {
    if (this.escTimer) return;
    this.escTimer = setInterval(() => {
      try {
        this.checkEmergencyStop();
      } catch {
        // 忽略单次轮询异常
      }
    }, intervalMs);
    if (typeof this.escTimer.unref === 'function') {
      this.escTimer.unref();
    }
  }

  stopEscPolling() {
    if (this.escTimer) {
      clearInterval(this.escTimer);
      this.escTimer = null;
    }
  }

  /**
   * 注册当前正在运行的批 AbortController，便于急停立刻中止。
   */
  beginBatch() {
    const controller = new AbortController();
    this.activeBatchAbort = controller;
    return controller;
  }

  endBatch(controller) {
    if (this.activeBatchAbort === controller) {
      this.activeBatchAbort = null;
    }
  }

  /**
   * 急停：中止当前执行、取消挂起审批、置 stopped。
   */
  stop({ clear = true, reason = 'api_stop' } = {}) {
    this.stopped = true;
    if (this.activeBatchAbort) {
      try {
        this.activeBatchAbort.abort(new Error(reason));
      } catch {
        // ignore
      }
    }
    let cleared = 0;
    if (clear) {
      cleared = this.pendingApprovals.size;
      this.pendingApprovals.clear();
    }
    this.logAction({
      tool: 'stop',
      result: 'stopped',
      reason,
      clearedPending: cleared,
    });
    this.indicator?.setState('stopped');
    return { stopped: true, clearedPending: cleared };
  }

  /**
   * 恢复运行（解除 stopped 状态）。
   */
  resume() {
    this.stopped = false;
    this.logAction({
      tool: 'resume',
      result: 'resumed',
    });
    this.indicator?.setState('idle');
    return { stopped: false };
  }

  /**
   * 创建高风险挂起审批单。
   */
  createPendingApproval({ kind, goal = '', payload, steps, highRiskSteps }) {
    const batchId = `apr_${crypto.randomBytes(8).toString('hex')}`;
    const record = {
      batchId,
      kind,
      goal,
      payload,
      steps,
      highRiskSteps,
      createdAt: new Date(this.nowFn()).toISOString(),
    };
    this.pendingApprovals.set(batchId, record);
    this.logAction({
      tool: kind,
      goal,
      risk: 'high',
      result: 'pending_approval',
      batchId,
      steps,
      highRiskSteps,
    });
    this.indicator?.setState('approval', goal);
    return {
      batchId,
      goal,
      steps,
      highRiskSteps,
    };
  }

  /**
   * 取出并移除待审批批次。
   */
  consumePendingApproval(batchId) {
    const record = this.pendingApprovals.get(batchId);
    if (!record) return null;
    this.pendingApprovals.delete(batchId);
    return record;
  }

  /**
   * 追加一条脱敏 JSONL 动作日志。
   */
  logAction(entry) {
    const sanitized = stripSecretsForLog({
      ts: new Date(this.nowFn()).toISOString(),
      ...entry,
    });
    if (typeof this.logSink === 'function') {
      this.logSink(sanitized);
      return;
    }
    if (!this.logFile) return;
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      fs.appendFileSync(this.logFile, `${JSON.stringify(sanitized)}\n`, 'utf8');
    } catch {
      // 日志写失败不崩溃主流程
    }
  }
}
