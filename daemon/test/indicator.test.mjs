import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBannerPosition,
  computeBorderRects,
  computeIndicatorView,
  createIndicator,
  DEFAULT_BORDER_THICKNESS_PX,
  formatBannerText,
  formatTrayTooltip,
  INDICATOR_COLORS,
  MAX_TRAY_TOOLTIP_LENGTH,
  OVERLAY_EX_STYLE,
  truncateGoal,
  WS_EX,
} from '../src/indicator.mjs';
import { createNative } from '../src/native.mjs';
import { SafetyManager, VK_ESCAPE } from '../src/safety.mjs';
import { createObserver } from '../src/observe.mjs';
import { createInjector } from '../src/inject.mjs';
import { createActRunner } from '../src/act.mjs';
import { createWindowManager } from '../src/window.mjs';
import { createDaemonServer, listenDaemonServer } from '../src/server.mjs';

function createNativeIndicatorStub({ throwOn = new Set() } = {}) {
  const calls = [];
  let nextHwnd = 1000;

  function maybeThrow(name) {
    if (throwOn.has(name) || throwOn.has('*')) {
      throw new Error(`mock win32 failure: ${name}`);
    }
  }

  return {
    calls,
    native: {
      getPrimaryScreenInfo() {
        calls.push({ op: 'getPrimaryScreenInfo' });
        maybeThrow('getPrimaryScreenInfo');
        return {
          x: 0,
          y: 0,
          width: 1920,
          height: 1080,
          workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        };
      },
      createTrayIcon(opts) {
        calls.push({ op: 'createTrayIcon', opts });
        maybeThrow('createTrayIcon');
        return { hwnd: ++nextHwnd, id: opts.id, hIcon: 9001, ownedIcon: true };
      },
      updateTrayIcon(handle, opts) {
        calls.push({ op: 'updateTrayIcon', handleId: handle.id, opts });
        maybeThrow('updateTrayIcon');
        return true;
      },
      removeTrayIcon(handle) {
        calls.push({ op: 'removeTrayIcon', handleId: handle.id });
        maybeThrow('removeTrayIcon');
        return true;
      },
      createOverlayWindow(opts) {
        const hwnd = ++nextHwnd;
        calls.push({ op: 'createOverlayWindow', hwnd, opts });
        maybeThrow('createOverlayWindow');
        return hwnd;
      },
      renderSolidOverlay(hwnd, opts) {
        calls.push({ op: 'renderSolidOverlay', hwnd, opts });
        maybeThrow('renderSolidOverlay');
        return true;
      },
      renderBannerOverlay(hwnd, opts) {
        calls.push({ op: 'renderBannerOverlay', hwnd, opts });
        maybeThrow('renderBannerOverlay');
        return true;
      },
      hideOverlayWindow(hwnd) {
        calls.push({ op: 'hideOverlayWindow', hwnd });
        maybeThrow('hideOverlayWindow');
        return true;
      },
      destroyOverlayWindow(hwnd) {
        calls.push({ op: 'destroyOverlayWindow', hwnd });
        maybeThrow('destroyOverlayWindow');
        return true;
      },
      pumpMessages() {
        calls.push({ op: 'pumpMessages' });
        maybeThrow('pumpMessages');
        return 0;
      },
    },
  };
}

