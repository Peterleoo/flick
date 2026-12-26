import { createRequire } from 'node:module';
import path from 'node:path';

// 常用虚拟键码（Win32 VK_*）
export const VK = Object.freeze({
  BACK: 0x08,
  TAB: 0x09,
  RETURN: 0x0d,
  SHIFT: 0x10,
  CONTROL: 0x11,
  MENU: 0x12, // Alt
  PAUSE: 0x13,
  CAPITAL: 0x14,
  ESCAPE: 0x1b,
  SPACE: 0x20,
  PRIOR: 0x21, // PageUp
  NEXT: 0x22, // PageDown
  END: 0x23,
  HOME: 0x24,
  LEFT: 0x25,
  UP: 0x26,
  RIGHT: 0x27,
  DOWN: 0x28,
  SNAPSHOT: 0x2c,
  INSERT: 0x2d,
  DELETE: 0x2e,
  LWIN: 0x5b,
  RWIN: 0x5c,
  F1: 0x70,
  F2: 0x71,
  F3: 0x72,
  F4: 0x73,
  F5: 0x74,
  F6: 0x75,
  F7: 0x76,
  F8: 0x77,
  F9: 0x78,
  F10: 0x79,
  F11: 0x7a,
  F12: 0x7b,
});

export const INPUT_TYPE = Object.freeze({
  MOUSE: 0,
  KEYBOARD: 1,
  HARDWARE: 2,
});

export const MOUSEEVENTF = Object.freeze({
  MOVE: 0x0001,
  LEFTDOWN: 0x0002,
  LEFTUP: 0x0004,
  RIGHTDOWN: 0x0008,
  RIGHTUP: 0x0010,
  MIDDLEDOWN: 0x0020,
  MIDDLEUP: 0x0040,
  WHEEL: 0x0800,
  HWHEEL: 0x1000,
  VIRTUALDESK: 0x4000,
  ABSOLUTE: 0x8000,
});

export const KEYEVENTF = Object.freeze({
  EXTENDEDKEY: 0x0001,
  KEYUP: 0x0002,
  UNICODE: 0x0004,
  SCANCODE: 0x0008,
});

const WM_CLOSE = 0x0010;
const SW_RESTORE = 9;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;
const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;
const DIB_RGB_COLORS = 0;
const BI_RGB = 0;

let cachedBindings = null;

/**
 * 懒加载 koffi 与 Win32 DLL 绑定。非 win32 平台仅在调用时抛错，import 不报错。
 */
