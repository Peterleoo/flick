import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVAL_RECT_TOLERANCE_PX,
  canonicalizeJson,
  classifyActionRisk,
  classifyBatchRisk,
  computeActionsHash,
  computeControlsSnapshotHash,
  DEFAULT_APPROVAL_TTL_MS,
  EMERGENCY_STOP_HOTKEY_ID,
  EMERGENCY_STOP_HOTKEY_MODIFIERS,
  EMERGENCY_STOP_HOTKEY_VK,
  HOTKEY_MOD,
  SafetyManager,
  sanitizeControl,
  STOP_REASONS,
  summarizeAction,
  verifyBearerToken,
  VK_ESCAPE,
} from '../src/safety.mjs';
import {
  FORBIDDEN_CACHE_PROPERTY_IDS,
  normalizeUiaNode,
  UIA_CACHE_PROPERTY_IDS,
} from '../src/uia.mjs';

test('风险分级：低/中/高关键词命中与不命中', () => {
  // 低风险
  for (const type of ['observe', 'scroll', 'move', 'wait', 'waitFor', 'window:list', 'window:focus']) {
    assert.equal(classifyActionRisk({ type }).risk, 'low', `${type} 应为 low`);
  }

  // 中风险（普通控件）
  assert.equal(
    classifyActionRisk({ type: 'click' }, { targetControl: { name: '下一步', role: 'button' } }).risk,
    'medium'
  );
  assert.equal(classifyActionRisk({ type: 'type', text: 'hello' }).risk, 'medium');
  assert.equal(classifyActionRisk({ type: 'key', keys: 'ctrl+s' }).risk, 'medium');
  assert.equal(classifyActionRisk({ type: 'window:launch', path: 'notepad.exe' }).risk, 'medium');

  // 高风险关键词命中（中英文、大小写不敏感）
  for (const kw of ['发送消息', '立即删除', '去付款', '微信支付', '提交订单', '确认支付', 'Send Now', 'DELETE', 'Pay $10', 'Submit', 'Remove Item']) {
    const res = classifyActionRisk(
      { type: 'click' },
      { targetControl: { name: kw, role: 'button' } }
    );
    assert.equal(res.risk, 'high', `关键词 "${kw}" 应判定为 high`);
    assert.ok(res.reasons.includes('high_risk_keyword'));
  }

  // window:close 永远高风险
  assert.equal(classifyActionRisk({ type: 'window:close', target: '100:200' }).risk, 'high');

  // 文件管理器窗口中的 delete 键判定高风险
  const fmDel = classifyActionRisk(
    { type: 'key', keys: 'delete' },
    { window: { process: 'explorer.exe' } }
  );
  assert.equal(fmDel.risk, 'high');
  assert.ok(fmDel.reasons.includes('file_manager_delete'));

  // 普通编辑器中的 delete 键保持中风险
  const editorDel = classifyActionRisk(
    { type: 'key', keys: 'delete' },
    { window: { process: 'notepad.exe' } }
  );
  assert.equal(editorDel.risk, 'medium');
});

test('风险分级：调用方可显式升级，绝不可降级 daemon 判定', () => {
  // 低风险升级到高风险
  const escalated = classifyActionRisk({ type: 'wait', ms: 100, risk: 'high' });
  assert.equal(escalated.risk, 'high');
  assert.ok(escalated.reasons.includes('caller_escalated'));

  // 试图降级高风险关键词 -> 仍为 high
  const attemptDowngradeHigh = classifyActionRisk(
    { type: 'click', risk: 'low' },
    { targetControl: { name: '确认支付', role: 'button' } }
  );
  assert.equal(attemptDowngradeHigh.risk, 'high');

  // 试图降级 window:close -> 仍为 high
  assert.equal(
    classifyActionRisk({ type: 'window:close', target: '1:2', risk: 'low' }).risk,
    'high'
  );

  // 试图降级中风险 -> 仍为 medium
  assert.equal(classifyActionRisk({ type: 'type', text: 'abc', risk: 'low' }).risk, 'medium');

  // 批级风险统计
  const batch = classifyBatchRisk(
    [
      { type: 'click', target: { control: 'c1' } },
      { type: 'click', target: { control: 'c2' }, risk: 'low' },
    ],
    {
      resolvedControls: [
        { id: 'c1', name: '普通按钮', role: 'button' },
        { id: 'c2', name: '发送', role: 'button' },
      ],
    }
  );
  assert.equal(batch.risk, 'high');
  assert.deepEqual(batch.highRiskSteps, [1]);
});

