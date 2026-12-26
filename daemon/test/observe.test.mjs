import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { computeControlDiff, createObserver, sortAndAssignIds } from '../src/observe.mjs';
import {
  createCapturer,
  downsampleBgra,
  encodePngFromBgra,
  MAX_LONG_EDGE,
} from '../src/capture.mjs';
import { SafetyManager } from '../src/safety.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('observe 控件树稳定排序、唯一编号与密码脱敏', () => {
  const controls = sortAndAssignIds([
    {
      role: 'button',
      name: '底部按钮',
      rect: { x: 20, y: 200, width: 80, height: 30 },
      enabled: true,
      focused: false,
    },
    {
      role: 'edit',
      name: '秘密密码',
      value: 'p@ssword',
      isPassword: true,
      rect: { x: 20, y: 50, width: 150, height: 28 },
      enabled: true,
      focused: true,
    },
    {
      role: 'edit',
      name: '用户名',
      rect: { x: 20, y: 10, width: 150, height: 28 },
      enabled: true,
      focused: false,
    },
  ]);

  assert.deepEqual(
    controls.map((c) => c.id),
    ['c1', 'c2', 'c3']
  );
  assert.equal(controls[0].name, '用户名');
  assert.equal(controls[1].name, '');
  assert.equal(controls[1].sensitive, true);
  assert.equal('value' in controls[1], false);
  assert.equal(controls[2].name, '底部按钮');
});

test('observe diff 计算 changed 与 removed', () => {
  const prev = [
    { id: 'c1', role: 'edit', name: '搜索框', rect: { x: 10, y: 10, width: 200, height: 30 }, enabled: true, focused: false },
    { id: 'c2', role: 'button', name: '搜索', rect: { x: 220, y: 10, width: 60, height: 30 }, enabled: true, focused: false },
    { id: 'c3', role: 'text', name: '旧提示', rect: { x: 10, y: 50, width: 100, height: 20 }, enabled: true, focused: false },
  ];
  const next = [
    // c1 获焦变化
    { id: 'c1', role: 'edit', name: '搜索框', rect: { x: 10, y: 10, width: 200, height: 30 }, enabled: true, focused: true },
    // c2 未变
    { id: 'c2', role: 'button', name: '搜索', rect: { x: 220, y: 10, width: 60, height: 30 }, enabled: true, focused: false },
    // c3 被移除，新增 c4
    { id: 'c4', role: 'listitem', name: '结果1', rect: { x: 10, y: 80, width: 200, height: 24 }, enabled: true, focused: false },
  ];

  const diff = computeControlDiff(prev, next);
  assert.deepEqual(
    diff.changed.map((c) => c.id),
    ['c1', 'c4']
  );
  assert.deepEqual(diff.removed, ['c3']);
});

test('observer 预算截断、默认不带截图、screenshot:true 返回纯内存 PNG base64', () => {
  const fakeWindow = {
    hwnd: 1001,
    pid: 2002,
    title: '测试应用',
    process: 'demo.exe',
    rect: { x: 0, y: 0, width: 4, height: 2 },
  };
  const nativeStub = {
    getForegroundWindow: () => fakeWindow,
    getWindowInfo: (hwnd) => (hwnd === 1001 ? fakeWindow : null),
    captureBitmapBGRA: ({ width, height }) => ({
      width,
      height,
      bgra: Buffer.alloc(width * height * 4, 0x7f),
    }),
  };
  const uiaStub = {
    snapshot: (_hwnd, { maxNodes }) => ({
      controls: Array.from({ length: maxNodes + 5 }, (_, i) => ({
        role: 'button',
        name: `Btn${i}`,
        rect: { x: 0, y: i * 10, width: 40, height: 10 },
        enabled: true,
        focused: false,
      })),
      truncated: false,
    }),
  };

  const safety = new SafetyManager({ native: nativeStub });
  const capture = createCapturer({ native: nativeStub });
  const observer = createObserver({ native: nativeStub, uia: uiaStub, capture, safety });

  // 默认不带截图，且超过 maxNodes 时截断
  const obs1 = observer.observe({ maxNodes: 5 });
  assert.equal(obs1.ok, true);
  assert.equal(obs1.controls.length, 5);
  assert.equal(obs1.truncated, true);
  assert.equal('screenshot' in obs1, false);

  // maxNodes 上限钳制到 400
  const obsCap = observer.observe({ maxNodes: 999 });
  assert.equal(obsCap.controls.length, 400);
  assert.equal(obsCap.truncated, true);

  // screenshot: true 输出合法 PNG base64
  const obsShot = observer.observe({ screenshot: true, maxNodes: 2 });
  assert.equal(obsShot.screenshot.format, 'png');
  const buf = Buffer.from(obsShot.screenshot.data, 'base64');
  assert.deepEqual(buf.subarray(0, 8), PNG_SIG);
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
  assert.equal(buf.readUInt32BE(16), 4);
  assert.equal(buf.readUInt32BE(20), 2);
});

