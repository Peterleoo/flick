// Adapted patterns from Valen-Team/open-skydive (Apache License 2.0).
// SPDX-License-Identifier: Apache-2.0

import { createNative, INPUT_TYPE, KEYEVENTF, MOUSEEVENTF, VK } from './native.mjs';

const PHYSICAL_GUARD_MODIFIERS = [
  VK.SHIFT,
  VK.CONTROL,
  VK.MENU,
  VK.LWIN,
  VK.RWIN,
];

const KEY_MAP = new Map([
  ['ctrl', VK.CONTROL],
  ['control', VK.CONTROL],
  ['shift', VK.SHIFT],
  ['alt', VK.MENU],
  ['menu', VK.MENU],
  ['win', VK.LWIN],
  ['meta', VK.LWIN],
  ['super', VK.LWIN],
  ['enter', VK.RETURN],
  ['return', VK.RETURN],
  ['tab', VK.TAB],
  ['esc', VK.ESCAPE],
  ['escape', VK.ESCAPE],
  ['space', VK.SPACE],
  ['backspace', VK.BACK],
  ['back', VK.BACK],
  ['delete', VK.DELETE],
  ['del', VK.DELETE],
  ['insert', VK.INSERT],
  ['ins', VK.INSERT],
  ['home', VK.HOME],
  ['end', VK.END],
  ['pageup', VK.PRIOR],
  ['pgup', VK.PRIOR],
  ['pagedown', VK.NEXT],
  ['pgdn', VK.NEXT],
  ['up', VK.UP],
  ['down', VK.DOWN],
  ['left', VK.LEFT],
  ['right', VK.RIGHT],
  ['f1', VK.F1],
  ['f2', VK.F2],
  ['f3', VK.F3],
  ['f4', VK.F4],
  ['f5', VK.F5],
  ['f6', VK.F6],
  ['f7', VK.F7],
  ['f8', VK.F8],
  ['f9', VK.F9],
  ['f10', VK.F10],
  ['f11', VK.F11],
  ['f12', VK.F12],
]);

export const UNICODE_CHUNK_SIZE = 32;
const WHEEL_DELTA = 120;

export class InjectError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'InjectError';
    this.code = code;
    this.details = details;
  }
}

/**
 * 解析按键组合字符串（如 "ctrl+shift+s"）为虚拟键码序列。
 */
export function parseKeyCombo(keysStr) {
  if (typeof keysStr !== 'string' || !keysStr.trim()) {
    throw new InjectError('INVALID_KEY', 'keys 不能为空');
  }
  const parts = keysStr
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new InjectError('INVALID_KEY', 'keys 不能为空');
  }
  const vks = [];
  for (const part of parts) {
    if (KEY_MAP.has(part)) {
      vks.push(KEY_MAP.get(part));
    } else if (/^[a-z0-9]$/.test(part)) {
      vks.push(part.toUpperCase().charCodeAt(0));
    } else {
      throw new InjectError('INVALID_KEY', `不支持的按键名: ${part}`);
    }
  }
  return vks;
}

/**
 * 将物理像素坐标映射为 SendInput 绝对虚拟桌面坐标（0..65535）。
 */
export function toAbsoluteCoords(x, y, virtualRect) {
  const vx = virtualRect?.x ?? 0;
  const vy = virtualRect?.y ?? 0;
  const vw = Math.max(1, virtualRect?.width ?? 1920);
  const vh = Math.max(1, virtualRect?.height ?? 1080);
  const normX = Math.round(((x - vx) * 65535) / Math.max(1, vw - 1));
  const normY = Math.round(((y - vy) * 65535) / Math.max(1, vh - 1));
  return {
    dx: Math.min(65535, Math.max(0, normX)),
    dy: Math.min(65535, Math.max(0, normY)),
  };
}

function makeMouseInput(dx, dy, dwFlags, mouseData = 0) {
  return {
    type: INPUT_TYPE.MOUSE,
    u: {
      mi: {
        dx,
        dy,
        mouseData,
        dwFlags,
        time: 0,
        dwExtraInfo: 0,
      },
    },
  };
}

function makeKeyInput(wVk, wScan, dwFlags) {
  return {
    type: INPUT_TYPE.KEYBOARD,
    u: {
      ki: {
        wVk,
        wScan,
        dwFlags,
        time: 0,
        dwExtraInfo: 0,
      },
    },
  };
}

/**
 * 按 UTF-16 code unit 分片，避免把代理对拆成两半。
 */
export function chunkUnicodeText(text, chunkSize = UNICODE_CHUNK_SIZE) {
  const chunks = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + chunkSize);
    // 若切片末尾落在高代理项（0xD800..0xDBFF），向后延一位保完整代理对
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end++;
      }
    }
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks;
}

/**
 * 创建输入注入器。
 * 集成：Esc 急停、物理修饰键检查、忙碌让行、合成宽限、焦点守卫、部分失败自动释放、Unicode 分片。
 */