test('UIA CacheRequest 不缓存 Name/Value 且密码控件强制脱敏', () => {
  for (const forbidden of FORBIDDEN_CACHE_PROPERTY_IDS) {
    assert.equal(UIA_CACHE_PROPERTY_IDS.includes(forbidden), false);
  }

  const pwd = normalizeUiaNode({
    controlType: 50004,
    name: 'MySecretPassword',
    value: 'hunter2',
    rect: { x: 10, y: 20, width: 100, height: 30 },
    enabled: true,
    focused: true,
    isPassword: true,
  });
  assert.equal(pwd.name, '');
  assert.equal(pwd.sensitive, true);
  assert.equal('value' in pwd, false);

  const sanitized = sanitizeControl({
    id: 'c1',
    role: 'edit',
    name: '不应泄露',
    value: 'secret',
    sensitive: true,
    rect: { x: 0, y: 0, width: 50, height: 20 },
  });
  assert.equal(sanitized.name, '');
  assert.equal(sanitized.sensitive, true);
  assert.equal('value' in sanitized, false);
});

test('Esc 急停、忙碌让行（含合成宽限）与动作日志脱敏', () => {
  let escDown = false;
  let tick = 10000;
  let lastInput = 1000;
  const logs = [];

  const nativeStub = {
    isKeyDown: (vk) => vk === VK_ESCAPE && escDown,
    getTickCount: () => tick,
    getLastInputTime: () => lastInput,
  };

  const safety = new SafetyManager({
    native: nativeStub,
    logSink: (entry) => logs.push(entry),
    syntheticGraceMs: 400,
    userIdleThresholdMs: 1500,
  });

  // 初始空闲（idle = 9000ms >= 1500ms）
  assert.equal(safety.isUserBusy().busy, false);

  // 模拟本 daemon 合成输入（在宽限窗口内）-> 不应判为 busy
  safety.markSyntheticStart(10000);
  lastInput = 10020;
  tick = 10050;
  safety.markSyntheticEnd(10050);
  assert.equal(safety.isUserBusy().busy, false);

  // 合成宽限之后出现真实用户手动输入 -> 判定 busy
  tick = 11000;
  lastInput = 10900;
  assert.equal(safety.isUserBusy().busy, true);

  // 创建挂起审批并触发 Esc 急停
  safety.createPendingApproval({
    kind: 'act',
    goal: 'test',
    payload: {},
    steps: [],
    highRiskSteps: [0],
  });
  assert.equal(safety.pendingCount(), 1);

  escDown = true;
  assert.equal(safety.checkEmergencyStop(), true);
  assert.equal(safety.isStopped(), true);
  assert.equal(safety.pendingCount(), 0);

  // 恢复
  escDown = false;
  safety.resume();
  assert.equal(safety.isStopped(), false);

  // 日志脱敏：type 只记长度，token/password 自动剔除
  const sum = summarizeAction({ type: 'type', text: 'SuperSecret123!' });
  assert.equal(sum.textLength, 15);
  assert.equal('text' in sum, false);

  safety.logAction({
    tool: 'act',
    token: 'leak-token',
    password: 'leak-password',
    step: sum,
  });
  const lastLog = JSON.stringify(logs[logs.length - 1]);
  assert.equal(lastLog.includes('SuperSecret123!'), false);
  assert.equal(lastLog.includes('leak-token'), false);
  assert.equal(lastLog.includes('leak-password'), false);
});

test('Bearer token 鉴权校验', () => {
  const token = 'a'.repeat(64);
  assert.equal(verifyBearerToken(`Bearer ${token}`, token), true);
  assert.equal(verifyBearerToken(`Bearer ${'b'.repeat(64)}`, token), false);
  assert.equal(verifyBearerToken(undefined, token), false);
  assert.equal(verifyBearerToken(token, token), false);
  assert.equal(verifyBearerToken('Basic abc', token), false);
});

