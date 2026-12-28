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

// 虚拟键码：Esc 及 Ctrl+Alt+Esc 全局急停热键常量
export const VK_ESCAPE = 0x1b;
export const HOTKEY_MOD = Object.freeze({
  ALT: 0x0001,
  CONTROL: 0x0002,
  SHIFT: 0x0004,
  WIN: 0x0008,
  NOREPEAT: 0x4000,
});
export const EMERGENCY_STOP_HOTKEY_ID = 1;
export const EMERGENCY_STOP_HOTKEY_MODIFIERS =
  HOTKEY_MOD.CONTROL | HOTKEY_MOD.ALT | HOTKEY_MOD.NOREPEAT;
export const EMERGENCY_STOP_HOTKEY_VK = VK_ESCAPE;
export const STOP_REASONS = Object.freeze({
  ESC: 'esc_emergency_stop',
  HOTKEY: 'hotkey_emergency_stop',
  TRAY: 'tray_disable',
  API: 'api_stop',
});

// 审批绑定默认有效期（120 秒）与焦点控件矩形容差（4px）
export const DEFAULT_APPROVAL_TTL_MS = 120_000;
export const APPROVAL_RECT_TOLERANCE_PX = 4;

// 高风险控件名称关键词（中英文，大小写不敏感，宁严勿松）
export const HIGH_RISK_KEYWORD_RE =
  /(发送|删除|付款|支付|提交|确认支付|send|delete|pay|submit|remove)/i;

// 窗口关闭/退出类控件精确匹配（避免误伤“关闭通知”等普通开关）
export const CLOSE_CONTROL_RE =
  /^(关闭|关闭窗口|退出|close|close\s+window|exit|quit)$/i;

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

// 动作日志防篡改哈希链常量
export const GENESIS_PREV_HASH = '0'.repeat(64);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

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
 * 判断按键组合是否为 Alt+F4 关闭窗口快捷键。
 */
