import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_ID } from './build.mjs';
import { loadConfig, loadOrCreateToken } from './config.mjs';
import { createNative } from './native.mjs';
import { createUiaProvider } from './uia.mjs';
import { createCapturer } from './capture.mjs';
import { SafetyManager } from './safety.mjs';
import { createObserver } from './observe.mjs';
import { createInjector } from './inject.mjs';
import { createActRunner } from './act.mjs';
import { createWindowManager } from './window.mjs';
import { createIndicator } from './indicator.mjs';
import { createDrawManager } from './draw.mjs';
import { createDaemonServer, listenDaemonServer } from './server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DAEMON_DIR = path.resolve(__dirname, '..');

/**
 * 单实例守卫监听包装：捕获 listen 错误，EADDRINUSE 时明确报错、释放资源并以非零码退出，绝不与旧进程共存应答。
 */
export async function listenWithSingleInstanceGuard(
  server,
  {
    bind,
    port,
    logger = console,
    cleanup = () => {},
    exit = (code) => process.exit(code),
  }
) {
  try {
    return await listenDaemonServer(server, { bind, port });
  } catch (err) {
    try {
      cleanup();
    } catch {
      // 忽略清理异常，优先确保退出
    }
    if (err?.code === 'EADDRINUSE') {
      logger.error(
        `[desktop-hand] 单实例守卫触发 (EADDRINUSE)：${bind}:${port} 已被占用，疑似已有旧 daemon 进程运行。拒绝与旧进程共存应答，请先结束旧进程后再启动。`
      );
      exit(1);
      return null;
    }
    logger.error(
      `[desktop-hand] HTTP 监听失败 (${bind}:${port}, ${err?.code ?? 'UNKNOWN'}): ${err instanceof Error ? err.message : String(err)}`
    );
    exit(1);
    return null;
  }
}

