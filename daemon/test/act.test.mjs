import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActValidationError,
  createActRunner,
  MAX_ACT_STEPS,
  relocateControl,
  validateActRequest,
} from '../src/act.mjs';
import { createObserver } from '../src/observe.mjs';
import { SafetyManager } from '../src/safety.mjs';
import { chunkUnicodeText, createInjector } from '../src/inject.mjs';
import { INTEGRITY_LEVEL, KEYEVENTF, VK } from '../src/native.mjs';

function makeEnv({
  initialControls = [],
  windowTitle = 'TestApp',
  windowProc = 'app.exe',
  appAllowlist = [],
  daemonIntegrityLevel,
  targetIntegrityLevel,
  integrityError = null,
} = {}) {
  let controls = initialControls;
  let tick = 50000;
  let lastInput = 1000;
  let fgHwnd = 100;
  let focusHwnd = 101;
  const keysDown = new Set();
  const sentBatches = [];
  const logs = [];
  let failSendAtCall = -1;
  let sendCallCount = 0;

  const native = {
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
    isKeyDown: (vk) => keysDown.has(vk),
    ...(daemonIntegrityLevel !== undefined || targetIntegrityLevel !== undefined || integrityError
      ? {
          getCurrentProcessIntegrityLevel: () => {
            if (integrityError === 'daemon') throw new Error('open daemon token failed');
            return daemonIntegrityLevel ?? INTEGRITY_LEVEL.MEDIUM;
          },
          getProcessIntegrityLevel: () => {
            if (integrityError === 'target') throw new Error('access denied');
            return targetIntegrityLevel;
          },
        }
      : {}),
    getForegroundWindow: () => ({
      hwnd: fgHwnd,
      pid: 999,
      title: windowTitle,
      process: windowProc,
      rect: { x: 0, y: 0, width: 1280, height: 800 },
    }),
    getFocusedWindow: () => ({ hwnd: fgHwnd, hwndActive: fgHwnd, hwndFocus: focusHwnd }),
    getWindowInfo: (h) => ({
      hwnd: h,
      pid: 999,
      title: windowTitle,
      process: windowProc,
      rect: { x: 0, y: 0, width: 1280, height: 800 },
    }),
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => {
      sendCallCount += 1;
      sentBatches.push(inputs);
      if (failSendAtCall > 0 && sendCallCount === failSendAtCall) {
        return 0; // 模拟 SendInput 失败
      }
      return inputs.length;
    },
  };

  const uia = {
    snapshot: () => ({ controls, truncated: false }),
  };

  const safety = new SafetyManager({
    native,
    logSink: (e) => logs.push(e),
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });

  const observer = createObserver({ native, uia, safety });
  const injector = createInjector({ native, safety, sleepFn: async () => {} });
  const actRunner = createActRunner({
    observer,
    injector,
    safety,
    native,
    appAllowlist,
    sleepFn: async () => {},
  });

  return {
    native,
    safety,
    observer,
    injector,
    actRunner,
    sentBatches,
    logs,
    keysDown,
    setControls: (c) => {
      controls = c;
    },
    setFocus: (fg, child) => {
      fgHwnd = fg;
      focusHwnd = child;
    },
    setBusy: () => {
      tick = 60000;
      lastInput = 59900;
    },
    setFailSendAtCall: (n) => {
      failSendAtCall = n;
    },
  };
}

test('act 校验：步数上限 32、未知动作、非法参数', () => {
  // 恰好 32 步通过
  const valid32 = Array.from({ length: MAX_ACT_STEPS }, () => ({ type: 'wait', ms: 10 }));
  assert.equal(validateActRequest({ actions: valid32 }), true);

  // 33 步拒绝
  const invalid33 = Array.from({ length: MAX_ACT_STEPS + 1 }, () => ({ type: 'wait', ms: 10 }));
  assert.throws(() => validateActRequest({ actions: invalid33 }), ActValidationError);

  // 空数组拒绝
  assert.throws(() => validateActRequest({ actions: [] }), ActValidationError);

  // 未知动作拒绝
  assert.throws(
    () => validateActRequest({ actions: [{ type: 'evalShell', cmd: 'rm -rf' }] }),
    ActValidationError
  );

  // click 缺 target 拒绝
  assert.throws(() => validateActRequest({ actions: [{ type: 'click' }] }), ActValidationError);

  // type 非字符串拒绝
  assert.throws(
    () => validateActRequest({ actions: [{ type: 'type', text: 123 }] }),
    ActValidationError
  );
});