test('Esc 急停优先使用 wasKeyPressed 捕获短按，无此方法时回退 isKeyDown', () => {
  let escWasPressed = false;
  const nativeWithLatch = {
    isKeyDown: () => false,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escWasPressed;
      escWasPressed = false; // 模拟 GetAsyncKeyState 低位读后清零
      return hit;
    },
  };
  const safety = new SafetyManager({ native: nativeWithLatch });

  assert.equal(safety.checkEmergencyStop(), false);

  // 模拟短按：isKeyDown 已为 false，仅 wasKeyPressed 返回 true
  escWasPressed = true;
  assert.equal(safety.checkEmergencyStop(), true);
  assert.equal(safety.isStopped(), true);

  // 恢复后再次检查应为 false
  safety.resume();
  assert.equal(safety.checkEmergencyStop(), false);
});

test('审批绑定快照：actionsHash/controlsHash 规范化确定性、密码脱敏与默认/自定义 TTL', () => {
  assert.equal(DEFAULT_APPROVAL_TTL_MS, 120_000);
  assert.equal(APPROVAL_RECT_TOLERANCE_PX, 4);

  // 键序不同但语义相同的对象应生成完全一致的规范化 JSON 与 actionsHash
  assert.equal(
    canonicalizeJson({ b: 1, a: { d: 4, c: 3 } }),
    canonicalizeJson({ a: { c: 3, d: 4 }, b: 1 })
  );
  const h1 = computeActionsHash([{ type: 'click', target: { y: 20, x: 10 } }]);
  const h2 = computeActionsHash([{ target: { x: 10, y: 20 }, type: 'click' }]);
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);

  // controlsHash 对输入顺序无关且密码控件名不参与哈希明文
  const cA = { role: 'button', name: '提交', rect: { x: 10, y: 50, width: 80, height: 30 } };
  const cPwd1 = { role: 'edit', name: 'PasswordSecret1', isPassword: true, rect: { x: 10, y: 10, width: 120, height: 24 } };
  const cPwd2 = { role: 'edit', name: 'DifferentSecret2', isPassword: true, rect: { x: 10, y: 10, width: 120, height: 24 } };
  assert.equal(
    computeControlsSnapshotHash([cA, cPwd1]),
    computeControlsSnapshotHash([cPwd2, cA])
  );

  // createPendingApproval 默认 120s TTL 与自定义 approvalTtlMs
  let now = 1_700_000_000_000;
  const logs = [];
  const win = { hwnd: 1001, pid: 2002, title: '支付页', process: 'shop.exe' };
  const controls = [
    { role: 'edit', name: '密码框', isPassword: true, rect: { x: 10, y: 10, width: 120, height: 24 }, enabled: true, focused: true },
    { role: 'button', name: '确认支付', rect: { x: 10, y: 50, width: 80, height: 30 }, enabled: true, focused: false },
  ];
  const observerStub = {
    observe: () => ({ window: win, controls }),
  };

  const defaultSafety = new SafetyManager({ observer: observerStub, nowFn: () => now });
  const defPending = defaultSafety.createPendingApproval({
    kind: 'act',
    goal: '支付',
    payload: {},
    steps: [{ type: 'click', target: { control: 'c2' } }],
    highRiskSteps: [0],
  });
  assert.equal(Date.parse(defPending.expiresAt) - Date.parse(defPending.createdAt), 120_000);

  const customSafety = new SafetyManager({
    observer: observerStub,
    approvalTtlMs: 30_000,
    nowFn: () => now,
    logSink: (e) => logs.push(e),
  });
  const pending = customSafety.createPendingApproval({
    kind: 'act',
    goal: '自定义 TTL 支付',
    payload: {},
    steps: [{ type: 'click', target: { control: 'c2' } }],
    highRiskSteps: [0],
  });
  assert.equal(Date.parse(pending.expiresAt) - Date.parse(pending.createdAt), 30_000);
  assert.equal(pending.binding.actionsHash, computeActionsHash([{ type: 'click', target: { control: 'c2' } }]));
  assert.equal(pending.binding.controlsHash, computeControlsSnapshotHash(controls));
  assert.deepEqual(pending.binding.window, {
    hwnd: 1001,
    pid: 2002,
    title: '支付页',
    processName: 'shop.exe',
  });
  // 焦点控件密码名已脱敏为空串，日志不泄露密码名
  assert.deepEqual(pending.binding.focusedControl, {
    name: '',
    role: 'edit',
    rect: { x: 10, y: 10, width: 120, height: 24 },
  });
  assert.equal(JSON.stringify(logs).includes('密码框'), false);
});