export function ensureWin32Bindings() {
  if (cachedBindings) return cachedBindings;
  if (process.platform !== 'win32') {
    throw new Error(`native Win32 绑定仅支持 win32 平台，当前为 ${process.platform}`);
  }
  const require = createRequire(import.meta.url);
  const koffi = require('koffi');

  const RECT = koffi.struct('RECT', {
    left: 'int32',
    top: 'int32',
    right: 'int32',
    bottom: 'int32',
  });

  const LASTINPUTINFO = koffi.struct('LASTINPUTINFO', {
    cbSize: 'uint32',
    dwTime: 'uint32',
  });

  const GUITHREADINFO = koffi.struct('GUITHREADINFO', {
    cbSize: 'uint32',
    flags: 'uint32',
    hwndActive: 'uintptr',
    hwndFocus: 'uintptr',
    hwndCapture: 'uintptr',
    hwndMenuOwner: 'uintptr',
    hwndMoveSize: 'uintptr',
    hwndCaret: 'uintptr',
    rcCaret: RECT,
  });

  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'int32',
    dy: 'int32',
    mouseData: 'uint32',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr',
  });

  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16',
    wScan: 'uint16',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr',
  });

  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', {
    uMsg: 'uint32',
    wParamL: 'uint16',
    wParamH: 'uint16',
  });

  const INPUT_UNION = koffi.union('INPUT_UNION', {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT,
  });

  const INPUT = koffi.struct('INPUT', {
    type: 'uint32',
    u: INPUT_UNION,
  });

  const BITMAPINFOHEADER = koffi.struct('BITMAPINFOHEADER', {
    biSize: 'uint32',
    biWidth: 'int32',
    biHeight: 'int32',
    biPlanes: 'uint16',
    biBitCount: 'uint16',
    biCompression: 'uint32',
    biSizeImage: 'uint32',
    biXPelsPerMeter: 'int32',
    biYPelsPerMeter: 'int32',
    biClrUsed: 'uint32',
    biClrImportant: 'uint32',
  });

  const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(uintptr hwnd, intptr lParam)');

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const gdi32 = koffi.load('gdi32.dll');

  const api = {
    koffi,
    types: {
      RECT,
      LASTINPUTINFO,
      GUITHREADINFO,
      INPUT,
      BITMAPINFOHEADER,
      EnumWindowsProc,
    },
    user32: {
      SetProcessDpiAwarenessContext: (() => {
        try {
          return user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr value)');
        } catch {
          return null;
        }
      })(),
      SetProcessDPIAware: user32.func('bool __stdcall SetProcessDPIAware()'),
      GetLastInputInfo: user32.func('bool __stdcall GetLastInputInfo(_Inout_ LASTINPUTINFO *plii)'),
      GetAsyncKeyState: user32.func('int16 __stdcall GetAsyncKeyState(int vKey)'),
      GetForegroundWindow: user32.func('uintptr __stdcall GetForegroundWindow()'),
      GetWindowThreadProcessId: user32.func(
        'uint32 __stdcall GetWindowThreadProcessId(uintptr hWnd, _Out_ uint32 *lpdwProcessId)'
      ),
      GetGUIThreadInfo: user32.func(
        'bool __stdcall GetGUIThreadInfo(uint32 idThread, _Inout_ GUITHREADINFO *pgui)'
      ),
      GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(uintptr hWnd)'),
      GetWindowTextW: user32.func(
        'int __stdcall GetWindowTextW(uintptr hWnd, _Out_ uint16 *lpString, int nMaxCount)'
      ),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(uintptr hWnd)'),
      IsIconic: user32.func('bool __stdcall IsIconic(uintptr hWnd)'),
      IsWindow: user32.func('bool __stdcall IsWindow(uintptr hWnd)'),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(uintptr hWnd, _Out_ RECT *lpRect)'),
      EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc *lpEnumFunc, intptr lParam)'),
      ShowWindow: user32.func('bool __stdcall ShowWindow(uintptr hWnd, int nCmdShow)'),
      SetForegroundWindow: user32.func('bool __stdcall SetForegroundWindow(uintptr hWnd)'),
      BringWindowToTop: user32.func('bool __stdcall BringWindowToTop(uintptr hWnd)'),
      PostMessageW: user32.func(
        'bool __stdcall PostMessageW(uintptr hWnd, uint32 Msg, uintptr wParam, intptr lParam)'
      ),
      GetSystemMetrics: user32.func('int __stdcall GetSystemMetrics(int nIndex)'),
      SendInput: user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)'),
      GetDC: user32.func('uintptr __stdcall GetDC(uintptr hWnd)'),
      ReleaseDC: user32.func('int __stdcall ReleaseDC(uintptr hWnd, uintptr hDC)'),
    },
    kernel32: {
      GetTickCount: kernel32.func('uint32 __stdcall GetTickCount()'),
      OpenProcess: kernel32.func(
        'uintptr __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)'
      ),
      QueryFullProcessImageNameW: kernel32.func(
        'bool __stdcall QueryFullProcessImageNameW(uintptr hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)'
      ),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(uintptr hObject)'),
    },
    dwmapi: {
      DwmGetWindowAttribute: dwmapi.func(
        'int32 __stdcall DwmGetWindowAttribute(uintptr hwnd, uint32 dwAttribute, _Out_ RECT *pvAttribute, uint32 cbAttribute)'
      ),
    },
    gdi32: {
      CreateCompatibleDC: gdi32.func('uintptr __stdcall CreateCompatibleDC(uintptr hdc)'),
      DeleteDC: gdi32.func('bool __stdcall DeleteDC(uintptr hdc)'),
      CreateCompatibleBitmap: gdi32.func(
        'uintptr __stdcall CreateCompatibleBitmap(uintptr hdc, int cx, int cy)'
      ),
      SelectObject: gdi32.func('uintptr __stdcall SelectObject(uintptr hdc, uintptr h)'),
      DeleteObject: gdi32.func('bool __stdcall DeleteObject(uintptr ho)'),
      BitBlt: gdi32.func(
        'bool __stdcall BitBlt(uintptr hdc, int x, int y, int cx, int cy, uintptr hdcSrc, int x1, int y1, uint32 rop)'
      ),
      GetDIBits: gdi32.func(
        'int __stdcall GetDIBits(uintptr hdc, uintptr hbm, uint32 start, uint32 cLines, _Out_ uint8 *lpvBits, _Inout_ BITMAPINFOHEADER *lpbmi, uint32 usage)'
      ),
    },
  };

  cachedBindings = api;
  return api;
}

/**
 * 将宽字符 uint16 缓冲区解码为 JS 字符串（遇 0 终止）。
 */