test('纯逻辑：goal 截断、空白归一化、代理对不拆断与小浮窗/托盘文案', () => {
  // 空值与纯空白
  assert.equal(truncateGoal(''), '');
  assert.equal(truncateGoal('   \n\t  '), '');
  assert.equal(truncateGoal(null), '');
  assert.equal(truncateGoal(undefined), '');

  // 空白归一化与长度截断
  assert.equal(truncateGoal('  打开\n\t浏览器   搜索  ', 20), '打开 浏览器 搜索');
  const longGoal = '甲乙丙丁戊己庚辛壬癸'.repeat(6);
  const truncated = truncateGoal(longGoal, 12);
  assert.equal(Array.from(truncated).length, 12);
  assert.equal(truncated.endsWith('…'), true);

  // Emoji 代理对不被拆断
  const emojiGoal = '😀'.repeat(10);
  const emojiCut = truncateGoal(emojiGoal, 5);
  assert.equal(emojiCut, '😀😀😀😀…');

  // 小浮窗文案：goal 为空固定「Flick 执行中 · 按 Esc 急停」
  assert.equal(formatBannerText('acting', ''), 'Flick 执行中 · 按 Esc 急停');
  assert.equal(formatBannerText('acting', '   '), 'Flick 执行中 · 按 Esc 急停');
  assert.equal(formatBannerText('acting', '整理下载目录'), '整理下载目录 · 按 Esc 急停');
  assert.equal(formatBannerText('approval', ''), 'Flick 待审批 · 按 Esc 急停');
  assert.equal(formatBannerText('approval', '点击提交'), '待审批: 点击提交 · 按 Esc 急停');
  assert.equal(formatBannerText('idle', 'anything'), '');
  assert.equal(formatBannerText('stopped', 'anything'), '');

  // 托盘 tooltip 状态区分且永不超过 127 个 UTF-16 码元
  assert.equal(formatTrayTooltip('idle'), 'Flick - 空闲');
  assert.equal(formatTrayTooltip('acting'), 'Flick - 执行中');
  assert.equal(formatTrayTooltip('acting', '写文档'), 'Flick - 执行中: 写文档');
  assert.equal(formatTrayTooltip('approval', '删除文件'), 'Flick - 待审批: 删除文件');
  assert.equal(formatTrayTooltip('stopped'), 'Flick - 急停');

  const hugeTooltip = formatTrayTooltip('acting', '超长目标😀'.repeat(50));
  assert.ok(hugeTooltip.length <= MAX_TRAY_TOOLTIP_LENGTH);
});

test('纯逻辑：视图状态机、overlay 扩展样式、四边矩形与右下角避开任务栏坐标', () => {
  // 必须严格包含 5 个 click-through / 不抢焦点 / 不进任务栏样式位
  const expectedEx =
    WS_EX.LAYERED | WS_EX.TRANSPARENT | WS_EX.TOPMOST | WS_EX.TOOLWINDOW | WS_EX.NOACTIVATE;
  assert.equal(OVERLAY_EX_STYLE, expectedEx);

  const idleView = computeIndicatorView('idle');
  assert.equal(idleView.tray.visible, true);
  assert.equal(idleView.border.visible, false);
  assert.equal(idleView.banner.visible, false);

  const actingView = computeIndicatorView('acting', '填写表格');
  assert.equal(actingView.border.visible, true);
  assert.equal(actingView.border.thicknessPx, DEFAULT_BORDER_THICKNESS_PX);
  assert.equal(actingView.border.exStyle, OVERLAY_EX_STYLE);
  assert.deepEqual(actingView.border.colorRgb, INDICATOR_COLORS.acting);
  assert.equal(actingView.banner.visible, true);
  assert.equal(actingView.banner.text, '填写表格 · 按 Esc 急停');

  const approvalView = computeIndicatorView('approval', '确认支付');
  assert.equal(approvalView.border.visible, true);
  assert.deepEqual(approvalView.border.colorRgb, INDICATOR_COLORS.approval);
  assert.notDeepEqual(approvalView.border.colorRgb, actingView.border.colorRgb);
  assert.equal(approvalView.banner.visible, true);

  const stoppedView = computeIndicatorView('stopped');
  assert.equal(stoppedView.border.visible, false);
  assert.equal(stoppedView.banner.visible, false);
  assert.deepEqual(stoppedView.tray.colorRgb, INDICATOR_COLORS.stopped);

  assert.throws(() => computeIndicatorView('unknown_state'), RangeError);

  // 四边边框矩形互不重叠且完整包住 1920x1080
  const rects = computeBorderRects({ x: 0, y: 0, width: 1920, height: 1080 }, 4);
  assert.deepEqual(rects, [
    { edge: 'top', x: 0, y: 0, width: 1920, height: 4 },
    { edge: 'bottom', x: 0, y: 1076, width: 1920, height: 4 },
    { edge: 'left', x: 0, y: 4, width: 4, height: 1072 },
    { edge: 'right', x: 1916, y: 4, width: 4, height: 1072 },
  ]);

  // 右下角避开底部 40px 任务栏（workArea.height = 1040）
  const pos = computeBannerPosition({ x: 0, y: 0, width: 1920, height: 1040 }, 300, 40, 16);
  assert.deepEqual(pos, { x: 1604, y: 984 });
});

