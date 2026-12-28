import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_APPROVAL_TTL_MS } from './safety.mjs';

export const DEFAULT_PORT = 17890;
export const DEFAULT_INDICATOR_IDLE_TIMEOUT_MS = 30000;
export { DEFAULT_APPROVAL_TTL_MS };
export const DAEMON_VERSION = '0.1.0';

/**
 * 解析严格 IPv4 字符串，返回 4 段整数数组；非法返回 null。
 */
export function parseIpv4(host) {
  if (typeof host !== 'string') return null;
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

/**
 * 判断地址是否属于 Tailscale CGNAT 段（100.64.0.0/10）。
 */
export function isTailscaleIpv4(host) {
  const octets = parseIpv4(host);
  if (!octets) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

/**
 * 安全红线：仅允许绑定 100.64.0.0/10（Tailscale）或 127.0.0.1（本机调试）。
 * 拒绝 0.0.0.0、公网地址、其他私网地址及非 IPv4。
 */
export function isAllowedBindAddress(host) {
  if (host === '127.0.0.1') return true;
  return isTailscaleIpv4(host);
}

/**
 * 断言 bind 地址合法，不合法直接抛错。
 */
export function assertAllowedBindAddress(host) {
  if (!isAllowedBindAddress(host)) {
    throw new Error(
      `拒绝绑定非法地址 "${String(host)}"：仅允许 Tailscale 100.64.0.0/10 段或 127.0.0.1`
    );
  }
  return host;
}

/**
 * 自动从网卡列表中探测本机 100.64.0.0/10 的 Tailscale IPv4 地址。
 */
export function detectTailscaleAddress(interfaces = os.networkInterfaces()) {
  if (!interfaces || typeof interfaces !== 'object') return null;
  for (const addrs of Object.values(interfaces)) {
    if (!Array.isArray(addrs)) continue;
    for (const info of addrs) {
      if (!info || info.internal) continue;
      if (info.family === 'IPv4' || info.family === 4) {
        if (isTailscaleIpv4(info.address)) {
          return info.address;
        }
      }
    }
  }
  return null;
}

/**
 * 解析命令行参数（--bind / --port / --token-file / --log-file / --indicator-idle-timeout-ms / --approval-ttl-ms / --sensitive-patterns / --app-allowlist）。
 */
function parseArgs(argv = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--bind' && i + 1 < argv.length) {
      out.bind = argv[++i];
    } else if (arg === '--port' && i + 1 < argv.length) {
      out.port = argv[++i];
    } else if (arg === '--token-file' && i + 1 < argv.length) {
      out.tokenFile = argv[++i];
    } else if (arg === '--log-file' && i + 1 < argv.length) {
      out.logFile = argv[++i];
    } else if (arg === '--saves-dir' && i + 1 < argv.length) {
      out.savesDir = argv[++i];
    } else if (arg === '--indicator-idle-timeout-ms' && i + 1 < argv.length) {
      out.indicatorIdleTimeoutMs = argv[++i];
    } else if (arg === '--approval-ttl-ms' && i + 1 < argv.length) {
      out.approvalTtlMs = argv[++i];
    } else if (arg === '--sensitive-patterns' && i + 1 < argv.length) {
      if (!out.sensitivePatterns) out.sensitivePatterns = [];
      out.sensitivePatterns.push(argv[++i]);
    } else if (arg === '--app-allowlist' && i + 1 < argv.length) {
      if (!out.appAllowlist) out.appAllowlist = [];
      out.appAllowlist.push(argv[++i]);
    }
  }
  return out;
}

/**
 * 解析追加的敏感窗口匹配规则清单（支持逗号分隔字符串、JSON 字符串数组或字符串数组）。
 */