function isAltF4Key(keysStr) {
  if (typeof keysStr !== 'string') return false;
  const tokens = keysStr
    .toLowerCase()
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.includes('alt') && tokens.includes('f4');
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

  // 检查点击关闭/退出类按钮，与 window:close 保持一致的高风险语义
  if (
    (type === 'click' || type === 'doubleClick') &&
    typeof targetName === 'string' &&
    CLOSE_CONTROL_RE.test(targetName.trim())
  ) {
    risk = maxRisk(risk, 'high');
    reasons.push('window_close_control');
  }

  // 检查 Alt+F4 快捷键关闭窗口
  if (type === 'key' && isAltF4Key(action?.keys)) {
    risk = maxRisk(risk, 'high');
    reasons.push('alt_f4_close');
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
 * 确定性规范化 JSON 序列化（对象键按字典序递归排序），用于生成稳定哈希。
 */
export function canonicalizeJson(value) {
  if (value !== null && typeof value === 'object' && typeof value.toJSON === 'function') {
    return canonicalizeJson(value.toJSON());
  }
  if (value === null || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined || typeof item === 'function' || typeof item === 'symbol'
        ? 'null'
        : canonicalizeJson(item)
    );
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const k of keys) {
      const v = value[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      parts.push(`${JSON.stringify(k)}:${canonicalizeJson(v)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

/**
 * 计算动作日志条目哈希：sha256(prevHash + 规范化条目 JSON)，条目本身剔除 prevHash/hash 字段。
 */
export function computeLogEntryHash(prevHash, entry) {
  const body = {};
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    for (const [k, v] of Object.entries(entry)) {
      if (k === 'prevHash' || k === 'hash') continue;
      body[k] = v;
    }
  }
  const canonical = canonicalizeJson(body);
  return crypto
    .createHash('sha256')
    .update(`${String(prevHash)}${canonical}`, 'utf8')
    .digest('hex');
}

/**
 * 从文件尾部安全读取最后一个非空行（按原始字节找换行符，避免跨块截断多字节 UTF-8）。
 */
function readLastNonEmptyLine(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) return null;

  const CHUNK_SIZE = 65536;
  const fd = fs.openSync(filePath, 'r');
  try {
    let pos = stat.size;
    const tailChunks = [];
    let endTrimmed = false;

    while (pos > 0) {
      const readSize = Math.min(CHUNK_SIZE, pos);
      pos -= readSize;
      const chunk = Buffer.allocUnsafe(readSize);
      fs.readSync(fd, chunk, 0, readSize, pos);

      let sliceEnd = readSize;
      if (!endTrimmed) {
        while (
          sliceEnd > 0 &&
          (chunk[sliceEnd - 1] === 0x0a ||
            chunk[sliceEnd - 1] === 0x0d ||
            chunk[sliceEnd - 1] === 0x20 ||
            chunk[sliceEnd - 1] === 0x09)
        ) {
          sliceEnd--;
        }
        if (sliceEnd === 0) {
          continue;
        }
        endTrimmed = true;
      }

      const nlIdx = chunk.lastIndexOf(0x0a, sliceEnd - 1);
      if (nlIdx !== -1) {
        tailChunks.push(chunk.subarray(nlIdx + 1, sliceEnd));
        break;
      }
      tailChunks.push(chunk.subarray(0, sliceEnd));
    }

    if (tailChunks.length === 0) return null;
    tailChunks.reverse();
    const line = Buffer.concat(tailChunks)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trim();
    return line || null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 从已有动作日志文件末条恢复哈希链头；文件不存在、为空或末条为旧版无哈希条目时返回初始链头。
 */
export function recoverLogChainHead(filePath, { logger = null } = {}) {
  try {
    const lastLine = readLastNonEmptyLine(filePath);
    if (!lastLine) return GENESIS_PREV_HASH;
    const parsed = JSON.parse(lastLine);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof parsed.hash === 'string' &&
      SHA256_HEX_RE.test(parsed.hash)
    ) {
      return parsed.hash;
    }
    return GENESIS_PREV_HASH;
  } catch (err) {
    try {
      logger?.warn?.(
        `[safety] 恢复动作日志哈希链头失败，回退初始链头: ${err instanceof Error ? err.message : String(err)}`
      );
    } catch {
      // ignore
    }
    return GENESIS_PREV_HASH;
  }
}

/**
 * 校验 JSONL 动作日志内容防篡改哈希链。
 * - 兼容旧版无 prevHash/hash 前缀条目并汇总报告 legacySegments；
 * - 哈希链一旦启动，后续出现无哈希条目、prevHash 不匹配或 hash 不匹配均判定篡改并报告首个篡改行号（1-indexed）。
 */
export function verifyLogContent(rawContent, { logFile = null } = {}) {
  const text = typeof rawContent === 'string' ? rawContent.replace(/^\uFEFF/, '') : '';
  const lines = text.split(/\r?\n/);

  let total = 0;
  let hashedEntries = 0;
  let legacyEntries = 0;
  const legacySegments = [];
  let chainStarted = false;
  let expectedPrevHash = GENESIS_PREV_HASH;
  let headHash = null;
  let firstTamperedLine = null;
  let tamperReason = null;
  let error = null;

  const markTampered = (lineNo, reason, message) => {
    if (firstTamperedLine === null) {
      firstTamperedLine = lineNo;
      tamperReason = reason;
      error = message;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const lineNo = i + 1;
    total += 1;

    if (firstTamperedLine !== null) {
      continue;
    }

    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      markTampered(lineNo, 'invalid_json', `第 ${lineNo} 行不是合法 JSON`);
      continue;
    }

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      markTampered(lineNo, 'invalid_entry', `第 ${lineNo} 行不是 JSON 对象`);
      continue;
    }

    const hasPrevHash = Object.prototype.hasOwnProperty.call(entry, 'prevHash');
    const hasHash = Object.prototype.hasOwnProperty.call(entry, 'hash');

    if (!hasPrevHash && !hasHash) {
      if (chainStarted) {
        markTampered(
          lineNo,
          'missing_hash_after_chain',
          `第 ${lineNo} 行缺少哈希链字段（哈希链启动后不允许无哈希条目）`
        );
        continue;
      }
      legacyEntries += 1;
      const lastSeg = legacySegments[legacySegments.length - 1];
      if (lastSeg && lastSeg.endLine + 1 === lineNo) {
        lastSeg.endLine = lineNo;
        lastSeg.count += 1;
      } else {
        legacySegments.push({ startLine: lineNo, endLine: lineNo, count: 1 });
      }
      continue;
    }

    if (
      !hasPrevHash ||
      !hasHash ||
      typeof entry.prevHash !== 'string' ||
      typeof entry.hash !== 'string' ||
      !SHA256_HEX_RE.test(entry.prevHash) ||
      !SHA256_HEX_RE.test(entry.hash)
    ) {
      markTampered(
        lineNo,
        'invalid_hash_fields',
        `第 ${lineNo} 行 prevHash/hash 字段缺失或格式非法`
      );
      continue;
    }

    if (entry.prevHash !== expectedPrevHash) {
      markTampered(
        lineNo,
        'prev_hash_mismatch',
        `第 ${lineNo} 行 prevHash 不匹配（可能存在删行、插行或断链）`
      );
      continue;
    }

    const expectedHash = computeLogEntryHash(entry.prevHash, entry);
    if (entry.hash !== expectedHash) {
      markTampered(
        lineNo,
        'hash_mismatch',
        `第 ${lineNo} 行 hash 校验失败（条目内容已被篡改）`
      );
      continue;
    }

    chainStarted = true;
    expectedPrevHash = entry.hash;
    headHash = entry.hash;
    hashedEntries += 1;
  }

  const valid = firstTamperedLine === null;
  return {
    ok: valid,
    valid,
    ...(logFile ? { logFile } : {}),
    total,
    hashedEntries,
    legacyEntries,
    hasLegacy: legacyEntries > 0,
    legacySegments,
    firstTamperedLine,
    tamperReason,
    error,
    headHash,
  };
}

/**
 * 校验磁盘上的 JSONL 动作日志文件防篡改哈希链。
 */
export function verifyLogFile(filePath) {
  const resolved = path.resolve(String(filePath));
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      valid: false,
      logFile: resolved,
      total: 0,
      hashedEntries: 0,
      legacyEntries: 0,
      hasLegacy: false,
      legacySegments: [],
      firstTamperedLine: null,
      tamperReason: 'log_file_not_found',
      error: `日志文件不存在: ${resolved}`,
      headHash: null,
    };
  }
  const content = fs.readFileSync(resolved, 'utf8');
  return verifyLogContent(content, { logFile: resolved });
}

/**
 * 计算规范化 JSON 的 SHA-256 十六进制哈希。
 */
export function sha256CanonicalJson(value) {
  return crypto.createHash('sha256').update(canonicalizeJson(value), 'utf8').digest('hex');
}

/**
 * 计算动作摘要数组的规范化 SHA-256 哈希。
 */
export function computeActionsHash(steps) {
  return sha256CanonicalJson(Array.isArray(steps) ? steps : []);
}

/**
 * 规范化前台窗口绑定信息（hwnd/pid/title/processName）。
 */
export function normalizeBindingWindow(win) {
  if (!win || typeof win !== 'object') return null;
  const hwnd = Number(win.hwnd);
  const pid = Number(win.pid);
  if (!Number.isFinite(hwnd) || !Number.isFinite(pid)) return null;
  return {
    hwnd,
    pid,
    title: String(win.title ?? ''),
    processName: String(win.processName ?? win.process ?? ''),
  };
}

/**
 * 规范化焦点控件绑定信息（name/role/rect，密码/敏感控件名称自动脱敏为空串）。
 */
export function normalizeFocusedControl(ctrl) {
  if (!ctrl || typeof ctrl !== 'object') return null;
  const s = sanitizeControl(ctrl);
  return {
    name: s.name,
    role: s.role,
    rect: {
      x: s.rect.x,
      y: s.rect.y,
      width: s.rect.width,
      height: s.rect.height,
    },
  };
}

/**
 * 计算前台控件快照哈希（name + role + rect 脱敏并稳定排序后的规范化 JSON SHA-256）。
 */
export function computeControlsSnapshotHash(controls) {
  const list = (Array.isArray(controls) ? controls : []).map((ctrl) => {
    const s = sanitizeControl(ctrl);
    return {
      name: s.name,
      role: s.role,
      rect: {
        x: s.rect.x,
        y: s.rect.y,
        width: s.rect.width,
        height: s.rect.height,
      },
    };
  });

  list.sort((a, b) => {
    if (a.rect.y !== b.rect.y) return a.rect.y - b.rect.y;
    if (a.rect.x !== b.rect.x) return a.rect.x - b.rect.x;
    if (a.rect.height !== b.rect.height) return a.rect.height - b.rect.height;
    if (a.rect.width !== b.rect.width) return a.rect.width - b.rect.width;
    if (a.role !== b.role) return a.role.localeCompare(b.role);
    return a.name.localeCompare(b.name);
  });

  return sha256CanonicalJson(list);
}

/**
 * 核对两个矩形是否在像素容差范围内（默认 4px）。
 */
function isRectWithinTolerance(a, b, tolerance = APPROVAL_RECT_TOLERANCE_PX) {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

/**
 * 采集当前前台窗口与控件上下文（不覆盖 lastObservation，不写冗余 observe 日志）。
 */
export function captureForegroundContext({ observer = null, native = null } = {}) {
  if (observer && typeof observer.observe === 'function') {
    try {
      const obs = observer.observe({ window: 'foreground', recordLast: false, log: false });
      const controls = Array.isArray(obs?.controls) ? obs.controls : [];
      return {
        window: normalizeBindingWindow(obs?.window),
        controls,
        focusedControl: normalizeFocusedControl(controls.find((c) => Boolean(c?.focused)) ?? null),
      };
    } catch {
      // 观察失败时回退到 native.getForegroundWindow
    }
  }
  const fg =
    native && typeof native.getForegroundWindow === 'function'
      ? native.getForegroundWindow()
      : null;
  return {
    window: normalizeBindingWindow(fg),
    controls: [],
    focusedControl: null,
  };
}

/**
 * 安全闸状态机：挂起审批、审批绑定、Esc 急停、忙碌让行（含合成宽限）、JSONL 动作日志。
 */
export class SafetyManager {
  constructor({
    native = null,
    observer = null,
    logFile = null,
    logSink = null,
    logger = console,
    indicator = null,
    drawManager = null,
    syntheticGraceMs = 400,
    userIdleThresholdMs = 1500,
    approvalTtlMs = DEFAULT_APPROVAL_TTL_MS,
    nowFn = () => Date.now(),
  } = {}) {
    this.native = native;
    this.observer = observer;
    this.logFile = logFile;
    this.logSink = logSink;
    this.logger = logger;
    this.indicator = indicator;
    this.drawManager = drawManager;
    this.syntheticGraceMs = syntheticGraceMs;
    this.userIdleThresholdMs = userIdleThresholdMs;
    this.approvalTtlMs =
      Number.isFinite(approvalTtlMs) && approvalTtlMs >= 0
        ? Math.floor(approvalTtlMs)
        : DEFAULT_APPROVAL_TTL_MS;
    this.nowFn = nowFn;

    this.stopped = false;
    this.stopReason = null;
    this.pendingApprovals = new Map();
    this.activeBatchAbort = null;
    this.escTimer = null;
    this.hotkeyRegistered = false;
    this.hotkeyId = null;

    // 动作日志防篡改哈希链头：启动时从文件末条恢复，空文件或旧版无哈希日志回退 GENESIS_PREV_HASH
    this.lastLogHash = this.logFile
      ? recoverLogChainHead(this.logFile, { logger: this.logger })
      : GENESIS_PREV_HASH;

    // 合成输入宽限追踪（采用 uint32 tick 避免系统校时干扰）
    this.lastSyntheticStartTick = null;
    this.lastSyntheticEndTick = null;

    // 复用 isUserBusy 注入被控提示层，实现用户输入即时退让（含合成输入宽限）
    this.indicator?.setUserBusyChecker?.(() => this.isUserBusy());
    // 接线托盘状态原因查询与一键禁用/启用动作
    this.indicator?.setStopReasonGetter?.(() => this.getStopReason());
    this.indicator?.setTrayActionHandler?.((action) => {
      if (action === 'disable') {
        return this.stop({ clear: true, reason: STOP_REASONS.TRAY });
      }
      if (action === 'enable') {
        return this.resume({ reason: 'tray_enable' });
      }
      return null;
    });
  }

  _logWarn(msg) {
    try {
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(`[safety] ${msg}`);
      } else if (this.logger && typeof this.logger.error === 'function') {
        this.logger.error(`[safety] ${msg}`);
      }
    } catch {
      // 日志异常不得影响主流程
    }
  }

  setObserver(observer) {
    this.observer = observer;
  }

  setDrawManager(drawManager) {
    this.drawManager = drawManager;
  }

  isStopped() {
    return this.stopped;
  }

  getStopReason() {
    return this.stopped ? this.stopReason : null;
  }

  isEmergencyHotKeyRegistered() {
    return this.hotkeyRegistered;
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
   * 获取最近一条待审批记录的 batchId（供桌面审批卡片直批使用）。
   */
  getLatestPendingBatchId() {
    let latest = null;
    for (const batchId of this.pendingApprovals.keys()) {
      latest = batchId;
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
   * 注册 Ctrl+Alt+Esc 全局急停热键（RegisterHotKey）。
   * 失败时只记日志绝不抛错、不拖垮 daemon，Esc 单键与 /v1/stop 仍正常工作。
   */
  registerEmergencyHotKey({
    id = EMERGENCY_STOP_HOTKEY_ID,
    modifiers = EMERGENCY_STOP_HOTKEY_MODIFIERS,
    vk = EMERGENCY_STOP_HOTKEY_VK,
  } = {}) {
    if (this.hotkeyRegistered) {
      return { ok: true, id: this.hotkeyId, alreadyRegistered: true };
    }
    if (!this.native || typeof this.native.registerHotKey !== 'function') {
      const msg = 'native.registerHotKey 不可用';
      this._logWarn(`全局急停热键 Ctrl+Alt+Esc 注册失败（继续运行）: ${msg}`);
      this.logAction({
        tool: 'hotkey',
        hotkey: 'Ctrl+Alt+Esc',
        result: 'register_failed',
        reason: msg,
      });
      return { ok: false, id, error: msg };
    }
    try {
      const res = this.native.registerHotKey({
        id,
        modifiers,
        vk,
        onTrigger: () => {
          this.stop({ clear: true, reason: STOP_REASONS.HOTKEY });
        },
      });
      if (res === false || (res && typeof res === 'object' && res.ok === false)) {
        const reason =
          (res && typeof res === 'object' && res.error) || 'RegisterHotKey 返回 false';
        this._logWarn(`全局急停热键 Ctrl+Alt+Esc 注册失败（继续运行）: ${reason}`);
        this.logAction({
          tool: 'hotkey',
          hotkey: 'Ctrl+Alt+Esc',
          result: 'register_failed',
          reason: String(reason),
        });
        return { ok: false, id, error: String(reason) };
      }
      this.hotkeyRegistered = true;
      this.hotkeyId = id;
      this.logAction({
        tool: 'hotkey',
        hotkey: 'Ctrl+Alt+Esc',
        result: 'registered',
      });
      return { ok: true, id };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this._logWarn(`全局急停热键 Ctrl+Alt+Esc 注册失败（继续运行）: ${msg}`);
      this.logAction({
        tool: 'hotkey',
        hotkey: 'Ctrl+Alt+Esc',
        result: 'register_failed',
        reason: msg,
      });
      return { ok: false, id, error: msg };
    }
  }

  /**
   * 注销已注册的全局急停热键（幂等、异常只记日志不抛错）。
   */
  unregisterEmergencyHotKey() {
    if (!this.hotkeyRegistered) return false;
    const id = this.hotkeyId;
    this.hotkeyRegistered = false;
    this.hotkeyId = null;
    try {
      this.native?.unregisterHotKey?.(id);
    } catch (err) {
      this._logWarn(
        `注销全局急停热键失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return true;
  }

  /**
   * 检查物理 Esc 急停（若已注册热键先排空一次消息队列以便 Ctrl+Alt+Esc 优先归因）。
   * 按下或自上次检查后曾短按则立即中止当前批、取消挂起审批、置 stopped。
   */
  checkEmergencyStop() {
    if (this.stopped) return true;
    if (this.hotkeyRegistered && this.native && typeof this.native.pumpMessages === 'function') {
      try {
        this.native.pumpMessages();
      } catch {
        // 忽略单次消息泵异常，继续检查物理 Esc
      }
      if (this.stopped) return true;
    }
    const escTriggered =
      this.native && typeof this.native.wasKeyPressed === 'function'
        ? this.native.wasKeyPressed(VK_ESCAPE)
        : this.native && typeof this.native.isKeyDown === 'function'
          ? this.native.isKeyDown(VK_ESCAPE)
          : false;
    if (escTriggered) {
      this.stop({ clear: true, reason: STOP_REASONS.ESC });
      return true;
    }
    return false;
  }

  /**
   * 启动后台 Esc 轮询（同时排空 Win32 消息队列，确保热键与托盘交互低延迟响应）。
   */
  startEscPolling(intervalMs = 50) {
    if (this.escTimer) return;
    this.escTimer = setInterval(() => {
      try {
        if (this.native && typeof this.native.pumpMessages === 'function') {
          this.native.pumpMessages();
        }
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
   * 急停：中止当前执行、取消挂起审批、置 stopped 并记录 stopReason。
   */
  stop({ clear = true, reason = STOP_REASONS.API } = {}) {
    const normalizedReason =
      typeof reason === 'string' && reason.trim() ? reason.trim() : STOP_REASONS.API;
    this.stopped = true;
    this.stopReason = normalizedReason;
    if (this.activeBatchAbort) {
      try {
        this.activeBatchAbort.abort(new Error(normalizedReason));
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
      reason: normalizedReason,
      clearedPending: cleared,
    });
    this.drawManager?.clear?.({ reason: normalizedReason });
    this.indicator?.setState('stopped');
    return { stopped: true, stopReason: normalizedReason, clearedPending: cleared };
  }

  /**
   * 恢复运行（解除 stopped 状态并清空 stopReason）。
   */
  resume({ reason = 'api_resume' } = {}) {
    this.stopped = false;
    this.stopReason = null;
    this.logAction({
      tool: 'resume',
      result: 'resumed',
      reason,
    });
    this.indicator?.setState('idle');
    return { stopped: false };
  }

  /**
   * 创建高风险挂起审批单，并记录审批绑定快照（动作哈希/前台窗口/焦点控件/控件快照哈希/过期时间）。
   */
  createPendingApproval({
    kind,
    goal = '',
    payload,
    steps,
    highRiskSteps,
    binding = null,
    observer = null,
    ttlMs = this.approvalTtlMs,
    controller,
  }) {
    const batchId = `apr_${crypto.randomBytes(8).toString('hex')}`;
    const createdAtMs = this.nowFn();
    const effectiveTtlMs =
      Number.isFinite(ttlMs) && ttlMs >= 0 ? Math.floor(ttlMs) : this.approvalTtlMs;
    const expiresAtMs = createdAtMs + effectiveTtlMs;
    const createdAt = new Date(createdAtMs).toISOString();
    const expiresAt = new Date(expiresAtMs).toISOString();

    const ctx =
      binding ??
      captureForegroundContext({
        observer: observer ?? this.observer,
        native: this.native,
      });
    const windowSnap = normalizeBindingWindow(ctx?.window);
    const controls = Array.isArray(ctx?.controls) ? ctx.controls : [];
    const focusedControl =
      ctx && Object.prototype.hasOwnProperty.call(ctx, 'focusedControl')
        ? normalizeFocusedControl(ctx.focusedControl)
        : normalizeFocusedControl(controls.find((c) => Boolean(c?.focused)) ?? null);
    const actionsHash =
      typeof ctx?.actionsHash === 'string' && ctx.actionsHash
        ? ctx.actionsHash
        : computeActionsHash(steps);
    const controlsHash =
      typeof ctx?.controlsHash === 'string' && ctx.controlsHash
        ? ctx.controlsHash
        : computeControlsSnapshotHash(controls);

    const bindingSnapshot = {
      actionsHash,
      window: windowSnap,
      focusedControl,
      controlsHash,
      createdAt,
      expiresAt,
    };

    const record = {
      batchId,
      kind,
      goal,
      payload,
      steps,
      highRiskSteps,
      createdAt,
      expiresAt,
      createdAtMs,
      expiresAtMs,
      binding: bindingSnapshot,
      ...(controller !== undefined ? { controller } : {}),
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
      binding: bindingSnapshot,
    });
    this.indicator?.setState(
      'approval',
      goal,
      controller !== undefined ? { controller } : undefined
    );
    return {
      batchId,
      goal,
      steps,
      highRiskSteps,
      createdAt,
      expiresAt,
      binding: bindingSnapshot,
    };
  }

  /**
   * 校验待审批记录绑定：未过期、前台窗口 hwnd/pid 一致、焦点控件一致（name+role 相同，rect 容差 4px）。
   */
  validatePendingApproval(
    record,
    { observer = null, currentContext = null, rectTolerancePx = APPROVAL_RECT_TOLERANCE_PX } = {}
  ) {
    if (!record || typeof record !== 'object') {
      return {
        valid: false,
        reason: 'expired',
        error: '审批记录不存在或已失效',
      };
    }

    const nowMs = this.nowFn();
    const expiresAtMs =
      typeof record.expiresAtMs === 'number'
        ? record.expiresAtMs
        : Date.parse(record.expiresAt ?? record.binding?.expiresAt ?? '');
    if (Number.isFinite(expiresAtMs) && nowMs >= expiresAtMs) {
      return {
        valid: false,
        reason: 'expired',
        error: `审批已过期（过期时间 ${record.expiresAt ?? record.binding?.expiresAt ?? ''}），请重新观察并提交审批`,
        actual: { now: new Date(nowMs).toISOString() },
      };
    }

    const current =
      currentContext ??
      captureForegroundContext({
        observer: observer ?? this.observer,
        native: this.native,
      });

    const boundWin = normalizeBindingWindow(record.binding?.window);
    const curWin = normalizeBindingWindow(current?.window);

    if (boundWin || curWin) {
      if (!boundWin || !curWin || curWin.hwnd !== boundWin.hwnd || curWin.pid !== boundWin.pid) {
        const boundDesc = boundWin
          ? `${boundWin.hwnd}:${boundWin.pid} (${boundWin.processName || boundWin.title || 'unknown'})`
          : 'none';
        const curDesc = curWin
          ? `${curWin.hwnd}:${curWin.pid} (${curWin.processName || curWin.title || 'unknown'})`
          : 'none';
        return {
          valid: false,
          reason: 'window_changed',
          error: `前台窗口已变化（绑定 ${boundDesc}，当前 ${curDesc}），审批已作废，请重新提交审批`,
          actual: { window: curWin },
        };
      }
    }

    const boundFocus = normalizeFocusedControl(record.binding?.focusedControl);
    const curControls = Array.isArray(current?.controls) ? current.controls : [];
    const curFocus =
      current && Object.prototype.hasOwnProperty.call(current, 'focusedControl')
        ? normalizeFocusedControl(current.focusedControl)
        : normalizeFocusedControl(curControls.find((c) => Boolean(c?.focused)) ?? null);

    if (boundFocus || curFocus) {
      const sameFocus =
        Boolean(boundFocus) &&
        Boolean(curFocus) &&
        boundFocus.name === curFocus.name &&
        boundFocus.role === curFocus.role &&
        isRectWithinTolerance(boundFocus.rect, curFocus.rect, rectTolerancePx);
      if (!sameFocus) {
        const boundDesc = boundFocus
          ? `${boundFocus.role} "${boundFocus.name}" (${boundFocus.rect.x},${boundFocus.rect.y},${boundFocus.rect.width}x${boundFocus.rect.height})`
          : 'none';
        const curDesc = curFocus
          ? `${curFocus.role} "${curFocus.name}" (${curFocus.rect.x},${curFocus.rect.y},${curFocus.rect.width}x${curFocus.rect.height})`
          : 'none';
        return {
          valid: false,
          reason: 'focus_changed',
          error: `焦点控件已变化（绑定 ${boundDesc}，当前 ${curDesc}），审批已作废，请重新提交审批`,
          actual: {
            window: curWin,
            focusedControl: curFocus,
          },
        };
      }
    }

    return {
      valid: true,
      actual: {
        window: curWin,
        focusedControl: curFocus,
      },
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
   * 获取当前动作日志哈希链头。
   */
  getLogChainHead() {
    return this.lastLogHash;
  }

  /**
   * 校验当前动作日志文件的防篡改哈希链。
   */
  verifyLog() {
    if (!this.logFile) {
      return {
        ok: false,
        valid: false,
        total: 0,
        hashedEntries: 0,
        legacyEntries: 0,
        hasLegacy: false,
        legacySegments: [],
        firstTamperedLine: null,
        tamperReason: 'log_file_not_configured',
        error: '未配置动作日志文件',
        headHash: null,
      };
    }
    return verifyLogFile(this.logFile);
  }

  /**
   * 追加一条脱敏并带防篡改哈希链（prevHash/hash）的 JSONL 动作日志。
   */
  logAction(entry) {
    const sanitized = stripSecretsForLog({
      ts: new Date(this.nowFn()).toISOString(),
      ...entry,
    });
    delete sanitized.prevHash;
    delete sanitized.hash;

    const prevHash = this.lastLogHash ?? GENESIS_PREV_HASH;
    const hash = computeLogEntryHash(prevHash, sanitized);
    const chained = {
      ...sanitized,
      prevHash,
      hash,
    };

    if (typeof this.logSink === 'function') {
      this.lastLogHash = hash;
      this.logSink(chained);
      return chained;
    }
    if (!this.logFile) {
      this.lastLogHash = hash;
      return chained;
    }
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      fs.appendFileSync(this.logFile, `${JSON.stringify(chained)}\n`, 'utf8');
      this.lastLogHash = hash;
    } catch {
      // 日志写失败不崩溃主流程
    }
    return chained;
  }
}