test('createIndicator 生命周期：托盘常驻、状态转换复用窗口、退出销毁资源', () => {
  const { native, calls } = createNativeIndicatorStub();
  const warns = [];
  const indicator = createIndicator({
    native,
    logger: { warn: (m) => warns.push(m) },
    pumpIntervalMs: 0,
  });

  // 1. 启动即注册空闲托盘
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(calls.filter((c) => c.op === 'createTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'createOverlayWindow').length, 0);

  // 2. 进入 acting：创建 4 个边框窗 + 1 个小浮窗，样式全为 OVERLAY_EX_STYLE
  indicator.setState('acting', '导出报表');
  assert.equal(indicator.getState().state, 'acting');
  const createdWindows = calls.filter((c) => c.op === 'createOverlayWindow');
  assert.equal(createdWindows.length, 5);
  for (const w of createdWindows) {
    assert.equal(w.opts.exStyle, OVERLAY_EX_STYLE);
  }
  const solidDraws = calls.filter((c) => c.op === 'renderSolidOverlay');
  assert.equal(solidDraws.length, 4);
  assert.deepEqual(solidDraws[0].opts.colorRgb, INDICATOR_COLORS.acting);
  const bannerDraws = calls.filter((c) => c.op === 'renderBannerOverlay');
  assert.equal(bannerDraws.length, 1);
  assert.equal(bannerDraws[0].opts.text, '导出报表 · 按 Esc 急停');

  // 3. 切到 approval：复用既有 5 个窗口，边框与浮窗变橙色
  indicator.setState('approval', '点击删除');
  assert.equal(calls.filter((c) => c.op === 'createOverlayWindow').length, 5);
  const lastSolid = calls.filter((c) => c.op === 'renderSolidOverlay').slice(-1)[0];
  assert.deepEqual(lastSolid.opts.colorRgb, INDICATOR_COLORS.approval);

  // 4. 回到 idle：隐藏 5 个窗口，托盘文案切回空闲
  indicator.setState('idle');
  assert.equal(calls.filter((c) => c.op === 'hideOverlayWindow').length, 5);
  const lastTrayUpdate = calls.filter((c) => c.op === 'updateTrayIcon').slice(-1)[0];
  assert.equal(lastTrayUpdate.opts.tooltip, 'Flick - 空闲');

  // 5. 非法状态忽略不抛错并记告警
  indicator.setState('invalid');
  assert.equal(indicator.getState().state, 'idle');
  assert.equal(warns.length, 1);

  // 6. dispose 幂等：移除托盘并销毁全部 5 个窗口
  indicator.dispose();
  indicator.dispose();
  assert.equal(calls.filter((c) => c.op === 'removeTrayIcon').length, 1);
  assert.equal(calls.filter((c) => c.op === 'destroyOverlayWindow').length, 5);

  // dispose 后 setState 为空操作
  const countBefore = calls.length;
  indicator.setState('acting', '不应该触发');
  assert.equal(calls.length, countBefore);
});

test('Win32 调用失败只记日志绝不抛错（含全失败 stub 与非 win32 原生对象）', () => {
  const { native } = createNativeIndicatorStub({ throwOn: new Set(['*']) });
  const warns = [];
  const logger = { warn: (m) => warns.push(m) };

  assert.doesNotThrow(() => {
    const indicator = createIndicator({ native, logger, pumpIntervalMs: 0 });
    indicator.setState('acting', '测试容错');
    indicator.setState('approval', '高风险');
    indicator.setState('stopped');
    indicator.setState('idle');
    indicator.dispose();
  });
  assert.ok(warns.length > 0, '失败应记录告警日志');

  // 在非 win32 平台上直接传入真实 createNative() 也绝不抛错
  if (process.platform !== 'win32') {
    const nonWinWarns = [];
    assert.doesNotThrow(() => {
      const indicator = createIndicator({
        native: createNative(),
        logger: { warn: (m) => nonWinWarns.push(m) },
        pumpIntervalMs: 0,
      });
      indicator.setState('acting', '跨平台安全');
      indicator.setState('idle');
      indicator.dispose();
    });
    assert.ok(nonWinWarns.length > 0);
  }
});

test('接线验证：act / dryRun / 高风险挂起 / approve 批准与拒绝 / Esc 急停 / stop-resume', async () => {
  const token = 'indicator-wire-test-token-0123456789';
  const transitions = [];
  let escPressed = false;

  const stubControls = [
    { role: 'button', name: '下一步', rect: { x: 10, y: 10, width: 80, height: 30 }, enabled: true, focused: false },
    { role: 'button', name: '确认支付', rect: { x: 10, y: 50, width: 80, height: 30 }, enabled: true, focused: false },
  ];
  const winInfo = {
    hwnd: 500,
    pid: 1234,
    title: '测试窗口',
    process: 'demo.exe',
    rect: { x: 0, y: 0, width: 800, height: 600 },
    foreground: true,
  };

  // 使用一个会抛错的 Win32 底层 stub 验证即使 UI 挂了也不拖垮 act 主流程
  const failingUi = createNativeIndicatorStub({ throwOn: new Set(['renderSolidOverlay']) });
  const warns = [];
  const realIndicator = createIndicator({
    native: failingUi.native,
    logger: { warn: (m) => warns.push(m) },
    pumpIntervalMs: 0,
  });

  // 包装记录所有状态转换，同时真实驱动 realIndicator
  const indicator = {
    setState(state, goal = '') {
      transitions.push({ state, goal });
      return realIndicator.setState(state, goal);
    },
    getState: () => realIndicator.getState(),
    dispose: () => realIndicator.dispose(),
  };

  const native = {
    ...failingUi.native,
    getTickCount: () => 50000,
    getLastInputTime: () => 1000,
    isKeyDown: (vk) => vk === VK_ESCAPE && escPressed,
    wasKeyPressed: (vk) => {
      if (vk !== VK_ESCAPE) return false;
      const hit = escPressed;
      escPressed = false;
      return hit;
    },
    getForegroundWindow: () => winInfo,
    getFocusedWindow: () => ({ hwnd: 500, hwndActive: 500, hwndFocus: 501 }),
    getWindowInfo: (h) => (h === 500 ? winInfo : null),
    listWindows: () => [winInfo],
    focusWindow: () => true,
    closeWindow: () => true,
    getVirtualScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    sendInputs: (inputs) => inputs.length,
  };

  const safety = new SafetyManager({ native, indicator });
  const uia = { snapshot: () => ({ controls: stubControls, truncated: false }) };
  const observer = createObserver({ native, uia, safety });
  const injector = createInjector({ native, safety, sleepFn: async () => {} });
  const actRunner = createActRunner({
    observer,
    injector,
    safety,
    native,
    indicator,
    sleepFn: async () => {},
  });
  const windowManager = createWindowManager({ native, safety });
  const server = createDaemonServer({
    token,
    safety,
    observer,
    actRunner,
    windowManager,
    indicator,
  });

  const addr = await listenDaemonServer(server, { bind: '127.0.0.1', port: 0 });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    // 预观察加载 c1/c2
    await fetch(`${baseUrl}/v1/observe`, { method: 'POST', headers, body: '{}' });

    // 1. dryRun（含高风险动作）：绝不触发 acting 或 approval
    transitions.length = 0;
    const dryRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '预演支付',
        dryRun: true,
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(dryRes.status, 200);
    assert.deepEqual(transitions, []);

    // 2. 普通 act：acting(goal) -> idle（且即使 renderSolidOverlay 抛错，act 仍 ok:true）
    transitions.length = 0;
    const normalRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '点下一步',
        actions: [{ type: 'click', target: { control: 'c1' } }],
      }),
    });
    assert.equal(normalRes.status, 200);
    assert.equal((await normalRes.json()).ok, true);
    assert.deepEqual(transitions, [
      { state: 'acting', goal: '点下一步' },
      { state: 'idle', goal: '' },
    ]);
    assert.ok(warns.length > 0, '边框渲染失败应被记录但不影响 act 返回成功');

    // 3. 高风险挂起 -> approval -> 拒绝 -> idle
    transitions.length = 0;
    const highRes1 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '高风险支付1',
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(highRes1.status, 202);
    const batchId1 = (await highRes1.json()).pendingApproval.batchId;
    assert.deepEqual(transitions, [{ state: 'approval', goal: '高风险支付1' }]);

    const rejRes = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: batchId1, approve: false }),
    });
    assert.equal(rejRes.status, 200);
    assert.deepEqual(transitions, [
      { state: 'approval', goal: '高风险支付1' },
      { state: 'idle', goal: '' },
    ]);

    // 4. 高风险挂起 -> approval -> 批准执行 -> acting -> idle
    transitions.length = 0;
    const highRes2 = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '高风险支付2',
        actions: [{ type: 'click', target: { control: 'c2' } }],
      }),
    });
    assert.equal(highRes2.status, 202);
    const batchId2 = (await highRes2.json()).pendingApproval.batchId;

    const appRes = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: batchId2, approve: true }),
    });
    assert.equal(appRes.status, 200);
    assert.deepEqual(transitions, [
      { state: 'approval', goal: '高风险支付2' },
      { state: 'acting', goal: '高风险支付2' },
      { state: 'idle', goal: '' },
    ]);

    // 5. 高风险 window:close -> approval -> 批准 -> acting -> idle
    transitions.length = 0;
    const closeRes = await fetch(`${baseUrl}/v1/window`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'close', target: '500:1234', goal: '关闭演示窗口' }),
    });
    assert.equal(closeRes.status, 202);
    const closeBatchId = (await closeRes.json()).pendingApproval.batchId;
    const approveClose = await fetch(`${baseUrl}/v1/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchId: closeBatchId, approve: true }),
    });
    assert.equal(approveClose.status, 200);
    assert.deepEqual(transitions, [
      { state: 'approval', goal: '关闭演示窗口' },
      { state: 'acting', goal: '关闭演示窗口' },
      { state: 'idle', goal: '' },
    ]);

    // 6. 执行中触发 Esc 急停：act 结束后保持 stopped（不误回 idle），resume 后回 idle
    transitions.length = 0;
    const origClick = injector.click.bind(injector);
    injector.click = async (...args) => {
      await origClick(...args);
      escPressed = true; // 第 1 步后按下 Esc
    };
    const escRes = await fetch(`${baseUrl}/v1/act`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        goal: '会被急停中断',
        actions: [
          { type: 'click', target: { control: 'c1' } },
          { type: 'wait', ms: 50 },
        ],
      }),
    });
    assert.equal(escRes.status, 200);
    const escBody = await escRes.json();
    assert.equal(escBody.stopped, true);
    assert.equal(indicator.getState().state, 'stopped');
    assert.equal(transitions[0].state, 'acting');
    assert.equal(transitions[transitions.length - 1].state, 'stopped');

    // resume -> idle
    transitions.length = 0;
    const resumeRes = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(resumeRes.status, 200);
    assert.deepEqual(transitions, [{ state: 'idle', goal: '' }]);

    // 7. /v1/stop -> stopped，/v1/resume -> idle
    transitions.length = 0;
    const stopRes = await fetch(`${baseUrl}/v1/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clear: true }),
    });
    assert.equal(stopRes.status, 200);
    const resumeRes2 = await fetch(`${baseUrl}/v1/resume`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    assert.equal(resumeRes2.status, 200);
    assert.deepEqual(transitions, [
      { state: 'stopped', goal: '' },
      { state: 'idle', goal: '' },
    ]);
  } finally {
    indicator.dispose();
    await new Promise((r) => server.close(r));
  }
});