export function parseSensitivePatterns(raw) {
  if (raw === undefined || raw === null) return [];

  const items = [];
  const collectString = (value) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error(`非法 sensitivePatterns 配置: ${String(value)}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`非法 sensitivePatterns 配置: ${String(value)}`);
      }
      for (const entry of parsed) {
        if (typeof entry !== 'string') {
          throw new Error(`非法 sensitivePatterns 配置: 数组元素必须为字符串`);
        }
        const cleaned = entry.trim();
        if (cleaned) items.push(cleaned);
      }
      return;
    }
    for (const part of trimmed.split(',')) {
      const cleaned = part.trim();
      if (cleaned) items.push(cleaned);
    }
  };

  if (typeof raw === 'string') {
    collectString(raw);
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') {
        throw new Error(`非法 sensitivePatterns 配置: 元素必须为字符串`);
      }
      collectString(entry);
    }
  } else {
    throw new Error(`非法 sensitivePatterns 配置: ${String(raw)}`);
  }

  return Array.from(new Set(items));
}

/**
 * 规范化进程名用于比较：去首尾空白、转小写、容忍 .exe 后缀差异。
 */
export function normalizeProcessName(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, '');
}

/**
 * 解析应用 allowlist（进程名清单，空数组表示不限制；支持逗号分隔字符串、JSON 字符串数组或字符串数组）。
 */
export function parseAppAllowlist(raw) {
  if (raw === undefined || raw === null) return [];

  const items = [];
  const seen = new Set();
  const pushEntry = (entry) => {
    const cleaned = entry.trim();
    if (!cleaned) return;
    const norm = normalizeProcessName(cleaned);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    items.push(cleaned);
  };

  const collectString = (value) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error(`非法 appAllowlist 配置: ${String(value)}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`非法 appAllowlist 配置: ${String(value)}`);
      }
      for (const entry of parsed) {
        if (typeof entry !== 'string') {
          throw new Error(`非法 appAllowlist 配置: 数组元素必须为字符串`);
        }
        pushEntry(entry);
      }
      return;
    }
    for (const part of trimmed.split(',')) {
      pushEntry(part);
    }
  };

  if (typeof raw === 'string') {
    collectString(raw);
  } else if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') {
        throw new Error(`非法 appAllowlist 配置: 元素必须为字符串`);
      }
      collectString(entry);
    }
  } else {
    throw new Error(`非法 appAllowlist 配置: ${String(raw)}`);
  }

  return items;
}

/**
 * 判断目标进程是否被 appAllowlist 允许。
 * allowlist 为空时返回 true（默认不限制）；非空时大小写不敏感匹配进程名（容忍 .exe 后缀差异），空进程名拒绝。
 */
export function isProcessAllowed(processName, appAllowlist) {
  if (!Array.isArray(appAllowlist) || appAllowlist.length === 0) {
    return true;
  }
  const target = normalizeProcessName(processName);
  if (!target) return false;
  return appAllowlist.some((entry) => normalizeProcessName(entry) === target);
}

/**
 * 在 Windows 上尽力而为收紧 token 文件 ACL，仅当前用户可读写。
 */
function tightenTokenAcl(tokenFile) {
  if (process.platform !== 'win32') return;
  try {
    const user = process.env.USERNAME || os.userInfo().username;
    if (!user) return;
    execFileSync(
      'icacls',
      [tokenFile, '/inheritance:r', '/grant:r', `${user}:(R,W)`],
      { stdio: 'ignore' }
    );
  } catch {
    // 尽力而为，不阻塞启动
  }
}

/**
 * 读取或首次生成 Bearer token，写入 tokenFile。token 不进日志。
 */