export function createInjector({
  native = null,
  safety,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let resolvedNative = native;
  const getNative = () => {
    if (!resolvedNative) {
      resolvedNative = createNative();
    }
    return resolvedNative;
  };

  /**
   * 注入前守卫：检查 Esc 急停、物理修饰键、忙碌让行。
   */
  function assertReadyToInject({ checkModifiers = true } = {}) {
    if (safety?.checkEmergencyStop()) {
      throw new InjectError('STOPPED', 'daemon 处于急停状态，拒绝注入');
    }
    const n = getNative();
    if (n.isKeyDown(VK.ESCAPE)) {
      safety?.stop({ clear: true, reason: 'esc_held_before_inject' });
      throw new InjectError('STOPPED', '检测到 Esc 被按住，立即急停');
    }
    if (checkModifiers) {
      for (const vk of PHYSICAL_GUARD_MODIFIERS) {
        if (n.isKeyDown(vk)) {
          throw new InjectError('MODIFIER_HELD', '检测到物理修饰键被按住，拒绝注入', { vk });
        }
      }
    }
    const busyState = safety?.isUserBusy();
    if (busyState?.busy) {
      throw new InjectError('BUSY', '检测到用户手动输入，忙碌让行', busyState);
    }
  }

  /**
   * 焦点守卫（前台窗口 + 子焦点双核对）。
   */
  function assertFocusGuard(expectedFocus) {
    if (!expectedFocus) return;
    const n = getNative();
    const fg = n.getForegroundWindow();
    if (!fg || (expectedFocus.hwnd && fg.hwnd !== expectedFocus.hwnd)) {
      throw new InjectError('FOCUS_MISMATCH', '前台窗口已变化，焦点守卫阻止输入', {
        expectedHwnd: expectedFocus.hwnd,
        actualHwnd: fg?.hwnd ?? 0,
      });
    }
    if (expectedFocus.hwndFocus) {
      const focused = n.getFocusedWindow(fg.hwnd);
      if (focused.hwndFocus && focused.hwndFocus !== expectedFocus.hwndFocus) {
        throw new InjectError('FOCUS_MISMATCH', '窗口子焦点已变化，焦点守卫阻止输入', {
          expectedFocus: expectedFocus.hwndFocus,
          actualFocus: focused.hwndFocus,
        });
      }
    }
  }

  /**
   * 包装 SendInput：前后标注合成宽限窗口，校验发送完整性。
   */
  function sendBatchWithGrace(inputs) {
    const n = getNative();
    safety?.markSyntheticStart(n.getTickCount());
    try {
      const sent = n.sendInputs(inputs);
      safety?.markSyntheticEnd(n.getTickCount());
      if (sent !== inputs.length) {
        throw new InjectError(
          'PARTIAL_SEND',
          `SendInput 仅发送 ${sent}/${inputs.length} 条事件`,
          { sent, expected: inputs.length }
        );
      }
      return sent;
    } catch (err) {
      safety?.markSyntheticEnd(n.getTickCount());
      throw err;
    }
  }

  /**
   * 部分失败兜底释放：按逆序发送 KEYUP / MOUSEUP，防止键位卡死。
   */
  function releaseHeld(heldKeys, heldMouseUpFlags) {
    const releaseInputs = [];
    for (let i = heldKeys.length - 1; i >= 0; i--) {
      releaseInputs.push(makeKeyInput(heldKeys[i], 0, KEYEVENTF.KEYUP));
    }
    for (const flag of heldMouseUpFlags) {
      releaseInputs.push(makeMouseInput(0, 0, flag));
    }
    if (releaseInputs.length === 0) return;
    const n = getNative();
    try {
      safety?.markSyntheticStart(n.getTickCount());
      n.sendInputs(releaseInputs);
    } catch {
      // 尽最大努力释放
    } finally {
      safety?.markSyntheticEnd(n.getTickCount());
    }
  }

  function buildMoveInput(x, y) {
    const vRect = getNative().getVirtualScreenRect();
    const { dx, dy } = toAbsoluteCoords(x, y, vRect);
    return makeMouseInput(
      dx,
      dy,
      MOUSEEVENTF.MOVE | MOUSEEVENTF.ABSOLUTE | MOUSEEVENTF.VIRTUALDESK
    );
  }

  return {
    async move(x, y) {
      assertReadyToInject();
      sendBatchWithGrace([buildMoveInput(x, y)]);
    },

    async click(x, y, { button = 'left', count = 1 } = {}) {
      assertReadyToInject();
      const downFlag = button === 'right' ? MOUSEEVENTF.RIGHTDOWN : MOUSEEVENTF.LEFTDOWN;
      const upFlag = button === 'right' ? MOUSEEVENTF.RIGHTUP : MOUSEEVENTF.LEFTUP;
      const moveIn = buildMoveInput(x, y);

      for (let i = 0; i < count; i++) {
        if (i > 0) {
          await sleepFn(40);
          assertReadyToInject();
        }
        const heldMouse = [upFlag];
        try {
          sendBatchWithGrace([moveIn, makeMouseInput(0, 0, downFlag)]);
          sendBatchWithGrace([makeMouseInput(0, 0, upFlag)]);
          heldMouse.length = 0;
        } catch (err) {
          releaseHeld([], heldMouse);
          throw err;
        }
      }
    },

    async type(text, { expectedFocus = null } = {}) {
      if (typeof text !== 'string') {
        throw new InjectError('INVALID_TEXT', 'type text 必须为字符串');
      }
      assertReadyToInject();
      assertFocusGuard(expectedFocus);
      if (text.length === 0) return;

      const normalized = text.replace(/\r\n/g, '\n');
      const chunks = chunkUnicodeText(normalized, UNICODE_CHUNK_SIZE);

      for (let idx = 0; idx < chunks.length; idx++) {
        if (idx > 0) {
          await sleepFn(10);
          assertReadyToInject();
          assertFocusGuard(expectedFocus);
        }
        const chunk = chunks[idx];
        const inputs = [];
        for (let i = 0; i < chunk.length; i++) {
          const ch = chunk[i];
          if (ch === '\n') {
            inputs.push(makeKeyInput(VK.RETURN, 0, 0));
            inputs.push(makeKeyInput(VK.RETURN, 0, KEYEVENTF.KEYUP));
          } else if (ch === '\t') {
            inputs.push(makeKeyInput(VK.TAB, 0, 0));
            inputs.push(makeKeyInput(VK.TAB, 0, KEYEVENTF.KEYUP));
          } else {
            const codeUnit = chunk.charCodeAt(i);
            inputs.push(makeKeyInput(0, codeUnit, KEYEVENTF.UNICODE));
            inputs.push(makeKeyInput(0, codeUnit, KEYEVENTF.UNICODE | KEYEVENTF.KEYUP));
          }
        }
        sendBatchWithGrace(inputs);
      }
    },

    async key(keysStr, { expectedFocus = null } = {}) {
      const vks = parseKeyCombo(keysStr);
      assertReadyToInject();
      assertFocusGuard(expectedFocus);

      const heldKeys = [];
      try {
        // 逐个按下所有键（修饰键在前，主键在后），一旦某步失败由 catch 逆序释放已按下键
        for (const vk of vks) {
          sendBatchWithGrace([makeKeyInput(vk, 0, 0)]);
          heldKeys.push(vk);
        }
        // 逆序释放
        while (heldKeys.length > 0) {
          const vk = heldKeys.pop();
          sendBatchWithGrace([makeKeyInput(vk, 0, KEYEVENTF.KEYUP)]);
        }
      } catch (err) {
        releaseHeld(heldKeys, []);
        throw err;
      }
    },

    async scroll({ dx = 0, dy = 0, x, y } = {}) {
      assertReadyToInject();
      const inputs = [];
      if (typeof x === 'number' && typeof y === 'number') {
        inputs.push(buildMoveInput(x, y));
      }
      if (dy !== 0) {
        const delta = Math.round(dy * WHEEL_DELTA) >>> 0;
        inputs.push(makeMouseInput(0, 0, MOUSEEVENTF.WHEEL, delta));
      }
      if (dx !== 0) {
        const delta = Math.round(dx * WHEEL_DELTA) >>> 0;
        inputs.push(makeMouseInput(0, 0, MOUSEEVENTF.HWHEEL, delta));
      }
      if (inputs.length > 0) {
        sendBatchWithGrace(inputs);
      }
    },

    async drag({ from, to, steps = 8 } = {}) {
      assertReadyToInject();
      const stepCount = Math.max(1, Math.min(30, Math.floor(steps)));
      const heldMouse = [];
      try {
        sendBatchWithGrace([buildMoveInput(from.x, from.y), makeMouseInput(0, 0, MOUSEEVENTF.LEFTDOWN)]);
        heldMouse.push(MOUSEEVENTF.LEFTUP);

        for (let s = 1; s <= stepCount; s++) {
          await sleepFn(12);
          // 拖拽期间只查急停和忙碌（此时合成左键按下不算物理修饰键）
          assertReadyToInject({ checkModifiers: false });
          const ratio = s / stepCount;
          const cx = Math.round(from.x + (to.x - from.x) * ratio);
          const cy = Math.round(from.y + (to.y - from.y) * ratio);
          sendBatchWithGrace([buildMoveInput(cx, cy)]);
        }

        sendBatchWithGrace([makeMouseInput(0, 0, MOUSEEVENTF.LEFTUP)]);
        heldMouse.length = 0;
      } catch (err) {
        releaseHeld([], heldMouse);
        throw err;
      }
    },
  };
}