test('encodePngFromBgra 生成合法 RGB PNG 头、像素数据与 IEND', () => {
  const bgra = Buffer.from([
    0x11, 0x22, 0x33, 0xff, // (0,0) B=11 G=22 R=33 -> RGB(33, 22, 11)
    0x44, 0x55, 0x66, 0xff, // (1,0) B=44 G=55 R=66 -> RGB(66, 55, 44)
  ]);
  const png = encodePngFromBgra(2, 1, bgra);

  // 校验 PNG 签名与 IHDR
  assert.deepEqual(png.subarray(0, 8), PNG_SIG);
  assert.equal(png.readUInt32BE(8), 13);
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), 2); // width
  assert.equal(png.readUInt32BE(20), 1); // height
  assert.equal(png[24], 8); // bit depth
  assert.equal(png[25], 2); // color type: RGB

  // 解压 IDAT 并反滤波校验像素 RGB
  const idatOffset = 8 + 12 + 13;
  const idatLen = png.readUInt32BE(idatOffset);
  assert.equal(png.toString('ascii', idatOffset + 4, idatOffset + 8), 'IDAT');
  const idatData = png.subarray(idatOffset + 8, idatOffset + 8 + idatLen);
  const raw = inflateSync(idatData);
  assert.equal(raw.length, 1 + 2 * 3);
  const filterType = raw[0];
  assert.equal(filterType, 1);
  // 还原 Sub 滤波后的 RGB
  const p0 = [raw[1], raw[2], raw[3]];
  const p1 = [(raw[4] + p0[0]) & 0xff, (raw[5] + p0[1]) & 0xff, (raw[6] + p0[2]) & 0xff];
  assert.deepEqual(p0, [0x33, 0x22, 0x11]);
  assert.deepEqual(p1, [0x66, 0x55, 0x44]);

  // 校验 IEND 块与标准 CRC
  const iendOffset = idatOffset + 12 + idatLen;
  assert.equal(png.readUInt32BE(iendOffset), 0);
  assert.equal(png.toString('ascii', iendOffset + 4, iendOffset + 8), 'IEND');
  assert.equal(png.readUInt32BE(iendOffset + 8), 0xae426082);
  assert.equal(iendOffset + 12, png.length);
});

test('captureRegion 超出最长边 1280 时等比降采样并输出合法 PNG', () => {
  assert.equal(MAX_LONG_EDGE, 1280);

  // 横屏 2560x1440 -> 1280x720
  const nativeLandscape = {
    captureBitmapBGRA: ({ width, height }) => ({
      width,
      height,
      bgra: Buffer.alloc(width * height * 4, 0x80),
    }),
  };
  const capturer = createCapturer({ native: nativeLandscape });
  const shot = capturer.captureRegion({ x: 0, y: 0, width: 2560, height: 1440 });
  assert.equal(shot.format, 'png');
  const buf = Buffer.from(shot.data, 'base64');
  assert.deepEqual(buf.subarray(0, 8), PNG_SIG);
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
  assert.equal(buf.readUInt32BE(16), 1280);
  assert.equal(buf.readUInt32BE(20), 720);

  // 竖屏 1000x2000 -> 640x1280
  const portrait = downsampleBgra(1000, 2000, Buffer.alloc(1000 * 2000 * 4, 0x40));
  assert.equal(portrait.width, 640);
  assert.equal(portrait.height, 1280);
});