test('validatePendingApproval：过期、窗口变化、焦点变化与 4px 容差校验', () => {
  let now = 10_000;
  let curWin = { hwnd: 500, pid: 1234, title: '主窗口', process: 'app.exe' };
  let curControls = [
    { role: 'edit', name: '金额', rect: { x: 20, y: 30, width: 100, height: 24 }, enabled: true, focused: true },
    { role: 'button', name: '付款', rect: { x: 20, y: 70, width: 80, height: 30 }, enabled: true, focused: false },
  ];
  const observerStub = {
    observe: () => ({ window: curWin, controls: curControls }),
  };

  const safety = new SafetyManager({
    observer: observerStub,
    approvalTtlMs: 5_000,
    nowFn: () => now,
  });

  const makeRecord = () => {
    const p = safety.createPendingApproval({
      kind: 'act',
      goal: '付款',
      payload: {},
      steps: [{ type: 'click', target: { control: 'c2' } }],
      highRiskSteps: [0],
    });
    return safety.consumePendingApproval(p.batchId);
  };

  // 1. 绑定完全一致 & 尚未过期 -> valid
  const recOk = makeRecord();
  now = 14_999;
  assert.equal(safety.validatePendingApproval(recOk).valid, true);

  // 2. 焦点控件 4px 容差内微移 -> valid
  curControls = [
    { role: 'edit', name: '金额', rect: { x: 24, y: 26, width: 104, height: 20 }, enabled: true, focused: true },
    { role: 'button', name: '付款', rect: { x: 20, y: 70, width: 80, height: 30 }, enabled: true, focused: false },
  ];
  assert.equal(safety.validatePendingApproval(recOk).valid, true);

  // 3. 焦点控件偏移 5px（超出 4px 容差）-> focus_changed
  curControls = [
    { role: 'edit', name: '金额', rect: { x: 25, y: 30, width: 100, height: 24 }, enabled: true, focused: true },
  ];
  const rectFail = safety.validatePendingApproval(recOk);
  assert.equal(rectFail.valid, false);
  assert.equal(rectFail.reason, 'focus_changed');

  // 4. 焦点控件名称变化 -> focus_changed
  curControls = [
    { role: 'edit', name: '收款人', rect: { x: 20, y: 30, width: 100, height: 24 }, enabled: true, focused: true },
  ];
  assert.equal(safety.validatePendingApproval(recOk).reason, 'focus_changed');

  // 5. 焦点控件丢失 -> focus_changed
  curControls = [
    { role: 'edit', name: '金额', rect: { x: 20, y: 30, width: 100, height: 24 }, enabled: true, focused: false },
  ];
  assert.equal(safety.validatePendingApproval(recOk).reason, 'focus_changed');

  // 6. 窗口 pid 变化（即使 hwnd 相同）-> window_changed
  curControls = [
    { role: 'edit', name: '金额', rect: { x: 20, y: 30, width: 100, height: 24 }, enabled: true, focused: true },
  ];
  curWin = { hwnd: 500, pid: 9999, title: '主窗口', process: 'other.exe' };
  const winFail = safety.validatePendingApproval(recOk);
  assert.equal(winFail.valid, false);
  assert.equal(winFail.reason, 'window_changed');

  // 7. 超时过期优先返回 expired
  now = 15_000;
  const expFail = safety.validatePendingApproval(recOk);
  assert.equal(expFail.valid, false);
  assert.equal(expFail.reason, 'expired');
});