async function main() {
  // 1. 读取并严格校验配置（bind 只许 100.64.0.0/10 或 127.0.0.1）
  const config = loadConfig({ daemonDir: DAEMON_DIR });
  const { token, created, tokenFile } = loadOrCreateToken(config.tokenFile);

  // 2. 初始化原生层、设置 DPI 感知、检测自身权限级别并启动被控提示（系统托盘常驻）
  const native = createNative();
  const dpi = native.setDpiAware();
  let elevated = false;
  try {
    elevated = Boolean(native.isCurrentProcessElevated?.());
  } catch (err) {
    console.warn(
      `[desktop-hand] 权限级别检测失败，按非管理员继续: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const indicator = createIndicator({
    native,
    indicatorIdleTimeoutMs: config.indicatorIdleTimeoutMs,
  });

  // 3. 组装各层模块
  const safety = new SafetyManager({
    native,
    logFile: config.logFile,
    indicator,
    approvalTtlMs: config.approvalTtlMs,
  });
  const uia = createUiaProvider();
  const capture = createCapturer({ native });
  const observer = createObserver({
    native,
    uia,
    capture,
    safety,
    sensitivePatterns: config.sensitivePatterns,
  });
  const injector = createInjector({ native, safety });
  const actRunner = createActRunner({
    observer,
    injector,
    safety,
    native,
    indicator,
    appAllowlist: config.appAllowlist,
  });
  const windowManager = createWindowManager({
    native,
    safety,
    observer,
    appAllowlist: config.appAllowlist,
  });
  const drawManager = createDrawManager({
    native,
    indicator,
    safety,
    savesDir: config.savesDir,
  });

  // 4. 启动 HTTP 服务与 Esc 急停轮询
  const server = createDaemonServer({
    token,
    tokenFile,
    elevated,
    version: config.version,
    build: BUILD_ID,
    safety,
    observer,
    actRunner,
    windowManager,
    drawManager,
    indicator,
    native,
  });

  const cleanupResources = () => {
    safety.unregisterEmergencyHotKey();
    safety.stopEscPolling();
    drawManager.dispose();
    indicator.dispose();
    try {
      server.close();
    } catch {
      // ignore
    }
  };

  const addr = await listenWithSingleInstanceGuard(server, {
    bind: config.bind,
    port: config.port,
    cleanup: cleanupResources,
  });
  if (!addr) return;

  server.on('error', (err) => {
    console.error(
      `[desktop-hand] HTTP 服务异常 (${err?.code ?? 'UNKNOWN'}): ${err instanceof Error ? err.message : String(err)}`
    );
    if (err?.code === 'EADDRINUSE') {
      cleanupResources();
      process.exit(1);
    }
  });
  safety.startEscPolling(50);
  const hotkeyRes = safety.registerEmergencyHotKey();

  // 控制台仅打印一次配对信息；token 绝不写入日志文件
  console.log(`[desktop-hand] daemon v${config.version} (build: ${BUILD_ID}) 已启动 (DPI: ${dpi.mode})`);
  console.log(`[desktop-hand] 监听地址: http://${addr.address}:${addr.port}`);
  console.log(`[desktop-hand] Token 文件: ${tokenFile} (${created ? '首次生成' : '已加载'})`);
  console.log(`[desktop-hand] 配对 Token: ${token}`);
  console.log(`[desktop-hand] 动作日志: ${config.logFile}`);
  console.log(`[desktop-hand] 标注保存目录: ${config.savesDir}`);
  console.log(`[desktop-hand] 被控提示空闲保持: ${config.indicatorIdleTimeoutMs}ms`);
  if (hotkeyRes.ok) {
    console.log('[desktop-hand] 全局急停热键: Ctrl+Alt+Esc（与 Esc 单键、托盘禁用、/v1/stop 并列）');
  } else {
    console.warn(
      `[desktop-hand] 全局急停热键 Ctrl+Alt+Esc 注册失败（${hotkeyRes.error}），Esc 单键、托盘禁用与 /v1/stop 仍正常可用`
    );
  }
  if (config.sensitivePatterns.length > 0) {
    console.log(`[desktop-hand] 追加敏感窗口规则数: ${config.sensitivePatterns.length}`);
  }
  if (config.appAllowlist.length > 0) {
    console.log(`[desktop-hand] 应用 allowlist: ${config.appAllowlist.join(', ')}`);
  }
  if (elevated) {
    console.warn(
      '[desktop-hand] 警告: daemon 正以管理员权限运行（elevated=true），建议改用普通用户权限启动以收窄权限边界'
    );
  }

  const openFolderInExplorer = (dirPath) => {
    try {
      const targetDir = path.resolve(dirPath);
      fs.mkdirSync(targetDir, { recursive: true });
      if (process.platform === 'win32') {
        const child = spawn('explorer.exe', [targetDir], { detached: true, stdio: 'ignore' });
        child.unref();
      }
    } catch (err) {
      console.warn(
        `[desktop-hand] 打开目录失败 (${dirPath}): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const shutdown = (signal) => {
    console.log(`[desktop-hand] 收到 ${signal}，正在关闭...`);
    safety.unregisterEmergencyHotKey();
    safety.stopEscPolling();
    drawManager.dispose();
    indicator.dispose();
    server.close(() => {
      process.exit(0);
    });
  };

  indicator.setTrayOpsActionHandler((action) => {
    if (action === 'open_saves') {
      openFolderInExplorer(config.savesDir);
    } else if (action === 'open_logs') {
      openFolderInExplorer(path.dirname(config.logFile));
    } else if (action === 'quit') {
      shutdown('TRAY_QUIT');
    }
  });

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('exit', () => {
    safety.unregisterEmergencyHotKey();
    drawManager.dispose();
    indicator.dispose();
  });
}

function isMainEntrypoint() {
  if (typeof process.argv[1] !== 'string' || !process.argv[1]) return false;
  let entryPath;
  let selfPath;
  try {
    entryPath = fs.realpathSync(process.argv[1]);
  } catch {
    entryPath = path.resolve(process.argv[1]);
  }
  try {
    selfPath = fs.realpathSync(__filename);
  } catch {
    selfPath = path.resolve(__filename);
  }
  if (process.platform === 'win32') {
    return entryPath.toLowerCase() === selfPath.toLowerCase();
  }
  return entryPath === selfPath;
}

if (isMainEntrypoint()) {
  main().catch((err) => {
    console.error(`[desktop-hand] 启动失败: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