function decodeUtf16(u16Array, maxLen) {
  let len = 0;
  const limit = maxLen ?? u16Array.length;
  while (len < limit && u16Array[len] !== 0) len++;
  return Buffer.from(u16Array.buffer, u16Array.byteOffset, len * 2).toString('utf16le');
}

/**
 * 创建 Win32 native 适配实例。所有业务模块通过注入此接口与系统交互，便于测试 stub。
 */
export function createNative() {
  const getApi = () => ensureWin32Bindings();

  function getProcessName(pid) {
    const api = getApi();
    if (!pid) return '';
    const hProc = api.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (!hProc) return '';
    try {
      const buf = new Uint16Array(1024);
      const size = [buf.length];
      const ok = api.kernel32.QueryFullProcessImageNameW(hProc, 0, buf, size);
      if (!ok) return '';
      const fullPath = decodeUtf16(buf, size[0]);
      return path.win32.basename(fullPath);
    } finally {
      api.kernel32.CloseHandle(hProc);
    }
  }

  function getWindowRect(hwnd) {
    const api = getApi();
    const rect = { left: 0, top: 0, right: 0, bottom: 0 };
    const hr = api.dwmapi.DwmGetWindowAttribute(
      hwnd,
      DWMWA_EXTENDED_FRAME_BOUNDS,
      rect,
      api.koffi.sizeof(api.types.RECT)
    );
    if (hr !== 0) {
      if (!api.user32.GetWindowRect(hwnd, rect)) {
        return { x: 0, y: 0, width: 0, height: 0 };
      }
    }
    return {
      x: rect.left,
      y: rect.top,
      width: Math.max(0, rect.right - rect.left),
      height: Math.max(0, rect.bottom - rect.top),
    };
  }

  function getWindowTitle(hwnd) {
    const api = getApi();
    const len = api.user32.GetWindowTextLengthW(hwnd);
    if (len <= 0) return '';
    const buf = new Uint16Array(len + 1);
    const copied = api.user32.GetWindowTextW(hwnd, buf, len + 1);
    if (copied <= 0) return '';
    return decodeUtf16(buf, copied);
  }

  function getWindowInfo(hwnd) {
    const api = getApi();
    const numHwnd = Number(hwnd);
    if (!numHwnd || !api.user32.IsWindow(numHwnd)) return null;
    const pidOut = [0];
    const tid = api.user32.GetWindowThreadProcessId(numHwnd, pidOut);
    const pid = pidOut[0];
    const title = getWindowTitle(numHwnd);
    const processName = getProcessName(pid);
    const rect = getWindowRect(numHwnd);
    const fgHwnd = Number(api.user32.GetForegroundWindow());
    return {
      hwnd: numHwnd,
      pid,
      tid,
      title,
      process: processName,
      rect,
      foreground: fgHwnd === numHwnd,
    };
  }

  return {
    setDpiAware() {
      const api = getApi();
      // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
      if (api.user32.SetProcessDpiAwarenessContext) {
        try {
          if (api.user32.SetProcessDpiAwarenessContext(-4)) {
            return { mode: 'per_monitor_v2' };
          }
        } catch {
          // 回退到 SetProcessDPIAware
        }
      }
      api.user32.SetProcessDPIAware();
      return { mode: 'system_dpi_aware' };
    },

    getTickCount() {
      return getApi().kernel32.GetTickCount() >>> 0;
    },

    getLastInputTime() {
      const api = getApi();
      const lii = { cbSize: api.koffi.sizeof(api.types.LASTINPUTINFO), dwTime: 0 };
      if (!api.user32.GetLastInputInfo(lii)) {
        throw new Error('GetLastInputInfo 调用失败');
      }
      return lii.dwTime >>> 0;
    },

    isKeyDown(vk) {
      const state = getApi().user32.GetAsyncKeyState(vk);
      return (state & 0x8000) !== 0;
    },

    wasKeyPressed(vk) {
      const state = getApi().user32.GetAsyncKeyState(vk);
      return (state & 0x8001) !== 0;
    },

    getForegroundWindow() {
      const api = getApi();
      const hwnd = Number(api.user32.GetForegroundWindow());
      if (!hwnd) return null;
      return getWindowInfo(hwnd);
    },

    getFocusedWindow(hwnd) {
      const api = getApi();
      const targetHwnd = Number(hwnd || api.user32.GetForegroundWindow());
      if (!targetHwnd) return { hwnd: 0, hwndActive: 0, hwndFocus: 0 };
      const pidOut = [0];
      const tid = api.user32.GetWindowThreadProcessId(targetHwnd, pidOut);
      const info = {
        cbSize: api.koffi.sizeof(api.types.GUITHREADINFO),
        flags: 0,
        hwndActive: 0,
        hwndFocus: 0,
        hwndCapture: 0,
        hwndMenuOwner: 0,
        hwndMoveSize: 0,
        hwndCaret: 0,
        rcCaret: { left: 0, top: 0, right: 0, bottom: 0 },
      };
      if (!tid || !api.user32.GetGUIThreadInfo(tid, info)) {
        return { hwnd: targetHwnd, hwndActive: targetHwnd, hwndFocus: 0 };
      }
      return {
        hwnd: targetHwnd,
        hwndActive: Number(info.hwndActive),
        hwndFocus: Number(info.hwndFocus),
      };
    },

    getWindowInfo,

    listWindows() {
      const api = getApi();
      const fgHwnd = Number(api.user32.GetForegroundWindow());
      const windows = [];
      const cb = api.koffi.register((hwnd) => {
        const h = Number(hwnd);
        if (!api.user32.IsWindowVisible(h)) return true;
        const title = getWindowTitle(h);
        if (!title) return true;
        const rect = getWindowRect(h);
        if (rect.width <= 0 || rect.height <= 0) return true;
        const pidOut = [0];
        api.user32.GetWindowThreadProcessId(h, pidOut);
        const pid = pidOut[0];
        windows.push({
          hwnd: h,
          pid,
          title,
          process: getProcessName(pid),
          rect,
          foreground: h === fgHwnd,
        });
        return true;
      }, api.koffi.pointer(api.types.EnumWindowsProc));

      try {
        api.user32.EnumWindows(cb, 0);
      } finally {
        api.koffi.unregister(cb);
      }
      return windows;
    },

    focusWindow(hwnd) {
      const api = getApi();
      const h = Number(hwnd);
      if (!api.user32.IsWindow(h)) return false;
      if (api.user32.IsIconic(h)) {
        api.user32.ShowWindow(h, SW_RESTORE);
      }
      api.user32.BringWindowToTop(h);
      return Boolean(api.user32.SetForegroundWindow(h));
    },

    closeWindow(hwnd) {
      const api = getApi();
      const h = Number(hwnd);
      if (!api.user32.IsWindow(h)) return false;
      return Boolean(api.user32.PostMessageW(h, WM_CLOSE, 0, 0));
    },

    getVirtualScreenRect() {
      const api = getApi();
      return {
        x: api.user32.GetSystemMetrics(SM_XVIRTUALSCREEN),
        y: api.user32.GetSystemMetrics(SM_YVIRTUALSCREEN),
        width: api.user32.GetSystemMetrics(SM_CXVIRTUALSCREEN),
        height: api.user32.GetSystemMetrics(SM_CYVIRTUALSCREEN),
      };
    },

    sendInputs(inputs) {
      if (!Array.isArray(inputs) || inputs.length === 0) return 0;
      const api = getApi();
      const cbSize = api.koffi.sizeof(api.types.INPUT);
      return api.user32.SendInput(inputs.length, inputs, cbSize);
    },

    captureBitmapBGRA({ x, y, width, height }) {
      const api = getApi();
      const w = Math.floor(width);
      const h = Math.floor(height);
      const sx = Math.floor(x);
      const sy = Math.floor(y);
      if (w <= 0 || h <= 0) {
        throw new Error(`非法截图尺寸: ${w}x${h}`);
      }

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hBitmap = 0;
      let oldObj = 0;
      try {
        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');
        hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
        if (!hBitmap) throw new Error('CreateCompatibleBitmap 失败');
        oldObj = api.gdi32.SelectObject(memDC, hBitmap);
        const ok = api.gdi32.BitBlt(memDC, 0, 0, w, h, screenDC, sx, sy, SRCCOPY | CAPTUREBLT);
        if (!ok) throw new Error('BitBlt 截屏失败');

        const bmi = {
          biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
          biWidth: w,
          biHeight: -h, // top-down BGRA
          biPlanes: 1,
          biBitCount: 32,
          biCompression: BI_RGB,
          biSizeImage: w * h * 4,
          biXPelsPerMeter: 0,
          biYPelsPerMeter: 0,
          biClrUsed: 0,
          biClrImportant: 0,
        };
        const pixels = Buffer.allocUnsafe(w * h * 4);
        const lines = api.gdi32.GetDIBits(memDC, hBitmap, 0, h, pixels, bmi, DIB_RGB_COLORS);
        if (lines === 0) throw new Error('GetDIBits 提取像素失败');
        return { width: w, height: h, bgra: pixels };
      } finally {
        if (oldObj && memDC) api.gdi32.SelectObject(memDC, oldObj);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },
  };
}
