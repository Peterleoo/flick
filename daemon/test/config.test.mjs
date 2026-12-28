import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertAllowedBindAddress,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_INDICATOR_IDLE_TIMEOUT_MS,
  detectTailscaleAddress,
  isAllowedBindAddress,
  isProcessAllowed,
  loadConfig,
  loadOrCreateToken,
  parseAppAllowlist,
  parseSensitivePatterns,
  rotateToken,
} from '../src/config.mjs';
import { createNative } from '../src/native.mjs';
import { createUiaProvider } from '../src/uia.mjs';
import { createInjector } from '../src/inject.mjs';
import { createCapturer } from '../src/capture.mjs';

test('bind 地址校验：仅允许 100.64.0.0/10 与 127.0.0.1，拒绝 0.0.0.0 与公网地址', () => {
  // 允许
  assert.equal(isAllowedBindAddress('127.0.0.1'), true);
  assert.equal(isAllowedBindAddress('100.64.0.1'), true);
  assert.equal(isAllowedBindAddress('100.64.1.2'), true);
  assert.equal(isAllowedBindAddress('100.127.255.254'), true);

  // 拒绝
  for (const bad of [
    '0.0.0.0',
    '100.63.255.255',
    '100.128.0.1',
    '192.168.1.10',
    '10.0.0.1',
    '8.8.8.8',
    '1.1.1.1',
    '::',
    '::1',
    'localhost',
    '',
    '100.64.0.01',
  ]) {
    assert.equal(isAllowedBindAddress(bad), false, `应拒绝 ${bad}`);
    assert.throws(() => assertAllowedBindAddress(bad), /拒绝绑定非法地址/);
  }
});

test('loadConfig 自动探测 Tailscale 地址并在缺失或非法 bind 时报错', () => {
  const fakeIfaces = {
    eth0: [{ address: '192.168.1.5', family: 'IPv4', internal: false }],
    tailscale0: [{ address: '100.64.1.2', family: 'IPv4', internal: false }],
  };
  assert.equal(detectTailscaleAddress(fakeIfaces), '100.64.1.2');

  const cfg = loadConfig({ env: {}, argv: [], networkInterfaces: fakeIfaces });
  assert.equal(cfg.bind, '100.64.1.2');
  assert.equal(cfg.port, 17890);
  assert.equal(cfg.indicatorIdleTimeoutMs, DEFAULT_INDICATOR_IDLE_TIMEOUT_MS);

  // 拒绝 0.0.0.0
  assert.throws(
    () => loadConfig({ env: { DESKTOP_HAND_BIND: '0.0.0.0' }, argv: [] }),
    /拒绝绑定非法地址/
  );

  // 无 Tailscale 网卡时报错
  assert.throws(
    () => loadConfig({ env: {}, argv: [], networkInterfaces: { eth0: fakeIfaces.eth0 } }),
    /未检测到 Tailscale/
  );
});

test('loadConfig 支持 DESKTOP_HAND_INDICATOR_IDLE_TIMEOUT_MS 与 --indicator-idle-timeout-ms 并校验非法值', () => {
  const baseEnv = { DESKTOP_HAND_BIND: '127.0.0.1' };

  // 默认值 30000ms
  const defCfg = loadConfig({ env: baseEnv, argv: [] });
  assert.equal(defCfg.indicatorIdleTimeoutMs, 30000);

  // 环境变量生效
  const envCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_INDICATOR_IDLE_TIMEOUT_MS: '45000' },
    argv: [],
  });
  assert.equal(envCfg.indicatorIdleTimeoutMs, 45000);

  // CLI 参数优先于环境变量，且向下取整
  const cliCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_INDICATOR_IDLE_TIMEOUT_MS: '45000' },
    argv: ['--indicator-idle-timeout-ms', '1234.9'],
  });
  assert.equal(cliCfg.indicatorIdleTimeoutMs, 1234);

  // 允许 0（关闭 idle-keep 保持）
  const zeroCfg = loadConfig({
    env: baseEnv,
    argv: ['--indicator-idle-timeout-ms', '0'],
  });
  assert.equal(zeroCfg.indicatorIdleTimeoutMs, 0);

  // 拒绝负数、非数字、空串与空白串
  for (const bad of ['-1', 'abc', 'Infinity', '', '   ']) {
    assert.throws(
      () =>
        loadConfig({
          env: { ...baseEnv, DESKTOP_HAND_INDICATOR_IDLE_TIMEOUT_MS: bad },
          argv: [],
        }),
      /非法 indicatorIdleTimeoutMs 配置/,
      `应拒绝非法值 ${JSON.stringify(bad)}`
    );
  }
});