test('act dryRun 只校验与汇报风险，不执行任何一步也不挂起', async () => {
  const env = makeEnv({
    initialControls: [
      { role: 'button', name: '确认支付', rect: { x: 100, y: 100, width: 80, height: 30 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  const res = await env.actRunner.execute({
    goal: '测试 dryRun',
    dryRun: true,
    actions: [
      { type: 'click', target: { control: 'c1' } },
      { type: 'type', text: 'secret-text' },
    ],
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.dryRun, true);
  assert.equal(res.body.risk, 'high');
  assert.deepEqual(res.body.highRiskSteps, [0]);
  assert.equal(res.body.steps[1].action.textLength, 11);
  assert.equal('text' in res.body.steps[1].action, false);
  assert.equal(env.sentBatches.length, 0);
  assert.equal(env.safety.pendingCount(), 0);
});

test('高风险整批挂起返回 202，连前面普通步也不执行', async () => {
  const env = makeEnv({
    initialControls: [
      { role: 'edit', name: '备注', rect: { x: 10, y: 10, width: 100, height: 24 }, enabled: true, focused: false },
      { role: 'button', name: '发送', rect: { x: 10, y: 50, width: 80, height: 30 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  const res = await env.actRunner.execute({
    goal: '填写并发送',
    actions: [
      { type: 'click', target: { control: 'c1' } },
      { type: 'type', text: '你好' },
      { type: 'click', target: { control: 'c2' } },
    ],
  });

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.ok, false);
  assert.ok(res.body.pendingApproval.batchId);
  assert.deepEqual(res.body.pendingApproval.highRiskSteps, [2]);
  assert.equal(env.sentBatches.length, 0, '高风险挂起时绝不能执行任何一步');
  assert.equal(env.safety.pendingCount(), 1);
});

test('控件复核：4px 容差内原位命中，位移按 name+role 重定位，消失停步报错不盲点', async () => {
  const saved = { id: 'c1', role: 'button', name: '保存', rect: { x: 100, y: 100, width: 80, height: 30 } };

  // 3px 容差内原位命中
  const within = relocateControl(saved, [
    { id: 'c1', role: 'button', name: '保存', rect: { x: 103, y: 98, width: 80, height: 30 } },
  ]);
  assert.ok(within);
  assert.equal(within.relocated, false);

  // 位移 50px，按 name+role 重定位成功
  const moved = relocateControl(saved, [
    { id: 'c2', role: 'button', name: '保存', rect: { x: 150, y: 150, width: 80, height: 30 } },
  ]);
  assert.ok(moved);
  assert.equal(moved.relocated, true);
  assert.equal(moved.control.id, 'c2');

  // 找不到返回 null
  const missing = relocateControl(saved, [
    { id: 'c1', role: 'button', name: '取消', rect: { x: 100, y: 100, width: 80, height: 30 } },
  ]);
  assert.equal(missing, null);

  // 集成到 actRunner：控件消失立即停步，不盲点也不执行下一步
  const env = makeEnv({
    initialControls: [saved],
  });
  env.observer.observe();
  env.setControls([]); // 模拟控件消失

  const res = await env.actRunner.execute({
    actions: [
      { type: 'click', target: { control: 'c1' } },
      { type: 'type', text: '不应该执行' },
    ],
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.stoppedAt, 0);
  assert.equal(res.body.results.length, 1);
  assert.equal(env.sentBatches.length, 0);
});

test('忙碌让行回报 busy:true 且停止后续步骤', async () => {
  const env = makeEnv();
  env.observer.observe();
  env.setBusy();

  const res = await env.actRunner.execute({
    actions: [{ type: 'click', target: { x: 10, y: 10 } }],
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.busy, true);
  assert.equal(res.body.stoppedAt, 0);
  assert.equal(env.sentBatches.length, 0);
});

test('注入守卫：焦点漂移拦截、物理修饰键拒绝、部分失败释放、Unicode 代理对分片', async () => {
  const env = makeEnv();

  // 1. 焦点守卫：前台窗口变化 -> 拒绝 type
  await assert.rejects(
    () => env.injector.type('abc', { expectedFocus: { hwnd: 999, hwndFocus: 101 } }),
    (err) => err.code === 'FOCUS_MISMATCH'
  );

  // 子焦点变化 -> 拒绝 key
  await assert.rejects(
    () => env.injector.key('ctrl+s', { expectedFocus: { hwnd: 100, hwndFocus: 888 } }),
    (err) => err.code === 'FOCUS_MISMATCH'
  );

  // 2. 物理修饰键按住 -> 拒绝注入
  env.keysDown.add(VK.SHIFT);
  await assert.rejects(
    () => env.injector.click(10, 10),
    (err) => err.code === 'MODIFIER_HELD'
  );
  env.keysDown.delete(VK.SHIFT);

  // 3. 部分失败释放：ctrl+s 第 2 次 sendInputs（按 S）失败时，必须补发 CTRL KEYUP
  env.setFailSendAtCall(2);
  await assert.rejects(
    () => env.injector.key('ctrl+s'),
    (err) => err.code === 'PARTIAL_SEND'
  );
  const lastBatch = env.sentBatches[env.sentBatches.length - 1];
  assert.equal(lastBatch[0].u.ki.wVk, VK.CONTROL);
  assert.equal((lastBatch[0].u.ki.dwFlags & KEYEVENTF.KEYUP) !== 0, true);

  // 4. Unicode 分片不拆断代理对（emoji 占 2 个 UTF-16 code unit）
  const text = 'a'.repeat(31) + '😀' + 'b';
  const chunks = chunkUnicodeText(text, 32);
  assert.equal(chunks[0], 'a'.repeat(31) + '😀');
  assert.equal(chunks[1], 'b');
});

test('waitFor 轮询成功与超时停步，且动作后返回 observation diff', async () => {
  const env = makeEnv({
    initialControls: [
      { role: 'text', name: '加载中', rect: { x: 10, y: 10, width: 80, height: 20 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  // 第 2 次 observe 时出现目标控件
  let calls = 0;
  const origObserve = env.observer.observe.bind(env.observer);
  env.observer.observe = (params) => {
    calls += 1;
    if (calls >= 2) {
      env.setControls([
        { role: 'button', name: '加载完成', rect: { x: 10, y: 10, width: 100, height: 30 }, enabled: true, focused: false },
      ]);
    }
    return origObserve(params);
  };

  const okRes = await env.actRunner.execute({
    actions: [{ type: 'waitFor', controlName: '加载完成', timeoutMs: 500 }],
  });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.ok, true);
  assert.ok(okRes.body.observation.changed.some((c) => c.name === '加载完成'));

  // 超时停步测试
  let fakeNow = 0;
  const runnerTimeout = createActRunner({
    observer: env.observer,
    injector: env.injector,
    safety: env.safety,
    native: env.native,
    sleepFn: async (ms) => {
      fakeNow += ms;
    },
    nowFn: () => fakeNow,
  });
  const toRes = await runnerTimeout.execute({
    actions: [
      { type: 'waitFor', controlName: '永不出现', timeoutMs: 200 },
      { type: 'wait', ms: 10 },
    ],
  });
  assert.equal(toRes.body.ok, false);
  assert.equal(toRes.body.stoppedAt, 0);
  assert.equal(toRes.body.results.length, 1);
});

test('key 动作合法切换子焦点后刷新 expectedFocus，后续 type 不被焦点守卫误拦', async () => {
  const env = makeEnv();
  env.observer.observe();

  // 模拟 ctrl+n 执行时触发子焦点切换（101 -> 202）
  const origKey = env.injector.key.bind(env.injector);
  env.injector.key = async (keysStr, opts) => {
    await origKey(keysStr, opts);
    env.setFocus(100, 202);
  };

  const res = await env.actRunner.execute({
    actions: [
      { type: 'key', keys: 'ctrl+n' },
      { type: 'type', text: 'hello' },
    ],
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.results.length, 2);
  assert.equal(res.body.results[0].ok, true);
  assert.equal(res.body.results[1].ok, true);
});

test('key + wait 期间子焦点异步落定后刷新 expectedFocus，后续 type 不被焦点守卫误拦', async () => {
  const env = makeEnv();
  env.observer.observe();

  let fakeNow = 0;
  let focusSettled = false;
  const runner = createActRunner({
    observer: env.observer,
    injector: env.injector,
    safety: env.safety,
    native: env.native,
    sleepFn: async (ms) => {
      fakeNow += ms;
      // 模拟 ctrl+n 后在 wait 期间新标签编辑控件异步获焦（101 -> 202）
      if (!focusSettled && fakeNow >= 200) {
        focusSettled = true;
        env.setFocus(100, 202);
      }
    },
    nowFn: () => fakeNow,
  });

  const res = await runner.execute({
    actions: [
      { type: 'key', keys: 'ctrl+n' },
      { type: 'wait', ms: 500 },
      { type: 'type', text: 'hello' },
    ],
  });

  assert.equal(focusSettled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.results.length, 3);
  assert.equal(res.body.results[0].ok, true);
  assert.equal(res.body.results[1].ok, true);
  assert.equal(res.body.results[2].ok, true);
});

test('key + waitFor 期间子焦点异步落定后刷新 expectedFocus，后续 type 不被焦点守卫误拦', async () => {
  const env = makeEnv({ initialControls: [] });
  env.observer.observe();

  let fakeNow = 0;
  let observeCalls = 0;
  const origObserve = env.observer.observe.bind(env.observer);
  env.observer.observe = (params) => {
    observeCalls += 1;
    // 第 2 次轮询时新控件出现且子焦点同步落定到 303
    if (observeCalls === 2) {
      env.setControls([
        { role: 'edit', name: '新文档编辑器', rect: { x: 20, y: 40, width: 400, height: 300 }, enabled: true, focused: true },
      ]);
      env.setFocus(100, 303);
    }
    return origObserve(params);
  };

  const runner = createActRunner({
    observer: env.observer,
    injector: env.injector,
    safety: env.safety,
    native: env.native,
    sleepFn: async (ms) => {
      fakeNow += ms;
    },
    nowFn: () => fakeNow,
  });

  const res = await runner.execute({
    actions: [
      { type: 'key', keys: 'ctrl+n' },
      { type: 'waitFor', controlName: '新文档编辑器', timeoutMs: 500 },
      { type: 'type', text: 'hello' },
    ],
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.results.length, 3);
  assert.equal(res.body.results[0].ok, true);
  assert.equal(res.body.results[1].ok, true);
  assert.equal(res.body.results[2].ok, true);
});

test('expect 结构校验：非对象、空对象、未知字段、空字符串或非字符串均报 ActValidationError', () => {
  const baseActions = [{ type: 'wait', ms: 10 }];

  // 合法 expect 通过
  assert.equal(
    validateActRequest({ actions: baseActions, expect: { windowTitleIncludes: 'flick' } }),
    true
  );
  assert.equal(
    validateActRequest({
      actions: baseActions,
      expect: {
        windowTitleIncludes: 'flick',
        processName: 'Antigravity.exe',
        controlNameIncludes: 'Ask',
      },
    }),
    true
  );

  // 非法结构拒绝
  for (const badExpect of [
    null,
    'flick',
    123,
    ['flick'],
    {},
    { unknownField: 'abc' },
    { windowTitleIncludes: '' },
    { windowTitleIncludes: '   ' },
    { windowTitleIncludes: 42 },
    { processName: '' },
    { processName: null },
    { controlNameIncludes: '  ' },
    { windowTitleIncludes: 'ok', extra: 'nope' },
  ]) {
    assert.throws(
      () => validateActRequest({ actions: baseActions, expect: badExpect }),
      ActValidationError
    );
  }
});

test('expect 标题不符：在高风险挂起判断之前整批中止、零步执行、返回 409 并写脱敏日志', async () => {
  const env = makeEnv({
    windowTitle: 'other-repo - Antigravity',
    windowProc: 'Antigravity.exe',
    initialControls: [
      { role: 'button', name: '发送', rect: { x: 20, y: 20, width: 80, height: 30 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  const secretText = 'top-secret-plaintext-12345';
  const expect = { windowTitleIncludes: 'flick' };
  const res = await env.actRunner.execute({
    goal: '在 flick 项目发送消息',
    expect,
    actions: [
      { type: 'type', text: secretText },
      { type: 'click', target: { control: 'c1' } },
    ],
  });

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.contextMismatch, true);
  assert.match(res.body.error, /^上下文不符：/);
  assert.deepEqual(res.body.expected, expect);
  assert.deepEqual(res.body.actual, {
    windowTitle: 'other-repo - Antigravity',
    processName: 'Antigravity.exe',
  });
  // 零步执行，且未进入高风险挂起队列
  assert.equal(env.sentBatches.length, 0);
  assert.equal(env.safety.pendingCount(), 0);

  // 动作日志包含 context_mismatch 且不含敏感原文
  const mismatchLog = env.logs.find((e) => e.tool === 'act' && e.result === 'context_mismatch');
  assert.ok(mismatchLog, '应写入 result: context_mismatch 日志');
  assert.equal(JSON.stringify(mismatchLog).includes(secretText), false);
});

test('expect 进程名校验：进程不符返回 409，大小写不敏感且容忍 .exe 后缀差异', async () => {
  const env = makeEnv({
    windowTitle: 'flick - Antigravity',
    windowProc: 'Antigravity.exe',
  });

  // 进程不符 -> 409 且零步执行
  const mismatch = await env.actRunner.execute({
    expect: { processName: 'notepad.exe' },
    actions: [{ type: 'click', target: { x: 50, y: 50 } }],
  });
  assert.equal(mismatch.statusCode, 409);
  assert.equal(mismatch.body.ok, false);
  assert.equal(mismatch.body.contextMismatch, true);
  assert.deepEqual(mismatch.body.actual, {
    windowTitle: 'flick - Antigravity',
    processName: 'Antigravity.exe',
  });
  assert.equal(env.sentBatches.length, 0);

  // 进程名大小写不同且省略 .exe -> 正常执行
  const okNoExe = await env.actRunner.execute({
    expect: { processName: 'antigravity' },
    actions: [{ type: 'click', target: { x: 50, y: 50 } }],
  });
  assert.equal(okNoExe.statusCode, 200);
  assert.equal(okNoExe.body.ok, true);
  assert.ok(env.sentBatches.length > 0);

  // 前台进程无 .exe、expect 带 .EXE -> 同样正常执行
  const envNoExe = makeEnv({
    windowTitle: 'Code',
    windowProc: 'code',
  });
  const okWithExe = await envNoExe.actRunner.execute({
    expect: { processName: 'CODE.EXE' },
    actions: [{ type: 'wait', ms: 1 }],
  });
  assert.equal(okWithExe.statusCode, 200);
  assert.equal(okWithExe.body.ok, true);
});

test('expect 控件名不符返回 409（且不匹配已脱敏密码控件）', async () => {
  const env = makeEnv({
    windowTitle: '设置窗口',
    windowProc: 'settings.exe',
    initialControls: [
      { role: 'button', name: '取消', rect: { x: 10, y: 10, width: 60, height: 24 }, enabled: true, focused: false },
      { role: 'password', name: '保存密码', isPassword: true, rect: { x: 10, y: 50, width: 120, height: 24 }, enabled: true, focused: false },
    ],
  });

  const res = await env.actRunner.execute({
    expect: { controlNameIncludes: '保存' },
    actions: [{ type: 'click', target: { x: 20, y: 20 } }],
  });

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.contextMismatch, true);
  assert.match(res.body.error, /^上下文不符：/);
  assert.equal(env.sentBatches.length, 0);
});

test('expect 全部条件相符时正常执行且保留原有控件定位', async () => {
  const env = makeEnv({
    windowTitle: 'Workspace: Flick - Antigravity',
    windowProc: 'Antigravity.exe',
    initialControls: [
      { role: 'button', name: '运行测试', rect: { x: 100, y: 100, width: 80, height: 30 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  const res = await env.actRunner.execute({
    goal: '点击运行测试',
    expect: {
      windowTitleIncludes: 'flick',
      processName: 'antigravity',
      controlNameIncludes: '运行',
    },
    actions: [{ type: 'click', target: { control: 'c1' } }],
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.results.length, 1);
  assert.equal(res.body.results[0].ok, true);
  assert.ok(env.sentBatches.length > 0);
});

test('dryRun 附带 expectCheck：相符与不符均返回风险汇报且不执行任何一步', async () => {
  const env = makeEnv({
    windowTitle: 'flick - Antigravity',
    windowProc: 'Antigravity.exe',
    initialControls: [
      { role: 'button', name: '确认支付', rect: { x: 100, y: 100, width: 80, height: 30 }, enabled: true, focused: false },
    ],
  });
  env.observer.observe();

  // 1. dryRun + expect 相符
  const okDry = await env.actRunner.execute({
    goal: '预检相符',
    dryRun: true,
    expect: {
      windowTitleIncludes: 'FLICK',
      processName: 'antigravity',
      controlNameIncludes: '支付',
    },
    actions: [{ type: 'click', target: { control: 'c1' } }],
  });
  assert.equal(okDry.statusCode, 200);
  assert.equal(okDry.body.ok, true);
  assert.equal(okDry.body.dryRun, true);
  assert.equal(okDry.body.risk, 'high');
  assert.deepEqual(okDry.body.highRiskSteps, [0]);
  assert.deepEqual(okDry.body.expectCheck, {
    ok: true,
    actual: {
      windowTitle: 'flick - Antigravity',
      processName: 'Antigravity.exe',
    },
  });
  assert.equal(env.sentBatches.length, 0);

  // 2. dryRun + expect 不符：ok:false、expectCheck.ok:false，但仍返回完整风险汇报
  const badDry = await env.actRunner.execute({
    goal: '预检不符',
    dryRun: true,
    expect: { windowTitleIncludes: 'other-project' },
    actions: [{ type: 'click', target: { control: 'c1' } }],
  });
  assert.equal(badDry.statusCode, 200);
  assert.equal(badDry.body.ok, false);
  assert.equal(badDry.body.dryRun, true);
  assert.equal(badDry.body.risk, 'high');
  assert.deepEqual(badDry.body.highRiskSteps, [0]);
  assert.equal(badDry.body.steps.length, 1);
  assert.deepEqual(badDry.body.expectCheck, {
    ok: false,
    actual: {
      windowTitle: 'flick - Antigravity',
      processName: 'Antigravity.exe',
    },
  });
  assert.equal(env.sentBatches.length, 0);
  assert.equal(env.safety.pendingCount(), 0);
});

test('appAllowlist：空清单不限制，非空时命中放行、未命中整批拒绝 403', async () => {
  // 1. 空清单不限制
  const unrestricted = makeEnv({
    windowProc: 'anyapp.exe',
    appAllowlist: [],
  });
  const okUnrestricted = await unrestricted.actRunner.execute({
    actions: [{ type: 'click', target: { x: 10, y: 20 } }],
  });
  assert.equal(okUnrestricted.statusCode, 200);
  assert.equal(okUnrestricted.body.ok, true);
  assert.ok(unrestricted.sentBatches.length > 0);

  // 2. 非空清单：不在清单内 -> 403，零步执行，即使高风险也不挂起
  const blocked = makeEnv({
    windowProc: 'powershell.exe',
    appAllowlist: ['notepad.exe', 'Code'],
    initialControls: [
      { role: 'button', name: '删除', rect: { x: 10, y: 10, width: 60, height: 24 }, enabled: true, focused: false },
    ],
  });
  blocked.observer.observe();
  const deniedRes = await blocked.actRunner.execute({
    goal: '删除操作',
    actions: [{ type: 'click', target: { control: 'c1' } }],
  });
  assert.equal(deniedRes.statusCode, 403);
  assert.deepEqual(deniedRes.body, { ok: false, error: '目标应用不在 allowlist' });
  assert.equal(blocked.sentBatches.length, 0);
  assert.equal(blocked.safety.pendingCount(), 0);
  assert.ok(blocked.logs.some((e) => e.tool === 'act' && e.result === 'allowlist_denied'));

  // 3. 非空清单：在清单内（忽略大小写与 .exe 差异）-> 正常放行
  const allowed = makeEnv({
    windowProc: 'CODE.EXE',
    appAllowlist: ['notepad.exe', 'code'],
  });
  const okAllowed = await allowed.actRunner.execute({
    actions: [{ type: 'click', target: { x: 15, y: 25 } }],
  });
  assert.equal(okAllowed.statusCode, 200);
  assert.equal(okAllowed.body.ok, true);
  assert.ok(allowed.sentBatches.length > 0);
});

test('禁向提权窗口注入：前台完整性级别高于 daemon 拒绝 403，同级/更低放行，检测失败放行并记日志', async () => {
  // 1. 目标窗口 HIGH > daemon MEDIUM -> 整批拒绝 403，零步执行
  const elevatedEnv = makeEnv({
    windowProc: 'regedit.exe',
    daemonIntegrityLevel: INTEGRITY_LEVEL.MEDIUM,
    targetIntegrityLevel: INTEGRITY_LEVEL.HIGH,
  });
  const denied = await elevatedEnv.actRunner.execute({
    goal: '操作提权窗口',
    actions: [{ type: 'click', target: { x: 10, y: 10 } }],
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.ok, false);
  assert.equal(denied.body.elevatedTarget, true);
  assert.match(denied.body.error, /提权窗口/);
  assert.equal(elevatedEnv.sentBatches.length, 0);
  assert.ok(elevatedEnv.logs.some((e) => e.tool === 'act' && e.result === 'elevated_target_denied'));

  // 2. 目标窗口同级（MEDIUM == MEDIUM）-> 放行
  const sameLevelEnv = makeEnv({
    windowProc: 'notepad.exe',
    daemonIntegrityLevel: INTEGRITY_LEVEL.MEDIUM,
    targetIntegrityLevel: INTEGRITY_LEVEL.MEDIUM,
  });
  const sameOk = await sameLevelEnv.actRunner.execute({
    actions: [{ type: 'click', target: { x: 10, y: 10 } }],
  });
  assert.equal(sameOk.statusCode, 200);
  assert.equal(sameOk.body.ok, true);
  assert.ok(sameLevelEnv.sentBatches.length > 0);

  // 3. 检测返回 null -> 放行并记日志（避免误拦）
  const nullLevelEnv = makeEnv({
    windowProc: 'sandbox.exe',
    daemonIntegrityLevel: INTEGRITY_LEVEL.MEDIUM,
    targetIntegrityLevel: null,
  });
  const nullOk = await nullLevelEnv.actRunner.execute({
    actions: [{ type: 'click', target: { x: 10, y: 10 } }],
  });
  assert.equal(nullOk.statusCode, 200);
  assert.equal(nullOk.body.ok, true);
  assert.ok(nullLevelEnv.sentBatches.length > 0);
  assert.ok(nullLevelEnv.logs.some((e) => e.tool === 'act' && e.result === 'integrity_check_failed'));

  // 4. 检测抛异常 -> 放行并记日志
  const throwEnv = makeEnv({
    windowProc: 'protected.exe',
    daemonIntegrityLevel: INTEGRITY_LEVEL.MEDIUM,
    integrityError: 'target',
  });
  const throwOk = await throwEnv.actRunner.execute({
    actions: [{ type: 'click', target: { x: 10, y: 10 } }],
  });
  assert.equal(throwOk.statusCode, 200);
  assert.equal(throwOk.body.ok, true);
  assert.ok(throwEnv.sentBatches.length > 0);
  assert.ok(throwEnv.logs.some((e) => e.tool === 'act' && e.result === 'integrity_check_failed'));
});

test('act 后置观察短 settle：仅在 UI 变更动作成功后等待 settleMs 再采样', async () => {
  const slept = [];
  const win = {
    hwnd: 700,
    pid: 77,
    title: 'Notepad',
    process: 'notepad.exe',
    rect: { x: 0, y: 0, width: 800, height: 600 },
  };
  const native = {
    getTickCount: () => 50000,
    getLastInputTime: () => 1000,
    isKeyDown: () => false,
    wasKeyPressed: () => false,
    getForegroundWindow: () => win,
    getFocusedWindow: () => ({ hwnd: 700, hwndActive: 700, hwndFocus: 701 }),
    getWindowInfo: () => win,
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => inputs.length,
  };
  const safety = new SafetyManager({ native });
  const observer = createObserver({
    native,
    uia: { snapshot: () => ({ controls: [], truncated: false }) },
    safety,
  });
  const injector = createInjector({ native, safety, sleepFn: async () => {} });
  const actRunner = createActRunner({
    observer,
    injector,
    safety,
    native,
    postActSettleMs: 120,
    sleepFn: async (ms) => {
      slept.push(ms);
    },
  });

  // 1. 纯 wait 不触发额外 post-act settle
  await actRunner.execute({ actions: [{ type: 'wait', ms: 50 }] });
  assert.equal(slept.includes(120), false);

  // 2. 包含 click 的批次在后置 observe 前触发 120ms settle
  slept.length = 0;
  const res = await actRunner.execute({
    actions: [{ type: 'click', target: { x: 100, y: 100 } }],
  });
  assert.equal(res.body.ok, true);
  assert.ok(slept.includes(120));
});
