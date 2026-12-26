import test from 'node:test';
import assert from 'node:assert/strict';
import { createDaemonServer, listenDaemonServer } from '../src/server.mjs';
import { SafetyManager } from '../src/safety.mjs';
import { createObserver } from '../src/observe.mjs';
import { createInjector } from '../src/inject.mjs';
import { createActRunner } from '../src/act.mjs';
import { createWindowManager } from '../src/window.mjs';
import { createCapturer } from '../src/capture.mjs';

async function startTestDaemon() {
  const token = 'test-secret-token-0123456789abcdef';
  const logs = [];
  const closedWindows = [];
  const launched = [];

  let controls = [
    { role: 'edit', name: '输入', rect: { x: 10, y: 10, width: 120, height: 24 }, enabled: true, focused: true },
    { role: 'button', name: '提交', rect: { x: 10, y: 50, width: 80, height: 30 }, enabled: true, focused: false },
  ];

  const winInfo = {
    hwnd: 500,
    pid: 1234,
    title: '演示窗口',
    process: 'demo.exe',
    rect: { x: 0, y: 0, width: 400, height: 300 },
    foreground: true,
  };

  const native = {
    getTickCount: () => 50000,
    getLastInputTime: () => 1000,
    isKeyDown: () => false,
    getForegroundWindow: () => winInfo,
    getFocusedWindow: () => ({ hwnd: 500, hwndActive: 500, hwndFocus: 501 }),
    getWindowInfo: (hwnd) => (hwnd === 500 ? winInfo : null),
    listWindows: () => [winInfo],
    focusWindow: (hwnd) => hwnd === 500,
    closeWindow: (hwnd) => {
      closedWindows.push(hwnd);
      return true;
    },
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => inputs.length,
    captureBitmapBGRA: ({ width, height }) => ({
      width,
      height,
      bgra: Buffer.alloc(width * height * 4, 0x20),
    }),
  };

  const uia = { snapshot: () => ({ controls, truncated: false }) };
  const safety = new SafetyManager({ native, logSink: (e) => logs.push(e) });
  const capture = createCapturer({ native });
  const observer = createObserver({ native, uia, capture, safety });
  const injector = createInjector({ native, safety, sleepFn: async () => {} });
  const actRunner = createActRunner({ observer, injector, safety, native, sleepFn: async () => {} });
  const windowManager = createWindowManager({
    native,
    safety,
    spawnProcess: (p, args) => {
      launched.push({ path: p, args });
      return { pid: 4321 };
    },
  });

  const server = createDaemonServer({
    token,
    safety,
    observer,
    actRunner,
    windowManager,
  });

  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    token,
    baseUrl,
    server,
    logs,
    closedWindows,
    launched,
    setControls: (c) => {
      controls = c;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

test('listenDaemonServer 拒绝绑定 0.0.0.0 与公网地址', async () => {
  const server = createDaemonServer({ token: 't'.repeat(32) });
  assert.throws(() => listenDaemonServer(server, { bind: '0.0.0.0', port: 0 }), /拒绝绑定非法地址/);
  assert.throws(() => listenDaemonServer(server, { bind: '8.8.8.8', port: 0 }), /拒绝绑定非法地址/);
});

test('HTTP 鉴权 401 与 token 不进日志', async () => {
  const ctx = await startTestDaemon();
  try {
    // 无 token -> 401
    const r1 = await fetch(`${ctx.baseUrl}/v1/status`);
    assert.equal(r1.status, 401);

    // 错 token -> 401
    const r2 = await fetch(`${ctx.baseUrl}/v1/status`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(r2.status, 401);

    // 正确 token -> 200
    const r3 = await fetch(`${ctx.baseUrl}/v1/status`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    assert.equal(r3.status, 200);
    const body = await r3.json();
    assert.equal(body.ok, true);
    assert.equal(body.stopped, false);
    assert.equal(body.pendingApprovals, 0);

    // 确认日志中绝不含 token
    const allLogs = JSON.stringify(ctx.logs);
    assert.equal(allLogs.includes(ctx.token), false);
    assert.equal(allLogs.includes('wrong-token'), false);
  } finally {
    await ctx.close();
  }
});

test('HTTP 全流程：observe -> act 高风险 202 挂起 -> approve 批准执行 -> window close 202 -> stop/resume', async () => {
  const ctx = await startTestDaemon();
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. observe
    const obsRes = await fetch(`${ctx.baseUrl}/v1/observe`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(obsRes.status, 200);
    const obs = await obsRes.json();
    assert.equal(obs.controls.length, 2);
    assert.equal(obs.controls[1].name, '提交');

    // 2. 点击「提交」属高风险 -> 返回 202 挂起
    const actRes = await fetch(`${ctx.baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '提交表单',
        actions: [
          { type: 'type', text: '表单内容' },
          { type: 'click', target: { control: 'c2' } },
        ],
      }),
    });
    assert.equal(actRes.status, 202);
    const actBody = await actRes.json();
    assert.equal(actBody.ok, false);
    const batchId = actBody.pendingApproval.batchId;
    assert.ok(batchId);

    // 3. approve: true 批准后执行并返回 observation diff
    const appRes = await fetch(`${ctx.baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId, approve: true }),
    });
    assert.equal(appRes.status, 200);
    const appBody = await appRes.json();
    assert.equal(appBody.ok, true);
    assert.equal(appBody.results.length, 2);
    assert.ok(appBody.observation);
    assert.ok(Array.isArray(appBody.observation.changed));
    assert.ok(Array.isArray(appBody.observation.removed));

    // 4. window list & launch
    const listRes = await fetch(`${ctx.baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'list' }),
    });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).windows.length, 1);

    const launchRes = await fetch(`${ctx.baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'launch', path: 'notepad.exe', args: ['a.txt'] }),
    });
    assert.equal(launchRes.status, 200);
    assert.equal(ctx.launched.length, 1);

    // 5. window close 属高风险 -> 202 挂起，拒绝后不关闭
    const closeRes1 = await fetch(`${ctx.baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:1234' }),
    });
    assert.equal(closeRes1.status, 202);
    const closePending1 = (await closeRes1.json()).pendingApproval;
    assert.equal(ctx.closedWindows.length, 0);

    const rejectRes = await fetch(`${ctx.baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: closePending1.batchId, approve: false }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(ctx.closedWindows.length, 0);

    // 再次 close 并批准 -> 真正关闭
    const closeRes2 = await fetch(`${ctx.baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:1234' }),
    });
    const closePending2 = (await closeRes2.json()).pendingApproval;
    const approveCloseRes = await fetch(`${ctx.baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: closePending2.batchId, approve: true }),
    });
    assert.equal(approveCloseRes.status, 200);
    assert.deepEqual(ctx.closedWindows, [500]);

    // 6. stop & resume
    const stopRes = await fetch(`${ctx.baseUrl}/v1/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clear: true }),
    });
    assert.equal(stopRes.status, 200);

    const statusStopped = await (await fetch(`${ctx.baseUrl}/v1/status`, { headers })).json();
    assert.equal(statusStopped.stopped, true);

    const resumeRes = await fetch(`${ctx.baseUrl}/v1/resume`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(resumeRes.status, 200);

    const statusResumed = await (await fetch(`${ctx.baseUrl}/v1/status`, { headers })).json();
    assert.equal(statusResumed.stopped, false);

    // 确认日志中绝不出现 token 或 type 原文
    const allLogs = JSON.stringify(ctx.logs);
    assert.equal(allLogs.includes(ctx.token), false);
    assert.equal(allLogs.includes('表单内容'), false);
  } finally {
    await ctx.close();
  }
});
