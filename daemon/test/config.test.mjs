import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertAllowedBindAddress,
  detectTailscaleAddress,
  isAllowedBindAddress,
  loadConfig,
  loadOrCreateToken,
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

test('loadOrCreateToken 首次生成并持久化，再次读取保持不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-token-'));
  try {
    const tokenFile = path.join(dir, 'token.txt');
    const first = loadOrCreateToken(tokenFile);
    assert.equal(first.created, true);
    assert.equal(first.token.length, 64);

    const second = loadOrCreateToken(tokenFile);
    assert.equal(second.created, false);
    assert.equal(second.token, first.token);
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