test('Ctrl+Alt+Esc 全局热键：stub 注册与触发急停、清除审批/中止批、注销及失败只记日志不拖垮 daemon', () => {
  assert.equal(
    EMERGENCY_STOP_HOTKEY_MODIFIERS,
    HOTKEY_MOD.CONTROL | HOTKEY_MOD.ALT | HOTKEY_MOD.NOREPEAT
  );
  assert.equal(EMERGENCY_STOP_HOTKEY_VK, VK_ESCAPE);

  // 1. 正常注册与 stub 触发急停
  const registered = [];
  const unregistered = [];
  const logs = [];
  const warns = [];
  const indicatorStates = [];

  const nativeStub = {
    registerHotKey(opts) {
      registered.push(opts);
      return { ok: true, id: opts.id, hwnd: 0 };
    },
    unregisterHotKey(id) {
      unregistered.push(id);
      return true;
    },
  };

  const safety = new SafetyManager({
    native: nativeStub,
    indicator: {
      setState(s) {
        indicatorStates.push(s);
      },
    },
    logSink: (e) => logs.push(e),
    logger: { warn: (m) => warns.push(m) },
  });

  const regRes = safety.registerEmergencyHotKey();
  assert.equal(regRes.ok, true);
  assert.equal(safety.isEmergencyHotKeyRegistered(), true);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, EMERGENCY_STOP_HOTKEY_ID);
  assert.equal(registered[0].modifiers, EMERGENCY_STOP_HOTKEY_MODIFIERS);
  assert.equal(registered[0].vk, VK_ESCAPE);
  assert.equal(typeof registered[0].onTrigger, 'function');

  // 准备活跃批次与挂起审批
  const abortCtrl = safety.beginBatch();
  safety.createPendingApproval({
    kind: 'act',
    goal: '待审',
    payload: {},
    steps: [],
    highRiskSteps: [0],
  });
  assert.equal(safety.pendingCount(), 1);

  // 触发 Ctrl+Alt+Esc 热键回调 -> 立即急停、中止批次、清审批、记录 stopReason
  registered[0].onTrigger();
  assert.equal(safety.isStopped(), true);
  assert.equal(safety.getStopReason(), STOP_REASONS.HOTKEY);
  assert.equal(abortCtrl.signal.aborted, true);
  assert.equal(safety.pendingCount(), 0);
  assert.equal(indicatorStates[indicatorStates.length - 1], 'stopped');
  assert.ok(
    logs.some((e) => e.tool === 'stop' && e.result === 'stopped' && e.reason === STOP_REASONS.HOTKEY)
  );

  // 恢复后 stopReason 清空
  safety.resume();
  assert.equal(safety.isStopped(), false);
  assert.equal(safety.getStopReason(), null);
  assert.equal(indicatorStates[indicatorStates.length - 1], 'idle');

  // 注销幂等
  assert.equal(safety.unregisterEmergencyHotKey(), true);
  assert.equal(safety.unregisterEmergencyHotKey(), false);
  assert.deepEqual(unregistered, [EMERGENCY_STOP_HOTKEY_ID]);
  assert.equal(warns.length, 0);

  // 2. 热键注册返回失败或抛错：只记日志，不抛错、不拖垮 daemon，Esc 与 /v1/stop 仍可用
  for (const mode of ['return_false', 'throw_error', 'missing_fn']) {
    const failWarns = [];
    const failLogs = [];
    let escDown = false;
    const failNative =
      mode === 'return_false'
        ? {
            registerHotKey: () => ({ ok: false, errorCode: 1409, error: '热键已被占用' }),
            isKeyDown: (vk) => vk === VK_ESCAPE && escDown,
          }
        : mode === 'throw_error'
          ? {
              registerHotKey: () => {
                throw new Error('mock RegisterHotKey throw');
              },
              isKeyDown: (vk) => vk === VK_ESCAPE && escDown,
            }
          : {
              isKeyDown: (vk) => vk === VK_ESCAPE && escDown,
            };

    const failSafety = new SafetyManager({
      native: failNative,
      logSink: (e) => failLogs.push(e),
      logger: { warn: (m) => failWarns.push(m) },
    });

    let res;
    assert.doesNotThrow(() => {
      res = failSafety.registerEmergencyHotKey();
    });
    assert.equal(res.ok, false);
    assert.equal(failSafety.isEmergencyHotKeyRegistered(), false);
    assert.equal(failWarns.length, 1);
    assert.ok(failLogs.some((e) => e.tool === 'hotkey' && e.result === 'register_failed'));

    // Esc 单键急停仍正常工作
    escDown = true;
    assert.equal(failSafety.checkEmergencyStop(), true);
    assert.equal(failSafety.getStopReason(), STOP_REASONS.ESC);
    escDown = false;
    failSafety.resume();
    assert.equal(failSafety.isStopped(), false);
  }
});
