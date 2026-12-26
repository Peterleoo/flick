import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActionRisk,
  classifyBatchRisk,
  SafetyManager,
  sanitizeControl,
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