export function loadOrCreateToken(tokenFile) {
  const resolved = path.resolve(tokenFile);
  if (fs.existsSync(resolved)) {
    const existing = fs.readFileSync(resolved, 'utf8').trim();
    if (existing.length >= 16) {
      return { token: existing, created: false, tokenFile: resolved };
    }
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(resolved, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  tightenTokenAcl(resolved);
  return { token, created: true, tokenFile: resolved };
}

/**
 * 生成新 Bearer token 并原地覆盖写入 tokenFile（保留已有文件 ACL，非 Windows 同时确保 0600 权限）。
 * token 不进日志。
 */
export function rotateToken(tokenFile) {
  const resolved = path.resolve(tokenFile);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const existed = fs.existsSync(resolved);
  const token = crypto.randomBytes(32).toString('hex');
  // 原地覆盖写入，保留已有文件的 NTFS ACL / POSIX 权限位
  fs.writeFileSync(resolved, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  if (!existed) {
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(resolved, 0o600);
      } catch {
        // 尽力而为
      }
    } else {
      tightenTokenAcl(resolved);
    }
  }
  return { token, tokenFile: resolved };
}

/**
 * 加载并校验 daemon 运行配置。
 */
export function loadConfig({
  env = process.env,
  argv = process.argv.slice(2),
  daemonDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  networkInterfaces,
} = {}) {
  const cli = parseArgs(argv);
  const rawBind = cli.bind ?? env.DESKTOP_HAND_BIND;
  let bind = rawBind;
  if (!bind) {
    bind = detectTailscaleAddress(networkInterfaces);
    if (!bind) {
      throw new Error(
        '未检测到 Tailscale (100.64.0.0/10) 本机地址，请先启动 Tailscale 或通过 DESKTOP_HAND_BIND/--bind 指定允许的地址'
      );
    }
  }
  assertAllowedBindAddress(bind);

  const rawPort = cli.port ?? env.DESKTOP_HAND_PORT ?? DEFAULT_PORT;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`非法端口配置: ${String(rawPort)}`);
  }

  const tokenFile = path.resolve(
    cli.tokenFile ?? env.DESKTOP_HAND_TOKEN_FILE ?? path.join(daemonDir, 'token.txt')
  );
  const logFile = path.resolve(
    cli.logFile ?? env.DESKTOP_HAND_LOG_FILE ?? path.join(daemonDir, 'actions.jsonl')
  );
  const savesDir = path.resolve(
    cli.savesDir ?? env.DESKTOP_HAND_SAVES_DIR ?? path.resolve(daemonDir, '..', 'saves')
  );

  const rawIdleTimeout =
    cli.indicatorIdleTimeoutMs ??
    env.DESKTOP_HAND_INDICATOR_IDLE_TIMEOUT_MS ??
    DEFAULT_INDICATOR_IDLE_TIMEOUT_MS;
  const isBlankIdleTimeout =
    typeof rawIdleTimeout === 'string' && rawIdleTimeout.trim() === '';
  const indicatorIdleTimeoutMs = Number(rawIdleTimeout);
  if (
    isBlankIdleTimeout ||
    typeof rawIdleTimeout === 'boolean' ||
    !Number.isFinite(indicatorIdleTimeoutMs) ||
    indicatorIdleTimeoutMs < 0
  ) {
    throw new Error(`非法 indicatorIdleTimeoutMs 配置: ${String(rawIdleTimeout)}`);
  }

  const rawApprovalTtl =
    cli.approvalTtlMs ??
    env.DESKTOP_HAND_APPROVAL_TTL_MS ??
    DEFAULT_APPROVAL_TTL_MS;
  const isBlankApprovalTtl =
    typeof rawApprovalTtl === 'string' && rawApprovalTtl.trim() === '';
  const approvalTtlMs = Number(rawApprovalTtl);
  if (
    isBlankApprovalTtl ||
    typeof rawApprovalTtl === 'boolean' ||
    !Number.isFinite(approvalTtlMs) ||
    approvalTtlMs <= 0
  ) {
    throw new Error(`非法 approvalTtlMs 配置: ${String(rawApprovalTtl)}`);
  }

  const rawSensitivePatterns =
    cli.sensitivePatterns ?? env.DESKTOP_HAND_SENSITIVE_PATTERNS;
  const sensitivePatterns = parseSensitivePatterns(rawSensitivePatterns);

  const rawAppAllowlist = cli.appAllowlist ?? env.DESKTOP_HAND_APP_ALLOWLIST;
  const appAllowlist = parseAppAllowlist(rawAppAllowlist);

  return {
    version: DAEMON_VERSION,
    bind,
    port,
    tokenFile,
    logFile,
    savesDir,
    indicatorIdleTimeoutMs: Math.floor(indicatorIdleTimeoutMs),
    approvalTtlMs: Math.floor(approvalTtlMs),
    sensitivePatterns,
    appAllowlist,
  };
}