test('loadConfig 支持 DESKTOP_HAND_APPROVAL_TTL_MS 与 --approval-ttl-ms 并校验非法值', () => {
  const baseEnv = { DESKTOP_HAND_BIND: '127.0.0.1' };

  // 默认 120000ms
  const defCfg = loadConfig({ env: baseEnv, argv: [] });
  assert.equal(defCfg.approvalTtlMs, DEFAULT_APPROVAL_TTL_MS);
  assert.equal(defCfg.approvalTtlMs, 120_000);

  // 环境变量生效
  const envCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_APPROVAL_TTL_MS: '60000' },
    argv: [],
  });
  assert.equal(envCfg.approvalTtlMs, 60_000);

  // CLI 参数优先于环境变量
  const cliCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_APPROVAL_TTL_MS: '60000' },
    argv: ['--approval-ttl-ms', '45000.8'],
  });
  assert.equal(cliCfg.approvalTtlMs, 45_000);

  // 拒绝 0、负数、非数字、空串与空白串
  for (const bad of ['0', '-10', 'abc', 'Infinity', '', '   ']) {
    assert.throws(
      () =>
        loadConfig({
          env: { ...baseEnv, DESKTOP_HAND_APPROVAL_TTL_MS: bad },
          argv: [],
        }),
      /非法 approvalTtlMs 配置/,
      `应拒绝非法值 ${JSON.stringify(bad)}`
    );
  }
});

test('loadConfig 支持 DESKTOP_HAND_SENSITIVE_PATTERNS 与 --sensitive-patterns 并校验非法值', () => {
  const baseEnv = { DESKTOP_HAND_BIND: '127.0.0.1' };

  // 默认空数组
  const defCfg = loadConfig({ env: baseEnv, argv: [] });
  assert.deepEqual(defCfg.sensitivePatterns, []);

  // 环境变量逗号分隔并去重去空白
  const envCsv = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_SENSITIVE_PATTERNS: ' 公司财务 , MyVault , 公司财务 , ' },
    argv: [],
  });
  assert.deepEqual(envCsv.sensitivePatterns, ['公司财务', 'MyVault']);

  // 环境变量 JSON 数组格式
  const envJson = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_SENSITIVE_PATTERNS: '["SecretERP","薪资单"]' },
    argv: [],
  });
  assert.deepEqual(envJson.sensitivePatterns, ['SecretERP', '薪资单']);

  // CLI 参数优先于环境变量，支持重复传参和逗号分隔
  const cliCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_SENSITIVE_PATTERNS: 'FromEnv' },
    argv: ['--sensitive-patterns', 'Alpha,Beta', '--sensitive-patterns', 'Gamma'],
  });
  assert.deepEqual(cliCfg.sensitivePatterns, ['Alpha', 'Beta', 'Gamma']);

  // 非法 JSON / 非字符串元素报错
  for (const bad of ['[invalid-json', '[123]', '{"a":1}']) {
    if (bad.startsWith('[')) {
      assert.throws(
        () =>
          loadConfig({
            env: { ...baseEnv, DESKTOP_HAND_SENSITIVE_PATTERNS: bad },
            argv: [],
          }),
        /非法 sensitivePatterns 配置/
      );
    }
  }
  assert.throws(() => parseSensitivePatterns(123), /非法 sensitivePatterns 配置/);
  assert.throws(() => parseSensitivePatterns(['ok', 42]), /非法 sensitivePatterns 配置/);
});

test('loadConfig 支持 DESKTOP_HAND_APP_ALLOWLIST 与 --app-allowlist 及 isProcessAllowed 校验', () => {
  const baseEnv = { DESKTOP_HAND_BIND: '127.0.0.1' };

  // 默认空清单（不限制）
  const defCfg = loadConfig({ env: baseEnv, argv: [] });
  assert.deepEqual(defCfg.appAllowlist, []);
  assert.equal(isProcessAllowed('anything.exe', defCfg.appAllowlist), true);
  assert.equal(isProcessAllowed('', defCfg.appAllowlist), true);

  // 环境变量逗号分隔，自动去空白与大小写/.exe 去重
  const envCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_APP_ALLOWLIST: ' notepad.exe , Code , NOTEPAD , , WeChat.exe ' },
    argv: [],
  });
  assert.deepEqual(envCfg.appAllowlist, ['notepad.exe', 'Code', 'WeChat.exe']);

  // CLI 优先于环境变量，支持重复传参
  const cliCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_APP_ALLOWLIST: 'fromEnv.exe' },
    argv: ['--app-allowlist', 'chrome.exe,Edge', '--app-allowlist', 'notepad'],
  });
  assert.deepEqual(cliCfg.appAllowlist, ['chrome.exe', 'Edge', 'notepad']);

  // isProcessAllowed 大小写不敏感且容忍 .exe 后缀差异；非空清单拒绝空进程名
  assert.equal(isProcessAllowed('CHROME.EXE', cliCfg.appAllowlist), true);
  assert.equal(isProcessAllowed('chrome', cliCfg.appAllowlist), true);
  assert.equal(isProcessAllowed('edge.exe', cliCfg.appAllowlist), true);
  assert.equal(isProcessAllowed('notepad.exe', cliCfg.appAllowlist), true);
  assert.equal(isProcessAllowed('powershell.exe', cliCfg.appAllowlist), false);
  assert.equal(isProcessAllowed('', cliCfg.appAllowlist), false);

  // 非法类型报错
  assert.throws(() => parseAppAllowlist(123), /非法 appAllowlist 配置/);
  assert.throws(() => parseAppAllowlist(['ok', 42]), /非法 appAllowlist 配置/);
});

test('loadConfig 支持 DESKTOP_HAND_SAVES_DIR 与 --saves-dir（默认相对 daemonDir/../saves）', () => {
  const baseEnv = { DESKTOP_HAND_BIND: '127.0.0.1' };
  const fakeDaemonDir = path.resolve(os.tmpdir(), 'flick-test-root', 'daemon');

  const defCfg = loadConfig({ env: baseEnv, argv: [], daemonDir: fakeDaemonDir });
  assert.equal(defCfg.savesDir, path.resolve(fakeDaemonDir, '..', 'saves'));

  const envDir = path.resolve(os.tmpdir(), 'flick-env-saves');
  const envCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_SAVES_DIR: envDir },
    argv: [],
    daemonDir: fakeDaemonDir,
  });
  assert.equal(envCfg.savesDir, envDir);

  const cliDir = path.resolve(os.tmpdir(), 'flick-cli-saves');
  const cliCfg = loadConfig({
    env: { ...baseEnv, DESKTOP_HAND_SAVES_DIR: envDir },
    argv: ['--saves-dir', cliDir],
    daemonDir: fakeDaemonDir,
  });
  assert.equal(cliCfg.savesDir, cliDir);
});

test('loadOrCreateToken 首次生成并持久化，再次读取保持不变；rotateToken 轮换并保留权限', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-token-'));
  try {
    const tokenFile = path.join(dir, 'token.txt');
    const first = loadOrCreateToken(tokenFile);
    assert.equal(first.created, true);
    assert.equal(first.token.length, 64);

    const second = loadOrCreateToken(tokenFile);
    assert.equal(second.created, false);
    assert.equal(second.token, first.token);

    if (process.platform !== 'win32') {
      fs.chmodSync(tokenFile, 0o600);
    }
    const rotated = rotateToken(tokenFile);
    assert.equal(rotated.token.length, 64);
    assert.notEqual(rotated.token, first.token);
    assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), rotated.token);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('非 win32 上 import native/uia/inject/capture 不报错，真正调用时才抛错', async () => {
  if (process.platform === 'win32') return;
  const native = createNative();
  const uia = createUiaProvider();
  const injector = createInjector();
  const capturer = createCapturer();

  assert.throws(() => native.getTickCount(), /仅支持 win32/);
  assert.throws(() => uia.snapshot(1234), /仅支持 win32/);
  assert.throws(() => capturer.captureRegion({ x: 0, y: 0, width: 10, height: 10 }), /仅支持 win32/);
  await assert.rejects(() => injector.move(10, 10), /仅支持 win32/);
});
