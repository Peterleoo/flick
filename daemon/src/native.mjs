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
const TOKEN_QUERY = 0x0008;
const TOKEN_ELEVATION_CLASS = 20;
const TOKEN_INTEGRITY_LEVEL_CLASS = 25;

// Windows Mandatory Integrity Level RID 常量（winnt.h）
export const INTEGRITY_LEVEL = Object.freeze({
  UNTRUSTED: 0x0000,
  LOW: 0x1000,
  MEDIUM: 0x2000,
  MEDIUM_PLUS: 0x2100,
  HIGH: 0x3000,
  SYSTEM: 0x4000,
  PROTECTED_PROCESS: 0x5000,
});
const SM_CXSCREEN = 0;
const SM_CYSCREEN = 1;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;
const SPI_GETWORKAREA = 0x0030;
const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;
const DIB_RGB_COLORS = 0;
const BI_RGB = 0;

// 托盘与分层 overlay 窗口常量
const HWND_TOPMOST = -1;
const HWND_MESSAGE = -3;
const WS_POPUP = 0x80000000;
const SS_NOTIFY = 0x00000100;
const WS_EX_TRANSPARENT = 0x00000020;
const SW_HIDE = 0;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOACTIVATE = 0x0010;
const SWP_SHOWWINDOW = 0x0040;
const ULW_ALPHA = 0x00000002;
const AC_SRC_OVER = 0x00;
const AC_SRC_ALPHA = 0x01;
const NIM_ADD = 0x00000000;
const NIM_MODIFY = 0x00000001;
const NIM_DELETE = 0x00000002;
const NIF_MESSAGE = 0x00000001;
const NIF_ICON = 0x00000002;
const NIF_TIP = 0x00000004;
const IDI_APPLICATION = 32512;
const PM_REMOVE = 0x0001;
const WM_NULL = 0x0000;
const WM_LBUTTONUP = 0x0202;
const WM_HOTKEY = 0x0312;
const WM_APP = 0x8000;
const WM_TRAYICON = WM_APP + 1;
const WS_EX_TOOLWINDOW = 0x00000080;
const MF_STRING = 0x00000000;
const MF_GRAYED = 0x00000001;
const MF_DISABLED = 0x00000002;
const MF_SEPARATOR = 0x00000800;
const TPM_LEFTALIGN = 0x0000;
const TPM_RIGHTBUTTON = 0x0002;
const TPM_NONOTIFY = 0x0080;
const TPM_RETURNCMD = 0x0100;

// RegisterHotKey 修饰键常量（Win32 MOD_*）
export const HOTKEY_MOD = Object.freeze({
  ALT: 0x0001,
  CONTROL: 0x0002,
  SHIFT: 0x0004,
  WIN: 0x0008,
  NOREPEAT: 0x4000,
});
const TRANSPARENT = 1;
const DT_LEFT = 0x00000000;
const DT_CENTER = 0x00000001;
const DT_VCENTER = 0x00000004;
const DT_SINGLELINE = 0x00000020;
const DT_CALCRECT = 0x00000400;
const DT_NOPREFIX = 0x00000800;
const DT_END_ELLIPSIS = 0x00008000;

export const DRAW_TEXT_DT = Object.freeze({
  LEFT: DT_LEFT,
  CENTER: DT_CENTER,
  VCENTER: DT_VCENTER,
  SINGLELINE: DT_SINGLELINE,
  CALCRECT: DT_CALCRECT,
  NOPREFIX: DT_NOPREFIX,
});
const FW_SEMIBOLD = 600;
const FW_BOLD = 700;
const DEFAULT_CHARSET = 1;
const GB2312_CHARSET = 134;
const OUT_DEFAULT_PRECIS = 0;
const OUT_TT_ONLY_PRECIS = 7;
const CLIP_DEFAULT_PRECIS = 0;
const ANTIALIASED_QUALITY = 4;
const CLEARTYPE_QUALITY = 5;
const DEFAULT_PITCH = 0;
const FF_SWISS = 0x20;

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

  const BITMAPINFO = koffi.struct('BITMAPINFO', {
    bmiHeader: BITMAPINFOHEADER,
    bmiColors: koffi.array('uint32', 1),
  });

  const TEXTMETRICW = koffi.struct('TEXTMETRICW', {
    tmHeight: 'int32',
    tmAscent: 'int32',
    tmDescent: 'int32',
    tmInternalLeading: 'int32',
    tmExternalLeading: 'int32',
    tmAveCharWidth: 'int32',
    tmMaxCharWidth: 'int32',
    tmWeight: 'int32',
    tmOverhang: 'int32',
    tmDigitizedAspectX: 'int32',
    tmDigitizedAspectY: 'int32',
    tmFirstChar: 'uint16',
    tmLastChar: 'uint16',
    tmDefaultChar: 'uint16',
    tmBreakChar: 'uint16',
    tmItalic: 'uint8',
    tmUnderlined: 'uint8',
    tmStruckOut: 'uint8',
    tmPitchAndFamily: 'uint8',
    tmCharSet: 'uint8',
  });

  const POINT = koffi.struct('POINT', {
    x: 'int32',
    y: 'int32',
  });

  const SIZE = koffi.struct('SIZE', {
    cx: 'int32',
    cy: 'int32',
  });

  const BLENDFUNCTION = koffi.struct('BLENDFUNCTION', {
    BlendOp: 'uint8',
    BlendFlags: 'uint8',
    SourceConstantAlpha: 'uint8',
    AlphaFormat: 'uint8',
  });

  const MSG = koffi.struct('MSG', {
    hwnd: 'uintptr',
    message: 'uint32',
    wParam: 'uintptr',
    lParam: 'intptr',
    time: 'uint32',
    pt: POINT,
  });

  const GUID = koffi.struct('GUID', {
    Data1: 'uint32',
    Data2: 'uint16',
    Data3: 'uint16',
    Data4: koffi.array('uint8', 8),
  });

  const NOTIFYICONDATAW = koffi.struct('NOTIFYICONDATAW', {
    cbSize: 'uint32',
    hWnd: 'uintptr',
    uID: 'uint32',
    uFlags: 'uint32',
    uCallbackMessage: 'uint32',
    hIcon: 'uintptr',
    szTip: koffi.array('uint16', 128),
    dwState: 'uint32',
    dwStateMask: 'uint32',
    szInfo: koffi.array('uint16', 256),
    uTimeoutOrVersion: 'uint32',
    szInfoTitle: koffi.array('uint16', 64),
    dwInfoFlags: 'uint32',
    guidItem: GUID,
    hBalloonIcon: 'uintptr',
  });

  const ICONINFO = koffi.struct('ICONINFO', {
    fIcon: 'int32',
    xHotspot: 'uint32',
    yHotspot: 'uint32',
    hbmMask: 'uintptr',
    hbmColor: 'uintptr',
  });

  const SID_AND_ATTRIBUTES = koffi.struct('SID_AND_ATTRIBUTES', {
    Sid: 'void *',
    Attributes: 'uint32',
  });

  const TOKEN_MANDATORY_LABEL = koffi.struct('TOKEN_MANDATORY_LABEL', {
    Label: SID_AND_ATTRIBUTES,
  });

  const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(uintptr hwnd, intptr lParam)');

  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const shell32 = koffi.load('shell32.dll');

  const api = {
    koffi,
    types: {
      RECT,
      POINT,
      SIZE,
      BLENDFUNCTION,
      MSG,
      GUID,
      NOTIFYICONDATAW,
      ICONINFO,
      SID_AND_ATTRIBUTES,
      TOKEN_MANDATORY_LABEL,
      LASTINPUTINFO,
      GUITHREADINFO,
      INPUT,
      BITMAPINFOHEADER,
      BITMAPINFO,
      TEXTMETRICW,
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
      GetCursorPos: user32.func('bool __stdcall GetCursorPos(_Out_ POINT *lpPoint)'),
      SendInput: user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)'),
      GetDC: user32.func('uintptr __stdcall GetDC(uintptr hWnd)'),
      ReleaseDC: user32.func('int __stdcall ReleaseDC(uintptr hWnd, uintptr hDC)'),
      CreateWindowExW: user32.func(
        'uintptr __stdcall CreateWindowExW(uint32 dwExStyle, str16 lpClassName, str16 lpWindowName, uint32 dwStyle, int X, int Y, int nWidth, int nHeight, intptr hWndParent, uintptr hMenu, uintptr hInstance, uintptr lpParam)'
      ),
      DestroyWindow: user32.func('bool __stdcall DestroyWindow(uintptr hWnd)'),
      SetWindowPos: user32.func(
        'bool __stdcall SetWindowPos(uintptr hWnd, intptr hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)'
      ),
      UpdateLayeredWindow: user32.func(
        'bool __stdcall UpdateLayeredWindow(uintptr hWnd, uintptr hdcDst, POINT *pptDst, SIZE *psize, uintptr hdcSrc, POINT *pptSrc, uint32 crKey, BLENDFUNCTION *pblend, uint32 dwFlags)'
      ),
      SystemParametersInfoW: user32.func(
        'bool __stdcall SystemParametersInfoW(uint32 uiAction, uint32 uiParam, _Out_ RECT *pvParam, uint32 fWinIni)'
      ),
      FillRect: user32.func('int __stdcall FillRect(uintptr hDC, RECT *lprc, uintptr hbr)'),
      FrameRect: user32.func('int __stdcall FrameRect(uintptr hDC, RECT *lprc, uintptr hbr)'),
      DrawTextW: user32.func(
        'int __stdcall DrawTextW(uintptr hdc, str16 lpchText, int cchText, _Inout_ RECT *lprc, uint32 format)'
      ),
      CreateIconIndirect: user32.func('uintptr __stdcall CreateIconIndirect(ICONINFO *piconinfo)'),
      DestroyIcon: user32.func('bool __stdcall DestroyIcon(uintptr hIcon)'),
      LoadIconW: user32.func('uintptr __stdcall LoadIconW(uintptr hInstance, uintptr lpIconName)'),
      PeekMessageW: user32.func(
        'bool __stdcall PeekMessageW(_Out_ MSG *lpMsg, uintptr hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax, uint32 wRemoveMsg)'
      ),
      TranslateMessage: user32.func('bool __stdcall TranslateMessage(MSG *lpMsg)'),
      DispatchMessageW: user32.func('intptr __stdcall DispatchMessageW(MSG *lpMsg)'),
      CreatePopupMenu: user32.func('uintptr __stdcall CreatePopupMenu()'),
      AppendMenuW: user32.func(
        'bool __stdcall AppendMenuW(uintptr hMenu, uint32 uFlags, uintptr uIDNewItem, str16 lpNewItem)'
      ),
      TrackPopupMenu: user32.func(
        'uint32 __stdcall TrackPopupMenu(uintptr hMenu, uint32 uFlags, int x, int y, int nReserved, uintptr hWnd, void *prcRect)'
      ),
      DestroyMenu: user32.func('bool __stdcall DestroyMenu(uintptr hMenu)'),
      RegisterHotKey: user32.func(
        'bool __stdcall RegisterHotKey(uintptr hWnd, int id, uint32 fsModifiers, uint32 vk)'
      ),
      UnregisterHotKey: user32.func('bool __stdcall UnregisterHotKey(uintptr hWnd, int id)'),
    },
    kernel32: {
      GetLastError: kernel32.func('uint32 __stdcall GetLastError()'),
      GetTickCount: kernel32.func('uint32 __stdcall GetTickCount()'),
      GetCurrentProcess: kernel32.func('uintptr __stdcall GetCurrentProcess()'),
      GetModuleHandleW: kernel32.func('uintptr __stdcall GetModuleHandleW(str16 lpModuleName)'),
      OpenProcess: kernel32.func(
        'uintptr __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)'
      ),
      QueryFullProcessImageNameW: kernel32.func(
        'bool __stdcall QueryFullProcessImageNameW(uintptr hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)'
      ),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(uintptr hObject)'),
    },
    advapi32: {
      OpenProcessToken: advapi32.func(
        'bool __stdcall OpenProcessToken(uintptr ProcessHandle, uint32 DesiredAccess, _Out_ uintptr *TokenHandle)'
      ),
      GetTokenInformation: advapi32.func(
        'bool __stdcall GetTokenInformation(uintptr TokenHandle, uint32 TokenInformationClass, _Out_ uint8 *TokenInformation, uint32 TokenInformationLength, _Out_ uint32 *ReturnLength)'
      ),
      GetSidSubAuthorityCount: advapi32.func('void* __stdcall GetSidSubAuthorityCount(void *pSid)'),
      GetSidSubAuthority: advapi32.func(
        'void* __stdcall GetSidSubAuthority(void *pSid, uint32 nSubAuthority)'
      ),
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
      CreateBitmap: gdi32.func(
        'uintptr __stdcall CreateBitmap(int nWidth, int nHeight, uint32 nPlanes, uint32 nBitCount, uint8 *lpBits)'
      ),
      CreateDIBSection: gdi32.func(
        'uintptr __stdcall CreateDIBSection(uintptr hdc, BITMAPINFO *pbmi, uint32 usage, _Out_ uintptr *ppvBits, uintptr hSection, uint32 offset)'
      ),
      SetDIBits: gdi32.func(
        'int __stdcall SetDIBits(uintptr hdc, uintptr hbm, uint32 start, uint32 cLines, uint8 *lpBits, BITMAPINFO *lpbmi, uint32 ColorUse)'
      ),
      CreateSolidBrush: gdi32.func('uintptr __stdcall CreateSolidBrush(uint32 color)'),
      CreateFontW: gdi32.func(
        'uintptr __stdcall CreateFontW(int cHeight, int cWidth, int cEscapement, int cOrientation, int cWeight, uint32 bItalic, uint32 bUnderline, uint32 bStrikeOut, uint32 iCharSet, uint32 iOutPrecision, uint32 iClipPrecision, uint32 iQuality, uint32 iPitchAndFamily, str16 pszFaceName)'
      ),
      GetTextMetricsW: gdi32.func(
        'bool __stdcall GetTextMetricsW(uintptr hdc, _Out_ TEXTMETRICW *lptm)'
      ),
      SetTextColor: gdi32.func('uint32 __stdcall SetTextColor(uintptr hdc, uint32 color)'),
      SetBkMode: gdi32.func('int __stdcall SetBkMode(uintptr hdc, int mode)'),
      SelectObject: gdi32.func('uintptr __stdcall SelectObject(uintptr hdc, uintptr h)'),
      DeleteObject: gdi32.func('bool __stdcall DeleteObject(uintptr ho)'),
      BitBlt: gdi32.func(
        'bool __stdcall BitBlt(uintptr hdc, int x, int y, int cx, int cy, uintptr hdcSrc, int x1, int y1, uint32 rop)'
      ),
      GetDIBits: gdi32.func(
        'int __stdcall GetDIBits(uintptr hdc, uintptr hbm, uint32 start, uint32 cLines, _Out_ uint8 *lpvBits, _Inout_ BITMAPINFOHEADER *lpbmi, uint32 usage)'
      ),
    },
    shell32: {
      Shell_NotifyIconW: shell32.func(
        'bool __stdcall Shell_NotifyIconW(uint32 dwMessage, NOTIFYICONDATAW *lpData)'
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
 * 将 JS 字符串编码为定长零终止 UTF-16LE 数组（不拆断代理对）。
 */
function encodeUtf16Fixed(str, capacity) {
  const buf = new Uint16Array(capacity);
  const text = typeof str === 'string' ? str : '';
  const maxUnits = Math.max(0, capacity - 1);
  let len = Math.min(text.length, maxUnits);
  // 若截断位置落在高代理项上，退回一位避免孤立代理项
  if (len > 0 && len < text.length) {
    const code = text.charCodeAt(len - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      len -= 1;
    }
  }
  for (let i = 0; i < len; i++) {
    buf[i] = text.charCodeAt(i);
  }
  return buf;
}

/**
 * 将 [r, g, b] 转为 Win32 GDI COLORREF (0x00BBGGRR)。
 */
function rgbToColorRef(rgb) {
  const [r = 0, g = 0, b = 0] = Array.isArray(rgb) ? rgb : [0, 0, 0];
  return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

/**
 * 构造 NOTIFYICONDATAW 结构体对象。
 */
function buildNotifyIconData(
  api,
  { hwnd, id, flags, hIcon = 0, tooltip = '', callbackMessage = 0 }
) {
  return {
    cbSize: api.koffi.sizeof(api.types.NOTIFYICONDATAW),
    hWnd: hwnd,
    uID: id,
    uFlags: flags,
    uCallbackMessage: callbackMessage,
    hIcon,
    szTip: encodeUtf16Fixed(tooltip, 128),
    dwState: 0,
    dwStateMask: 0,
    szInfo: new Uint16Array(256),
    uTimeoutOrVersion: 0,
    szInfoTitle: new Uint16Array(64),
    dwInfoFlags: 0,
    guidItem: { Data1: 0, Data2: 0, Data3: 0, Data4: new Uint8Array(8) },
    hBalloonIcon: 0,
  };
}

/**
 * 动态绘制 16x16 纯色圆点托盘图标（无需外置 .ico 文件），失败时回退系统默认图标。
 */
function createTrayColorIcon(api, colorRgb) {
  const [r = 37, g = 99, b = 235] = Array.isArray(colorRgb) ? colorRgb : [37, 99, 235];
  const size = 16;
  const colorBuf = Buffer.alloc(size * size * 4);
  const maskBuf = Buffer.alloc(size * 2); // 16px 宽 1bpp 每行 2 字节（WORD 对齐）

  const borderR = Math.max(0, Math.round(r * 0.55));
  const borderG = Math.max(0, Math.round(g * 0.55));
  const borderB = Math.max(0, Math.round(b * 0.55));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - 7.5, y - 7.5);
      const off = (y * size + x) * 4;
      if (dist <= 6.5) {
        const isEdge = dist > 5.3;
        colorBuf[off] = isEdge ? borderB : b;
        colorBuf[off + 1] = isEdge ? borderG : g;
        colorBuf[off + 2] = isEdge ? borderR : r;
        colorBuf[off + 3] = 255;
      } else {
        // 透明区域：AND 掩码置 1
        maskBuf[y * 2 + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  let hbmColor = 0;
  let hbmMask = 0;
  try {
    hbmColor = api.gdi32.CreateBitmap(size, size, 1, 32, colorBuf);
    hbmMask = api.gdi32.CreateBitmap(size, size, 1, 1, maskBuf);
    if (hbmColor && hbmMask) {
      const hIcon = Number(
        api.user32.CreateIconIndirect({
          fIcon: 1,
          xHotspot: 0,
          yHotspot: 0,
          hbmMask,
          hbmColor,
        })
      );
      if (hIcon) {
        return { hIcon, owned: true };
      }
    }
  } finally {
    if (hbmColor) api.gdi32.DeleteObject(hbmColor);
    if (hbmMask) api.gdi32.DeleteObject(hbmMask);
  }

  // 回退系统内置图标（无需 DestroyIcon）
  const fallback = Number(api.user32.LoadIconW(0, IDI_APPLICATION));
  return { hIcon: fallback, owned: false };
}

// 5x7 基础位图字形表（仅作为非 Win32 单测或 GDI 字体创建失败时的保底文字栅格化）
const FALLBACK_GLYPHS_5X7 = Object.freeze({
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x0e, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x1c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x08],
  g: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x15],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x04, 0x04, 0x1f, 0x04, 0x04, 0x05, 0x02],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x11, 0x11, 0x0f, 0x01, 0x11, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
});

/**
 * 纯函数：从黑底白字的 32bpp BGRA 缓冲区提取 0..255 抗锯齿灰度 alpha 掩码。
 */
export function extractTextMaskFromBGRA(bgra, width, height) {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const mask = new Uint8Array(w * h);
  if (!bgra || bgra.length < w * h * 4) return mask;
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    const b = bgra[off];
    const g = bgra[off + 1];
    const r = bgra[off + 2];
    mask[i] = Math.max(b, g, r);
  }
  return mask;
}

/**
 * 纯函数：按非零墨迹包围盒将文字掩码光学居中到画布中心，避免字体上下留白导致视觉偏移。
 * 若掩码全空返回 null。
 */
export function recenterTextMask(mask, width, height) {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  if (!mask || mask.length < w * h || w === 0 || h === 0) return null;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[rowOff + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;

  const inkCenterX = (minX + maxX + 1) / 2;
  const inkCenterY = (minY + maxY + 1) / 2;
  const shiftX = Math.round(w / 2 - inkCenterX);
  const shiftY = Math.round(h / 2 - inkCenterY);
  if (shiftX === 0 && shiftY === 0) return mask;

  const out = new Uint8Array(w * h);
  for (let y = minY; y <= maxY; y++) {
    const ny = y + shiftY;
    if (ny < 0 || ny >= h) continue;
    for (let x = minX; x <= maxX; x++) {
      const nx = x + shiftX;
      if (nx < 0 || nx >= w) continue;
      out[ny * w + nx] = mask[y * w + x];
    }
  }
  return out;
}

/**
 * 纯函数：使用 4x4 超采样内置 5x7 字形表在任意矩形画布生成居中的文字抗锯齿灰度掩码（0..255）。
 */
function rasterizeFallbackTextMaskRect(text, width, height, { paddingX = 6, paddingY = 4 } = {}) {
  const clean = typeof text === 'string' ? text.trim() : '';
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  if (!clean || w < 8 || h < 8) return null;
  const chars = Array.from(clean);
  const glyphW = 5;
  const glyphH = 7;
  const gapCols = 1;
  const totalCols = chars.length * glyphW + Math.max(0, chars.length - 1) * gapCols;
  if (totalCols <= 0) return null;

  const availW = Math.max(4, w - paddingX * 2);
  const availH = Math.max(4, h - paddingY * 2);
  const scale = Math.min(availW / totalCols, availH / glyphH);
  if (!(scale > 0)) return null;

  const drawW = totalCols * scale;
  const drawH = glyphH * scale;
  const originX = (w - drawW) / 2;
  const originY = (h - drawH) / 2;

  const glyphs = chars.map(
    (ch) =>
      FALLBACK_GLYPHS_5X7[ch] ??
      FALLBACK_GLYPHS_5X7[ch.toLowerCase()] ??
      FALLBACK_GLYPHS_5X7[ch.toUpperCase()] ??
      FALLBACK_GLYPHS_5X7['-']
  );

  const mask = new Uint8Array(w * h);
  const sub = 4;
  const invSub2 = 1 / (sub * sub);
  const xStart = Math.max(0, Math.floor(originX) - 1);
  const xEnd = Math.min(w - 1, Math.ceil(originX + drawW) + 1);
  const yStart = Math.max(0, Math.floor(originY) - 1);
  const yEnd = Math.min(h - 1, Math.ceil(originY + drawH) + 1);

  for (let y = yStart; y <= yEnd; y++) {
    for (let x = xStart; x <= xEnd; x++) {
      let hits = 0;
      for (let sy = 0; sy < sub; sy++) {
        const gy = (y + (sy + 0.5) / sub - originY) / scale;
        const row = Math.floor(gy);
        if (row < 0 || row >= glyphH) continue;
        for (let sx = 0; sx < sub; sx++) {
          const gx = (x + (sx + 0.5) / sub - originX) / scale;
          const col = Math.floor(gx);
          if (col < 0 || col >= totalCols) continue;
          const stride = glyphW + gapCols;
          const charIdx = Math.floor(col / stride);
          const localCol = col - charIdx * stride;
          if (localCol >= glyphW || charIdx >= glyphs.length) continue;
          const rowBits = glyphs[charIdx][row];
          if ((rowBits & (1 << (glyphW - 1 - localCol))) !== 0) {
            hits++;
          }
        }
      }
      if (hits > 0) {
        mask[y * w + x] = Math.round(hits * invSub2 * 255);
      }
    }
  }
  return recenterTextMask(mask, w, h);
}

/**
 * Windows GDI 矩形文字掩码栅格化：用于控制者名牌 pill 标签文字渲染。
 * 使用 Microsoft YaHei UI（回退 Segoe UI）+ ANTIALIASED_QUALITY 在黑底临时位图上绘制白字并提取精确抗锯齿灰度掩码。
 */
function rasterizeBadgeTextMaskGDI(api, screenDC, { width, height, text, paddingX = 7 }) {
  const cleanText = typeof text === 'string' ? text.trim() : '';
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  if (!cleanText || w < 8 || h < 8) return null;

  let textDC = 0;
  let hBitmap = 0;
  let oldBmp = 0;
  let hFont = 0;
  let oldFont = 0;
  let blackBrush = 0;

  const createBadgeFont = (fontPx) => {
    const families = ['Segoe UI', 'Microsoft YaHei UI'];
    for (const family of families) {
      const f = Number(
        api.gdi32.CreateFontW(
          -fontPx,
          0,
          0,
          0,
          FW_SEMIBOLD,
          0,
          0,
          0,
          DEFAULT_CHARSET,
          OUT_DEFAULT_PRECIS,
          CLIP_DEFAULT_PRECIS,
          ANTIALIASED_QUALITY,
          DEFAULT_PITCH | FF_SWISS,
          family
        )
      );
      if (f) return f;
    }
    return 0;
  };

  try {
    textDC = api.gdi32.CreateCompatibleDC(screenDC);
    if (!textDC) return null;
    hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
    if (!hBitmap) return null;
    oldBmp = api.gdi32.SelectObject(textDC, hBitmap);

    blackBrush = api.gdi32.CreateSolidBrush(0x00000000);
    if (!blackBrush) return null;
    api.user32.FillRect(textDC, { left: 0, top: 0, right: w, bottom: h }, blackBrush);

    let fontPx = Math.max(10, Math.min(14, Math.round(h * 0.58)));
    hFont = createBadgeFont(fontPx);
    if (!hFont) return null;
    oldFont = api.gdi32.SelectObject(textDC, hFont);

    const maxTextW = Math.max(8, w - paddingX * 2);
    const measureRect = { left: 0, top: 0, right: 0, bottom: 0 };
    api.user32.DrawTextW(
      textDC,
      cleanText,
      -1,
      measureRect,
      DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX
    );
    const measuredW = measureRect.right - measureRect.left;
    if (measuredW > maxTextW && measuredW > 0) {
      const scaledPx = Math.max(9, Math.floor((fontPx * maxTextW) / measuredW));
      if (scaledPx < fontPx) {
        const smallerFont = createBadgeFont(scaledPx);
        if (smallerFont) {
          api.gdi32.SelectObject(textDC, smallerFont);
          api.gdi32.DeleteObject(hFont);
          hFont = smallerFont;
          fontPx = scaledPx;
        }
      }
    }

    api.gdi32.SetBkMode(textDC, TRANSPARENT);
    api.gdi32.SetTextColor(textDC, rgbToColorRef([255, 255, 255]));
    api.user32.DrawTextW(
      textDC,
      cleanText,
      -1,
      { left: 0, top: 0, right: w, bottom: h },
      DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX
    );

    if (oldFont) {
      api.gdi32.SelectObject(textDC, oldFont);
      oldFont = 0;
    }
    if (oldBmp) {
      api.gdi32.SelectObject(textDC, oldBmp);
      oldBmp = 0;
    }

    const bmiHeader = {
      biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
      biWidth: w,
      biHeight: -h,
      biPlanes: 1,
      biBitCount: 32,
      biCompression: BI_RGB,
      biSizeImage: w * h * 4,
      biXPelsPerMeter: 0,
      biYPelsPerMeter: 0,
      biClrUsed: 0,
      biClrImportant: 0,
    };
    const rawBgra = Buffer.alloc(w * h * 4);
    const lines = api.gdi32.GetDIBits(textDC, hBitmap, 0, h, rawBgra, bmiHeader, DIB_RGB_COLORS);
    if (lines === 0) return null;

    const rawMask = extractTextMaskFromBGRA(rawBgra, w, h);
    return recenterTextMask(rawMask, w, h);
  } finally {
    if (blackBrush) api.gdi32.DeleteObject(blackBrush);
    if (oldFont && textDC) api.gdi32.SelectObject(textDC, oldFont);
    if (hFont) api.gdi32.DeleteObject(hFont);
    if (oldBmp && textDC) api.gdi32.SelectObject(textDC, oldBmp);
    if (hBitmap) api.gdi32.DeleteObject(hBitmap);
    if (textDC) api.gdi32.DeleteDC(textDC);
  }
}

export const DRAW_TEXT_FONT_FAMILIES = Object.freeze([
  'Microsoft YaHei',
  'Microsoft YaHei UI',
  'SimHei',
  'SimSun',
  'Segoe UI',
]);
export const DRAW_TEXT_MIN_INK_RATIO = 0.005;
const DRAW_TEXT_LINE_HEIGHT_RATIO = 1.4;
const DRAW_TEXT_PAD_X = 4;
const DRAW_TEXT_PAD_Y = 4;

/**
 * 判断文本是否包含非 ASCII 字符（如中文、数学符号等）。
 */
export function hasNonAsciiText(text) {
  return typeof text === 'string' && /[^\x00-\x7f]/.test(text);
}

/**
 * 计算灰度掩码中非零墨迹像素的占比（0..1）。
 */
export function computeMaskInkRatio(mask) {
  if (!mask || mask.length === 0) return 0;
  let inkPixels = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 0) inkPixels += 1;
  }
  return inkPixels / mask.length;
}

/**
 * 纯公式计算单行标注文字固定像素行高：ceil(fontPx * 1.4) + 4。
 * measure、rasterize 与 fallback 三处统一使用同一公式，不依赖 GDI GetTextMetricsW。
 */
export function computeDrawTextLineHeight(fontPx = 18) {
  const px = Math.max(8, Math.min(128, Math.round(Number(fontPx) || 18)));
  return Math.ceil(px * DRAW_TEXT_LINE_HEIGHT_RATIO) + DRAW_TEXT_PAD_Y;
}

/**
 * 按候选字体族顺序从 startIndex 起创建 Windows GDI 标注字体，返回句柄与命中的字体族索引。
 * 使用 GB2312_CHARSET(134)、FW_BOLD(700) 与 OUT_TT_ONLY_PRECIS(7) 确保中文 TrueType 字体正确匹配与平滑缩放。
 */
function createDrawTextFontWithIndexGDI(api, fontPx, startIndex = 0) {
  const start = Math.max(0, Math.floor(startIndex));
  for (let i = start; i < DRAW_TEXT_FONT_FAMILIES.length; i++) {
    const family = DRAW_TEXT_FONT_FAMILIES[i];
    const f = Number(
      api.gdi32.CreateFontW(
        -fontPx,
        0,
        0,
        0,
        FW_BOLD,
        0,
        0,
        0,
        GB2312_CHARSET,
        OUT_TT_ONLY_PRECIS,
        CLIP_DEFAULT_PRECIS,
        ANTIALIASED_QUALITY,
        DEFAULT_PITCH | FF_SWISS,
        family
      )
    );
    if (f) return { hFont: f, familyIndex: i, family };
  }
  return { hFont: 0, familyIndex: -1, family: null };
}

/**
 * 创建标注文字统一使用的 Windows GDI 字体（测宽与渲染共用同一字体参数）。
 */
export function createDrawTextFontGDI(api, fontPx, startIndex = 0) {
  return createDrawTextFontWithIndexGDI(api, fontPx, startIndex).hFont;
}

/**
 * 按纯公式 lineHeight = ceil(fontPx * 1.4) + 4 计算单行固定像素行高，
 * 不再调用 GetTextMetricsW，确保同一 fontSize 下不同字符内容高度恒定。
 */
export function getDrawTextLineHeightGDI(_api, _textDC, fontPx = 18) {
  return computeDrawTextLineHeight(fontPx);
}

/**
 * 在已选入标注字体的 GDI DC 上计算文字像素尺寸：
 * - 高度由纯公式 lineHeight = ceil(fontPx * 1.4) + 4 决定，与文本内容和 GDI 度量无关；
 * - 宽度逐行用 DrawTextW(DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX) 测量，且 measureRect.right 给足 maxWidth。
 * 供 measureDrawTextGDI 与 rasterizeDrawTextMaskGDI 共用，确保测宽与渲染一致。
 */
export function measureDrawTextWithDCGDI(
  api,
  textDC,
  cleanText,
  { fontPx = 18, maxWidth = 4096, maxHeight = 4096 } = {}
) {
  const maxW = Math.max(1, Math.floor(maxWidth));
  const maxH = Math.max(1, Math.floor(maxHeight));
  const lineHeight = getDrawTextLineHeightGDI(api, textDC, fontPx);
  const lines = String(cleanText ?? '').split(/\r?\n/);

  let maxLineW = 0;
  for (const line of lines) {
    if (!line) continue;
    const measureRect = { left: 0, top: 0, right: maxW, bottom: lineHeight };
    const ret = api.user32.DrawTextW(
      textDC,
      line,
      -1,
      measureRect,
      DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX
    );
    if (ret === 0) continue;
    const lineW = Math.max(0, measureRect.right - measureRect.left);
    if (lineW > maxLineW) maxLineW = lineW;
  }

  const w = Math.max(1, Math.min(maxW, maxLineW + DRAW_TEXT_PAD_X));
  const h = Math.max(1, Math.min(maxH, lines.length * lineHeight));
  return { width: w, height: h, lineHeight };
}

/**
 * Windows GDI 标注文字测宽（与 rasterizeDrawTextMaskGDI 共用同一 GDI 字体、固定行高与 DrawTextW 单行测宽路径）。
 */
export function measureDrawTextGDI(
  api,
  screenDC,
  { text, fontSize = 18, maxWidth = 4096, maxHeight = 4096 }
) {
  const cleanText = typeof text === 'string' ? text : '';
  if (!cleanText) return { width: 0, height: 0 };
  if (maxWidth < 4 || maxHeight < 4) return null;

  const fontPx = Math.max(8, Math.min(128, Math.round(Number(fontSize) || 18)));
  let textDC = 0;
  let hFont = 0;
  let oldFont = 0;

  try {
    textDC = api.gdi32.CreateCompatibleDC(screenDC);
    if (!textDC) return null;

    hFont = createDrawTextFontGDI(api, fontPx);
    if (!hFont) return null;
    oldFont = api.gdi32.SelectObject(textDC, hFont);

    const { width, height } = measureDrawTextWithDCGDI(api, textDC, cleanText, {
      fontPx,
      maxWidth,
      maxHeight,
    });
    return { width, height };
  } finally {
    if (oldFont && textDC) api.gdi32.SelectObject(textDC, oldFont);
    if (hFont) api.gdi32.DeleteObject(hFont);
    if (textDC) api.gdi32.DeleteDC(textDC);
  }
}

/**
 * Windows GDI 标注文字掩码栅格化（支持中英文与任意字号，固定行高 + DT_SINGLELINE | DT_VCENTER 绘制不拉伸，供 renderDrawOverlay 使用）。
 * 含非 ASCII 文本但墨迹像素占比低于阈值（< 0.5%）时，换下一候选字体族重试一次；仍低则保留掩码不 fallback。
 */
export function rasterizeDrawTextMaskGDI(
  api,
  screenDC,
  { text, fontSize = 18, maxWidth = 4096, maxHeight = 4096 }
) {
  const cleanText = typeof text === 'string' ? text : '';
  if (!cleanText || maxWidth < 4 || maxHeight < 4) return null;

  const fontPx = Math.max(8, Math.min(128, Math.round(Number(fontSize) || 18)));
  let textDC = 0;

  const rasterizeWithFont = (hFont) => {
    let hBitmap = 0;
    let oldBmp = 0;
    let oldFont = 0;
    let blackBrush = 0;
    try {
      oldFont = api.gdi32.SelectObject(textDC, hFont);

      const { width: w, height: h, lineHeight } = measureDrawTextWithDCGDI(api, textDC, cleanText, {
        fontPx,
        maxWidth,
        maxHeight,
      });

      hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
      if (!hBitmap) return null;
      oldBmp = api.gdi32.SelectObject(textDC, hBitmap);

      blackBrush = api.gdi32.CreateSolidBrush(0x00000000);
      if (!blackBrush) return null;
      api.user32.FillRect(textDC, { left: 0, top: 0, right: w, bottom: h }, blackBrush);

      api.gdi32.SetBkMode(textDC, TRANSPARENT);
      api.gdi32.SetTextColor(textDC, rgbToColorRef([255, 255, 255]));

      const textLines = cleanText.split(/\r?\n/);
      for (let i = 0; i < textLines.length; i++) {
        const line = textLines[i];
        if (!line) continue;
        const top = i * lineHeight;
        if (top >= h) break;
        api.user32.DrawTextW(
          textDC,
          line,
          -1,
          { left: 0, top, right: w, bottom: top + lineHeight },
          DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX
        );
      }

      if (oldFont) {
        api.gdi32.SelectObject(textDC, oldFont);
        oldFont = 0;
      }
      if (oldBmp) {
        api.gdi32.SelectObject(textDC, oldBmp);
        oldBmp = 0;
      }

      const bmiHeader = {
        biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
        biWidth: w,
        biHeight: -h,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB,
        biSizeImage: w * h * 4,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
      };
      const rawBgra = Buffer.alloc(w * h * 4);
      const lines = api.gdi32.GetDIBits(textDC, hBitmap, 0, h, rawBgra, bmiHeader, DIB_RGB_COLORS);
      if (lines === 0) return null;

      return {
        width: w,
        height: h,
        mask: extractTextMaskFromBGRA(rawBgra, w, h),
      };
    } finally {
      if (blackBrush) api.gdi32.DeleteObject(blackBrush);
      if (oldFont && textDC) api.gdi32.SelectObject(textDC, oldFont);
      if (oldBmp && textDC) api.gdi32.SelectObject(textDC, oldBmp);
      if (hBitmap) api.gdi32.DeleteObject(hBitmap);
    }
  };

  try {
    textDC = api.gdi32.CreateCompatibleDC(screenDC);
    if (!textDC) return null;

    const firstFont = createDrawTextFontWithIndexGDI(api, fontPx, 0);
    if (!firstFont.hFont) return null;
    let firstResult = null;
    try {
      firstResult = rasterizeWithFont(firstFont.hFont);
    } finally {
      api.gdi32.DeleteObject(firstFont.hFont);
    }
    if (!firstResult) return null;

    if (hasNonAsciiText(cleanText)) {
      const firstInkRatio = computeMaskInkRatio(firstResult.mask);
      if (firstInkRatio < DRAW_TEXT_MIN_INK_RATIO) {
        const nextStart = firstFont.familyIndex + 1;
        if (nextStart < DRAW_TEXT_FONT_FAMILIES.length) {
          const retryFont = createDrawTextFontWithIndexGDI(api, fontPx, nextStart);
          if (retryFont.hFont) {
            let retryResult = null;
            try {
              retryResult = rasterizeWithFont(retryFont.hFont);
            } finally {
              api.gdi32.DeleteObject(retryFont.hFont);
            }
            if (retryResult) {
              const retryInkRatio = computeMaskInkRatio(retryResult.mask);
              return retryInkRatio >= firstInkRatio ? retryResult : firstResult;
            }
          }
        }
      }
    }

    return firstResult;
  } finally {
    if (textDC) api.gdi32.DeleteDC(textDC);
  }
}

/**
 * 纯函数：生成透明底抗锯齿彩色圆环 + 环内白色居中四角星芒小图标（带柔和暗色描边防浅色桌面融合）的 32bpp 预乘 Alpha BGRA 像素缓冲区
 * （供 UpdateLayeredWindow + AC_SRC_ALPHA 使用）。
 */
export function buildRingPixelsBGRA({
  size,
  radius = 18,
  thickness = 3,
  colorRgb = [37, 99, 235],
  alpha = 235,
  icon = 'sparkle',
  iconColorRgb = [255, 255, 255],
} = {}) {
  const rPx = Math.max(2, Number(radius) || 18);
  const thick = Math.max(1, Math.min(rPx, Number(thickness) || 3));
  const dim = Math.max(4, Math.floor(size ?? (Math.ceil(rPx) + 2) * 2));
  const [r = 37, g = 99, b = 235] = Array.isArray(colorRgb) ? colorRgb : [37, 99, 235];
  const [ir = 255, ig = 255, ib = 255] = Array.isArray(iconColorRgb)
    ? iconColorRgb
    : [255, 255, 255];
  const baseAlpha = Math.max(0, Math.min(255, Math.round(alpha)));

  const buf = Buffer.alloc(dim * dim * 4);
  const center = dim / 2;
  const outerR = rPx;
  const innerR = Math.max(0.5, outerR - thick);

  const drawSparkle = icon === 'sparkle' && innerR >= 4;
  const starR = Math.max(3, innerR * 0.68);
  const haloR = Math.min(innerR - 0.8, starR + 1.25);
  const starPow = 0.6;
  const sub = 4;
  const invSub2 = 1 / (sub * sub);

  const cr = (r & 0xff) / 255;
  const cg = (g & 0xff) / 255;
  const cb = (b & 0xff) / 255;
  // 柔和深状态色描边保证白色星芒在纯白桌面窗口上同样清晰可辨
  const hr = cr * 0.45;
  const hg = cg * 0.45;
  const hb = cb * 0.45;
  const icr = (ir & 0xff) / 255;
  const icg = (ig & 0xff) / 255;
  const icb = (ib & 0xff) / 255;
  const baseA = baseAlpha / 255;
  const haloBaseA = Math.min(1, baseA * 0.58);

  for (let y = 0; y < dim; y++) {
    const dy = y + 0.5 - center;
    for (let x = 0; x < dim; x++) {
      const dx = x + 0.5 - center;
      const dist = Math.hypot(dx, dy);

      // 1. 抗锯齿圆环覆盖度
      const outerCov = Math.max(0, Math.min(1, outerR + 0.5 - dist));
      const innerCov = Math.max(0, Math.min(1, dist - (innerR - 0.5)));
      const ringCov = outerCov * innerCov;

      // 2. 环内居中四角星芒小图标（4x4 超采样抗锯齿 + 柔和轮廓描边）
      let starCov = 0;
      let haloCov = 0;
      if (drawSparkle && Math.abs(dx) <= haloR + 1 && Math.abs(dy) <= haloR + 1) {
        let starHits = 0;
        let haloHits = 0;
        for (let sy = 0; sy < sub; sy++) {
          const sdy = Math.abs(y + (sy + 0.5) / sub - center);
          for (let sx = 0; sx < sub; sx++) {
            const sdx = Math.abs(x + (sx + 0.5) / sub - center);
            const starVal = (sdx / starR) ** starPow + (sdy / starR) ** starPow;
            if (starVal <= 1) {
              starHits++;
              haloHits++;
            } else if (haloR > starR) {
              const haloVal = (sdx / haloR) ** starPow + (sdy / haloR) ** starPow;
              if (haloVal <= 1) {
                haloHits++;
              }
            }
          }
        }
        starCov = starHits * invSub2;
        haloCov = Math.max(0, haloHits - starHits) * invSub2;
      }

      if (ringCov <= 0 && haloCov <= 0 && starCov <= 0) continue;

      // Porter-Duff source-over 预乘合成：圆环 -> 星芒柔和描边 -> 白色星芒主体
      let dstR = 0;
      let dstG = 0;
      let dstB = 0;
      let dstA = 0;

      if (ringCov > 0) {
        const sa = ringCov * baseA;
        dstR = cr * sa;
        dstG = cg * sa;
        dstB = cb * sa;
        dstA = sa;
      }

      if (haloCov > 0) {
        const sa = haloCov * haloBaseA;
        const inv = 1 - sa;
        dstR = hr * sa + dstR * inv;
        dstG = hg * sa + dstG * inv;
        dstB = hb * sa + dstB * inv;
        dstA = sa + dstA * inv;
      }

      if (starCov > 0) {
        const sa = starCov * baseA;
        const inv = 1 - sa;
        dstR = icr * sa + dstR * inv;
        dstG = icg * sa + dstG * inv;
        dstB = icb * sa + dstB * inv;
        dstA = sa + dstA * inv;
      }

      const a = Math.max(0, Math.min(255, Math.round(dstA * 255)));
      if (a <= 0) continue;
      const off = (y * dim + x) * 4;
      buf[off] = Math.min(a, Math.max(0, Math.round(dstB * 255)));
      buf[off + 1] = Math.min(a, Math.max(0, Math.round(dstG * 255)));
      buf[off + 2] = Math.min(a, Math.max(0, Math.round(dstR * 255)));
      buf[off + 3] = a;
    }
  }
  return buf;
}

/**
 * 纯函数：计算控制者名牌 pill 标签尺寸。
 */
export function measureBadgeSize(text, { height = 22, paddingX = 8 } = {}) {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return { width: 0, height: 0 };
  const h = Math.max(16, Math.floor(height));
  const padX = Math.max(4, Math.floor(paddingX));
  const chars = Array.from(clean).length;
  const width = Math.max(36, Math.min(180, Math.ceil(chars * 7 + padX * 2)));
  return { width, height: h };
}

/**
 * 纯函数：生成透明底圆角 pill 控制者名牌的 32bpp 预乘 Alpha BGRA 像素缓冲区
 * （供 UpdateLayeredWindow + AC_SRC_ALPHA 使用）。
 */
export function buildBadgePixelsBGRA({
  width,
  height = 22,
  text = '',
  colorRgb = [37, 99, 235],
  bgColorRgb = [24, 24, 28],
  textColorRgb = [255, 255, 255],
  alpha = 235,
  borderThickness = 1.5,
  textMask = null,
} = {}) {
  const clean = typeof text === 'string' ? text.trim() : '';
  const measured = measureBadgeSize(clean, { height });
  const w = Math.max(0, Math.floor(width ?? measured.width));
  const h = Math.max(0, Math.floor(height ?? measured.height));
  const buf = Buffer.alloc(w * h * 4);
  if (!clean || w < 8 || h < 8) return buf;

  const [cr8 = 37, cg8 = 99, cb8 = 235] = Array.isArray(colorRgb) ? colorRgb : [37, 99, 235];
  const [br8 = 24, bg8 = 24, bb8 = 28] = Array.isArray(bgColorRgb) ? bgColorRgb : [24, 24, 28];
  const [tr8 = 255, tg8 = 255, tb8 = 255] = Array.isArray(textColorRgb)
    ? textColorRgb
    : [255, 255, 255];
  const baseA = Math.max(0, Math.min(255, Math.round(alpha))) / 255;
  const fillBaseA = baseA * 0.92;

  const effectiveMask =
    textMask && textMask.length >= w * h
      ? textMask
      : rasterizeFallbackTextMaskRect(clean, w, h, { paddingX: 7, paddingY: 5 });

  const r = h / 2;
  const innerR = Math.max(0.5, r - Math.max(0.5, Number(borderThickness) || 1.5));
  const segLeft = r;
  const segRight = Math.max(r, w - r);
  const cy = h / 2;

  const cr = (cr8 & 0xff) / 255;
  const cg = (cg8 & 0xff) / 255;
  const cb = (cb8 & 0xff) / 255;
  const br = (br8 & 0xff) / 255;
  const bg = (bg8 & 0xff) / 255;
  const bb = (bb8 & 0xff) / 255;
  const tr = (tr8 & 0xff) / 255;
  const tg = (tg8 & 0xff) / 255;
  const tb = (tb8 & 0xff) / 255;

  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const clampedX = Math.max(segLeft, Math.min(segRight, px));
      const dist = Math.hypot(px - clampedX, py - cy);

      const outerCov = Math.max(0, Math.min(1, r + 0.5 - dist));
      if (outerCov <= 0) continue;

      const innerCov = Math.max(0, Math.min(1, innerR + 0.5 - dist));
      const borderCov = Math.max(0, outerCov - innerCov);
      const textCov = effectiveMask ? (effectiveMask[y * w + x] / 255) * innerCov : 0;

      // Porter-Duff source-over 预乘合成：深色 pill 底 -> 状态色细边框 -> 白色名牌文字
      let dstR = 0;
      let dstG = 0;
      let dstB = 0;
      let dstA = 0;

      if (innerCov > 0) {
        const sa = innerCov * fillBaseA;
        dstR = br * sa;
        dstG = bg * sa;
        dstB = bb * sa;
        dstA = sa;
      }

      if (borderCov > 0) {
        const sa = borderCov * baseA;
        const inv = 1 - sa;
        dstR = cr * sa + dstR * inv;
        dstG = cg * sa + dstG * inv;
        dstB = cb * sa + dstB * inv;
        dstA = sa + dstA * inv;
      }

      if (textCov > 0) {
        const sa = textCov * baseA;
        const inv = 1 - sa;
        dstR = tr * sa + dstR * inv;
        dstG = tg * sa + dstG * inv;
        dstB = tb * sa + dstB * inv;
        dstA = sa + dstA * inv;
      }

      const a = Math.max(0, Math.min(255, Math.round(dstA * 255)));
      if (a <= 0) continue;
      const off = (y * w + x) * 4;
      buf[off] = Math.min(a, Math.max(0, Math.round(dstB * 255)));
      buf[off + 1] = Math.min(a, Math.max(0, Math.round(dstG * 255)));
      buf[off + 2] = Math.min(a, Math.max(0, Math.round(dstR * 255)));
      buf[off + 3] = a;
    }
  }
  return buf;
}

/**
 * 创建 Win32 native 适配实例。所有业务模块通过注入此接口与系统交互，便于测试 stub。
 */
export function createNative() {
  const getApi = () => ensureWin32Bindings();
  const trayHandlers = new Map(); // hwnd -> { id, onEvent }
  const hotkeyHandlers = new Map(); // id -> { hwnd, modifiers, vk, onTrigger }
  const interactiveHandlers = new Map(); // hwnd -> { onClick }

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

  function readTokenIntegrityLevel(api, hToken) {
    let bufLen = 256;
    let buf = Buffer.alloc(bufLen);
    const retLen = [0];
    let ok = api.advapi32.GetTokenInformation(
      hToken,
      TOKEN_INTEGRITY_LEVEL_CLASS,
      buf,
      bufLen,
      retLen
    );
    if (!ok && retLen[0] > bufLen) {
      bufLen = retLen[0];
      buf = Buffer.alloc(bufLen);
      ok = api.advapi32.GetTokenInformation(
        hToken,
        TOKEN_INTEGRITY_LEVEL_CLASS,
        buf,
        bufLen,
        retLen
      );
    }
    if (!ok) return null;

    const label = api.koffi.decode(buf, api.types.TOKEN_MANDATORY_LABEL);
    const pSid = label?.Label?.Sid;
    if (!pSid) return null;

    const countPtr = api.advapi32.GetSidSubAuthorityCount(pSid);
    if (!countPtr) return null;
    const subAuthCount = api.koffi.decode(countPtr, 'uint8');
    if (!Number.isInteger(subAuthCount) || subAuthCount < 1) return null;

    const ridPtr = api.advapi32.GetSidSubAuthority(pSid, subAuthCount - 1);
    if (!ridPtr) return null;
    const rid = api.koffi.decode(ridPtr, 'uint32') >>> 0;
    // 保持 buf 在本作用域内存活直至解码完成
    void buf.length;
    return rid;
  }

  function readTokenElevation(api, hToken) {
    const buf = Buffer.alloc(4);
    const retLen = [0];
    const ok = api.advapi32.GetTokenInformation(
      hToken,
      TOKEN_ELEVATION_CLASS,
      buf,
      buf.length,
      retLen
    );
    if (!ok) return null;
    return buf.readUInt32LE(0) !== 0;
  }

  function getProcessIntegrityLevelByHandle(api, hProc) {
    const tokenOut = [0];
    if (!api.advapi32.OpenProcessToken(hProc, TOKEN_QUERY, tokenOut) || !tokenOut[0]) {
      return null;
    }
    const hToken = tokenOut[0];
    try {
      return readTokenIntegrityLevel(api, hToken);
    } finally {
      api.kernel32.CloseHandle(hToken);
    }
  }

  return {
    /**
     * 检测当前 daemon 进程是否以管理员/提权身份运行。
     * Windows 通过 OpenProcessToken + GetTokenInformation(TokenElevation) 检测；非 Windows 检测 uid===0。
     */
    isCurrentProcessElevated() {
      if (process.platform !== 'win32') {
        return typeof process.getuid === 'function' ? process.getuid() === 0 : false;
      }
      const api = getApi();
      const hProc = api.kernel32.GetCurrentProcess();
      const tokenOut = [0];
      if (!api.advapi32.OpenProcessToken(hProc, TOKEN_QUERY, tokenOut) || !tokenOut[0]) {
        return false;
      }
      const hToken = tokenOut[0];
      try {
        const elevated = readTokenElevation(api, hToken);
        if (elevated !== null) return elevated;
        const level = readTokenIntegrityLevel(api, hToken);
        return typeof level === 'number' && level >= INTEGRITY_LEVEL.HIGH;
      } finally {
        api.kernel32.CloseHandle(hToken);
      }
    },

    /**
     * 获取当前 daemon 进程的 Mandatory Integrity Level RID（失败返回 null）。
     */
    getCurrentProcessIntegrityLevel() {
      const api = getApi();
      const hProc = api.kernel32.GetCurrentProcess();
      return getProcessIntegrityLevelByHandle(api, hProc);
    },

    /**
     * 获取指定 PID 进程的 Mandatory Integrity Level RID（失败返回 null）。
     */
    getProcessIntegrityLevel(pid) {
      if (!Number.isInteger(pid) || pid <= 0) return null;
      const api = getApi();
      const hProc = api.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (!hProc) return null;
      try {
        return getProcessIntegrityLevelByHandle(api, hProc);
      } finally {
        api.kernel32.CloseHandle(hProc);
      }
    },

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

    getCursorPos() {
      const api = getApi();
      const pt = { x: 0, y: 0 };
      if (!api.user32.GetCursorPos(pt)) {
        throw new Error('GetCursorPos 调用失败');
      }
      return { x: pt.x, y: pt.y };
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

    /**
     * 获取主显示器分辨率与工作区（自动避开任务栏）。
     */
    getPrimaryScreenInfo() {
      const api = getApi();
      const width = api.user32.GetSystemMetrics(SM_CXSCREEN);
      const height = api.user32.GetSystemMetrics(SM_CYSCREEN);
      const wa = { left: 0, top: 0, right: width, bottom: Math.max(0, height - 48) };
      api.user32.SystemParametersInfoW(SPI_GETWORKAREA, 0, wa, 0);
      return {
        x: 0,
        y: 0,
        width,
        height,
        workArea: {
          x: wa.left,
          y: wa.top,
          width: Math.max(0, wa.right - wa.left),
          height: Math.max(0, wa.bottom - wa.top),
        },
      };
    },

    /**
     * 创建隐藏窗口并注册 Windows 系统托盘图标（Shell_NotifyIconW，支持回调事件与右键菜单）。
     */
    createTrayIcon({ id = 1, tooltip = '', colorRgb = [34, 197, 94], onEvent = null } = {}) {
      const api = getApi();
      const hInstance = Number(api.kernel32.GetModuleHandleW(null));
      // 使用隐藏的 WS_EX_TOOLWINDOW 顶层窗口（不显示、不进任务栏），以便 SetForegroundWindow + TrackPopupMenu 正常关闭菜单
      const hwnd = Number(
        api.user32.CreateWindowExW(
          WS_EX_TOOLWINDOW,
          'STATIC',
          '',
          WS_POPUP,
          0,
          0,
          0,
          0,
          0,
          0,
          hInstance,
          0
        )
      );
      if (!hwnd) {
        throw new Error('创建托盘隐藏窗口失败');
      }
      const icon = createTrayColorIcon(api, colorRgb);
      const nid = buildNotifyIconData(api, {
        hwnd,
        id,
        flags: NIF_ICON | NIF_TIP | NIF_MESSAGE,
        hIcon: icon.hIcon,
        tooltip,
        callbackMessage: WM_TRAYICON,
      });
      const ok = api.shell32.Shell_NotifyIconW(NIM_ADD, nid);
      if (!ok) {
        if (icon.owned && icon.hIcon) api.user32.DestroyIcon(icon.hIcon);
        api.user32.DestroyWindow(hwnd);
        throw new Error('Shell_NotifyIconW(NIM_ADD) 调用失败');
      }
      if (typeof onEvent === 'function') {
        trayHandlers.set(hwnd, { id, onEvent });
      }
      return { hwnd, id, hIcon: icon.hIcon, ownedIcon: icon.owned };
    },

    /**
     * 在当前鼠标位置弹出系统托盘右键菜单并返回选中的命令 ID（取消返回 0）。
     */
    showTrayMenu(handle, items = []) {
      if (!handle || !handle.hwnd || !Array.isArray(items) || items.length === 0) return 0;
      const api = getApi();
      const hMenu = Number(api.user32.CreatePopupMenu());
      if (!hMenu) {
        throw new Error('CreatePopupMenu 调用失败');
      }
      try {
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          if (item.type === 'separator') {
            api.user32.AppendMenuW(hMenu, MF_SEPARATOR, 0, null);
          } else {
            const flags =
              MF_STRING | (item.enabled === false ? MF_GRAYED | MF_DISABLED : 0);
            api.user32.AppendMenuW(hMenu, flags, Number(item.id) || 0, String(item.label ?? ''));
          }
        }
        const pt = { x: 0, y: 0 };
        api.user32.GetCursorPos(pt);
        api.user32.SetForegroundWindow(handle.hwnd);
        const cmdId = Number(
          api.user32.TrackPopupMenu(
            hMenu,
            TPM_LEFTALIGN | TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD,
            pt.x,
            pt.y,
            0,
            handle.hwnd,
            null
          )
        );
        api.user32.PostMessageW(handle.hwnd, WM_NULL, 0, 0);
        return cmdId;
      } finally {
        api.user32.DestroyMenu(hMenu);
      }
    },

    /**
     * 注册全局热键（RegisterHotKey），热键触发时在 pumpMessages 中回调 onTrigger。
     */
    registerHotKey({ id = 1, modifiers = 0, vk = 0, hwnd = 0, onTrigger = null } = {}) {
      const api = getApi();
      const hotkeyId = Number(id);
      const targetHwnd = Number(hwnd) || 0;
      const ok = Boolean(
        api.user32.RegisterHotKey(targetHwnd, hotkeyId, modifiers >>> 0, vk >>> 0)
      );
      if (!ok) {
        const errCode = Number(api.kernel32.GetLastError());
        return {
          ok: false,
          id: hotkeyId,
          errorCode: errCode,
          error: `RegisterHotKey 失败 (Win32 error ${errCode})`,
        };
      }
      hotkeyHandlers.set(hotkeyId, {
        hwnd: targetHwnd,
        modifiers: modifiers >>> 0,
        vk: vk >>> 0,
        onTrigger: typeof onTrigger === 'function' ? onTrigger : null,
      });
      return { ok: true, id: hotkeyId, hwnd: targetHwnd };
    },

    /**
     * 注销已注册的全局热键（UnregisterHotKey）。
     */
    unregisterHotKey(id) {
      const hotkeyId = Number(id);
      const entry = hotkeyHandlers.get(hotkeyId);
      hotkeyHandlers.delete(hotkeyId);
      const api = getApi();
      return Boolean(api.user32.UnregisterHotKey(entry?.hwnd ?? 0, hotkeyId));
    },

    /**
     * 更新系统托盘图标颜色与 tooltip 文本。
     */
    updateTrayIcon(handle, { tooltip = '', colorRgb = [34, 197, 94] } = {}) {
      if (!handle || !handle.hwnd) return false;
      const api = getApi();
      const nextIcon = createTrayColorIcon(api, colorRgb);
      const nid = buildNotifyIconData(api, {
        hwnd: handle.hwnd,
        id: handle.id,
        flags: NIF_ICON | NIF_TIP,
        hIcon: nextIcon.hIcon,
        tooltip,
      });
      const ok = api.shell32.Shell_NotifyIconW(NIM_MODIFY, nid);
      if (!ok) {
        if (nextIcon.owned && nextIcon.hIcon) api.user32.DestroyIcon(nextIcon.hIcon);
        throw new Error('Shell_NotifyIconW(NIM_MODIFY) 调用失败');
      }
      if (handle.ownedIcon && handle.hIcon) {
        api.user32.DestroyIcon(handle.hIcon);
      }
      handle.hIcon = nextIcon.hIcon;
      handle.ownedIcon = nextIcon.owned;
      return true;
    },

    /**
     * 移除系统托盘图标并销毁关联图标与隐藏窗口。
     */
    removeTrayIcon(handle) {
      if (!handle || !handle.hwnd) return false;
      const api = getApi();
      trayHandlers.delete(handle.hwnd);
      try {
        const nid = buildNotifyIconData(api, {
          hwnd: handle.hwnd,
          id: handle.id,
          flags: 0,
        });
        api.shell32.Shell_NotifyIconW(NIM_DELETE, nid);
      } finally {
        if (handle.ownedIcon && handle.hIcon) {
          api.user32.DestroyIcon(handle.hIcon);
          handle.hIcon = 0;
          handle.ownedIcon = false;
        }
        api.user32.DestroyWindow(handle.hwnd);
        handle.hwnd = 0;
      }
      return true;
    },

    /**
     * 创建分层置顶无标题 overlay 窗口（不抢焦点、不进任务栏；非 WS_EX_TRANSPARENT 时启用 SS_NOTIFY 以接收点击）。
     */
    createOverlayWindow({ exStyle, clickable = false }) {
      const api = getApi();
      const hInstance = Number(api.kernel32.GetModuleHandleW(null));
      const ex = exStyle >>> 0;
      const isClickable = Boolean(clickable) || (ex & WS_EX_TRANSPARENT) === 0;
      const dwStyle = isClickable ? (WS_POPUP | SS_NOTIFY) >>> 0 : WS_POPUP;
      const hwnd = Number(
        api.user32.CreateWindowExW(
          ex,
          'STATIC',
          '',
          dwStyle,
          0,
          0,
          1,
          1,
          0,
          0,
          hInstance,
          0
        )
      );
      if (!hwnd) {
        throw new Error('CreateWindowExW 创建 overlay 窗口失败');
      }
      return hwnd;
    },

    /**
     * 使用 UpdateLayeredWindow 绘制纯色矩形 overlay（用于屏幕四边提示框）。
     */
    renderSolidOverlay(hwnd, { x, y, width, height, colorRgb, alpha = 230 }) {
      const api = getApi();
      const w = Math.floor(width);
      const h = Math.floor(height);
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (!hwnd || w <= 0 || h <= 0) {
        if (hwnd) api.user32.ShowWindow(hwnd, SW_HIDE);
        return false;
      }

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      let hBrush = 0;
      try {
        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');
        hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
        if (!hBitmap) throw new Error('CreateCompatibleBitmap 失败');
        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);
        hBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(colorRgb));
        if (!hBrush) throw new Error('CreateSolidBrush 失败');
        api.user32.FillRect(memDC, { left: 0, top: 0, right: w, bottom: h }, hBrush);

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: Math.max(0, Math.min(255, Math.round(alpha))),
          AlphaFormat: 0,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: px, y: py },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制边框失败');
        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        return true;
      } finally {
        if (hBrush) api.gdi32.DeleteObject(hBrush);
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 使用 UpdateLayeredWindow + AC_SRC_ALPHA 绘制透明底彩色光标圆环与环内白色居中四角星芒图标，不抢焦点、不改系统光标。
     */
    renderRingOverlay(
      hwnd,
      {
        x = 0,
        y = 0,
        width,
        height,
        radius = 18,
        thickness = 3,
        icon = 'sparkle',
        iconColorRgb = [255, 255, 255],
        colorRgb = [37, 99, 235],
        alpha = 235,
      } = {}
    ) {
      const api = getApi();
      const rawSize = Math.floor(width ?? height ?? (Math.ceil(radius) + 2) * 2);
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (!hwnd || rawSize <= 0) {
        if (hwnd) api.user32.ShowWindow(hwnd, SW_HIDE);
        return false;
      }
      const size = Math.max(4, rawSize);
      const w = size;
      const h = size;

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      try {
        const pixels = buildRingPixelsBGRA({
          size,
          radius,
          thickness,
          colorRgb,
          alpha,
          icon,
          iconColorRgb,
        });

        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');

        const bmi = {
          bmiHeader: {
            biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
            biWidth: w,
            biHeight: -h, // top-down 32bpp 预乘 BGRA
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: w * h * 4,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
          },
          bmiColors: [0],
        };

        const bitsOut = [0];
        hBitmap = api.gdi32.CreateDIBSection(screenDC, bmi, DIB_RGB_COLORS, bitsOut, 0, 0);
        if (!hBitmap) throw new Error('CreateDIBSection 创建圆环位图失败');

        // SetDIBits 要求目标位图尚未选入任何 DC
        const copied = api.gdi32.SetDIBits(screenDC, hBitmap, 0, h, pixels, bmi, DIB_RGB_COLORS);
        if (copied === 0) throw new Error('SetDIBits 写入圆环像素失败');

        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: 255,
          AlphaFormat: AC_SRC_ALPHA,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: px, y: py },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制光标圆环失败');

        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        return true;
      } finally {
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 使用 UpdateLayeredWindow + AC_SRC_ALPHA 绘制透明底圆角 pill 控制者名牌，不抢焦点、完全鼠标穿透。
     */
    renderBadgeOverlay(
      hwnd,
      {
        x = 0,
        y = 0,
        width,
        height = 22,
        text = '',
        colorRgb = [37, 99, 235],
        bgColorRgb = [24, 24, 28],
        textColorRgb = [255, 255, 255],
        alpha = 235,
      } = {}
    ) {
      const api = getApi();
      const cleanText = typeof text === 'string' ? text.trim() : '';
      const measured = measureBadgeSize(cleanText, { height });
      const w = Math.floor(width ?? measured.width);
      const h = Math.floor(height ?? measured.height);
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (!hwnd || !cleanText || w <= 0 || h <= 0) {
        if (hwnd) api.user32.ShowWindow(hwnd, SW_HIDE);
        return false;
      }

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      try {
        const textMask = rasterizeBadgeTextMaskGDI(api, screenDC, {
          width: w,
          height: h,
          text: cleanText,
        });
        const pixels = buildBadgePixelsBGRA({
          width: w,
          height: h,
          text: cleanText,
          colorRgb,
          bgColorRgb,
          textColorRgb,
          alpha,
          textMask,
        });

        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');

        const bmi = {
          bmiHeader: {
            biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: w * h * 4,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
          },
          bmiColors: [0],
        };

        const bitsOut = [0];
        hBitmap = api.gdi32.CreateDIBSection(screenDC, bmi, DIB_RGB_COLORS, bitsOut, 0, 0);
        if (!hBitmap) throw new Error('CreateDIBSection 创建名牌位图失败');

        const copied = api.gdi32.SetDIBits(screenDC, hBitmap, 0, h, pixels, bmi, DIB_RGB_COLORS);
        if (copied === 0) throw new Error('SetDIBits 写入名牌像素失败');

        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: 255,
          AlphaFormat: AC_SRC_ALPHA,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: px, y: py },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制控制者名牌失败');

        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        return true;
      } finally {
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 使用与 renderDrawOverlay 相同的 Windows GDI 字体、纯公式固定行高与 DrawTextW(DT_CALCRECT | DT_SINGLELINE) 路径测量文字实际像素宽高。
     */
    measureDrawText({ text, fontSize = 18, maxWidth = 4096, maxHeight = 4096 } = {}) {
      const cleanText = typeof text === 'string' ? text : '';
      if (!cleanText) return { width: 0, height: 0 };
      const api = getApi();
      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      try {
        return measureDrawTextGDI(api, screenDC, {
          text: cleanText,
          fontSize,
          maxWidth,
          maxHeight,
        });
      } finally {
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 使用 UpdateLayeredWindow + AC_SRC_ALPHA 绘制透明底屏幕标注 overlay（click-through、不抢焦点）。
     */
    renderDrawOverlay(hwnd, { x = 0, y = 0, width, height, pixels = null, renderPixels = null } = {}) {
      const api = getApi();
      const w = Math.floor(width ?? 0);
      const h = Math.floor(height ?? 0);
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (!hwnd || w <= 0 || h <= 0) {
        if (hwnd) api.user32.ShowWindow(hwnd, SW_HIDE);
        return false;
      }

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      try {
        const textRasterizer = (text, opts = {}) =>
          rasterizeDrawTextMaskGDI(api, screenDC, { text, ...opts });
        const pixelBuf =
          pixels ?? (typeof renderPixels === 'function' ? renderPixels(textRasterizer) : null);
        if (!pixelBuf || pixelBuf.length < w * h * 4) {
          api.user32.ShowWindow(hwnd, SW_HIDE);
          return false;
        }

        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');

        const bmi = {
          bmiHeader: {
            biSize: api.koffi.sizeof(api.types.BITMAPINFOHEADER),
            biWidth: w,
            biHeight: -h, // top-down 32bpp 预乘 BGRA
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: w * h * 4,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
          },
          bmiColors: [0],
        };

        const bitsOut = [0];
        hBitmap = api.gdi32.CreateDIBSection(screenDC, bmi, DIB_RGB_COLORS, bitsOut, 0, 0);
        if (!hBitmap) throw new Error('CreateDIBSection 创建标注位图失败');

        const copied = api.gdi32.SetDIBits(screenDC, hBitmap, 0, h, pixelBuf, bmi, DIB_RGB_COLORS);
        if (copied === 0) throw new Error('SetDIBits 写入标注像素失败');

        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: 255,
          AlphaFormat: AC_SRC_ALPHA,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: px, y: py },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制屏幕标注失败');

        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        return true;
      } finally {
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 轻量移动已有分层 overlay 窗口位置并保持置顶（不重绘位图、不抢焦点）。
     */
    moveOverlayWindow(hwnd, { x = 0, y = 0 } = {}) {
      if (!hwnd) return false;
      const api = getApi();
      return Boolean(
        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          Math.floor(x),
          Math.floor(y),
          0,
          0,
          SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        )
      );
    },

    /**
     * 使用 UpdateLayeredWindow + GDI 绘制右下角状态小浮窗（避开任务栏、不抢焦点）。
     */
    renderBannerOverlay(
      hwnd,
      {
        text = '',
        workArea,
        borderColorRgb = [37, 99, 235],
        bgColorRgb = [24, 24, 28],
        textColorRgb = [255, 255, 255],
        alpha = 235,
        margin = 16,
      } = {}
    ) {
      const api = getApi();
      if (!hwnd || !text) {
        if (hwnd) api.user32.ShowWindow(hwnd, SW_HIDE);
        return false;
      }

      const wa = workArea ?? { x: 0, y: 0, width: 1280, height: 720 };
      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let hFont = 0;
      let oldFont = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      let bgBrush = 0;
      let accentBrush = 0;
      try {
        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');

        hFont = api.gdi32.CreateFontW(
          -16,
          0,
          0,
          0,
          FW_SEMIBOLD,
          0,
          0,
          0,
          DEFAULT_CHARSET,
          OUT_DEFAULT_PRECIS,
          CLIP_DEFAULT_PRECIS,
          CLEARTYPE_QUALITY,
          DEFAULT_PITCH | FF_SWISS,
          'Microsoft YaHei UI'
        );
        if (hFont) {
          oldFont = api.gdi32.SelectObject(memDC, hFont);
        }

        // 测量单行文字实际宽高
        const measureRect = { left: 0, top: 0, right: 0, bottom: 0 };
        api.user32.DrawTextW(
          memDC,
          text,
          -1,
          measureRect,
          DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX
        );
        const accentBarW = 5;
        const padX = 14;
        const padY = 10;
        const textW = Math.max(120, measureRect.right - measureRect.left);
        const textH = Math.max(18, measureRect.bottom - measureRect.top);
        const maxW = Math.max(240, Math.min(680, Math.max(240, wa.width - margin * 2)));
        const w = Math.min(maxW, accentBarW + padX * 2 + textW);
        const h = Math.max(36, textH + padY * 2);

        const posX = Math.max(wa.x, wa.x + wa.width - w - margin);
        const posY = Math.max(wa.y, wa.y + wa.height - h - margin);

        hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
        if (!hBitmap) throw new Error('CreateCompatibleBitmap 失败');
        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);

        bgBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(bgColorRgb));
        accentBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(borderColorRgb));
        if (!bgBrush || !accentBrush) throw new Error('CreateSolidBrush 失败');

        // 深色背景 + 左侧状态色条 + 细外框
        api.user32.FillRect(memDC, { left: 0, top: 0, right: w, bottom: h }, bgBrush);
        api.user32.FillRect(memDC, { left: 0, top: 0, right: accentBarW, bottom: h }, accentBrush);
        api.user32.FrameRect(memDC, { left: 0, top: 0, right: w, bottom: h }, accentBrush);

        // 绘制文字（使用 AlphaFormat=0 统一窗口透明度，避免 GDI 覆盖 alpha 字节）
        api.gdi32.SetBkMode(memDC, TRANSPARENT);
        api.gdi32.SetTextColor(memDC, rgbToColorRef(textColorRgb));
        api.user32.DrawTextW(
          memDC,
          text,
          -1,
          { left: accentBarW + padX, top: 0, right: w - padX, bottom: h },
          DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS
        );

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: Math.max(0, Math.min(255, Math.round(alpha))),
          AlphaFormat: 0,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: posX, y: posY },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制小浮窗失败');
        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        return true;
      } finally {
        if (bgBrush) api.gdi32.DeleteObject(bgBrush);
        if (accentBrush) api.gdi32.DeleteObject(accentBrush);
        if (oldFont && memDC) api.gdi32.SelectObject(memDC, oldFont);
        if (hFont) api.gdi32.DeleteObject(hFont);
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    /**
     * 使用 UpdateLayeredWindow + GDI 绘制右下角可点击 persist 保存提示卡（非 click-through、不抢焦点）。
     */
    renderPersistPromptOverlay(
      hwnd,
      {
        x = 0,
        y = 0,
        width = 312,
        height = 88,
        title = '保留这幅标注？',
        buttons = [],
        bgColorRgb = [24, 24, 28],
        borderColorRgb = [59, 130, 246],
        textColorRgb = [255, 255, 255],
        alpha = 242,
        onClick = null,
      } = {}
    ) {
      const api = getApi();
      const w = Math.floor(width);
      const h = Math.floor(height);
      const px = Math.floor(x);
      const py = Math.floor(y);
      if (!hwnd || w <= 0 || h <= 0) {
        if (hwnd) {
          interactiveHandlers.delete(Number(hwnd));
          api.user32.ShowWindow(hwnd, SW_HIDE);
        }
        return false;
      }

      const screenDC = api.user32.GetDC(0);
      if (!screenDC) throw new Error('GetDC(0) 失败');
      let memDC = 0;
      let titleFont = 0;
      let btnFont = 0;
      let oldFont = 0;
      let hBitmap = 0;
      let oldBmp = 0;
      let bgBrush = 0;
      let borderBrush = 0;
      const btnBrushes = [];
      try {
        memDC = api.gdi32.CreateCompatibleDC(screenDC);
        if (!memDC) throw new Error('CreateCompatibleDC 失败');

        hBitmap = api.gdi32.CreateCompatibleBitmap(screenDC, w, h);
        if (!hBitmap) throw new Error('CreateCompatibleBitmap 失败');
        oldBmp = api.gdi32.SelectObject(memDC, hBitmap);

        bgBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(bgColorRgb));
        borderBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(borderColorRgb));
        if (!bgBrush || !borderBrush) throw new Error('CreateSolidBrush 失败');

        api.user32.FillRect(memDC, { left: 0, top: 0, right: w, bottom: h }, bgBrush);
        api.user32.FrameRect(memDC, { left: 0, top: 0, right: w, bottom: h }, borderBrush);

        titleFont = api.gdi32.CreateFontW(
          -15,
          0,
          0,
          0,
          FW_SEMIBOLD,
          0,
          0,
          0,
          DEFAULT_CHARSET,
          OUT_DEFAULT_PRECIS,
          CLIP_DEFAULT_PRECIS,
          CLEARTYPE_QUALITY,
          DEFAULT_PITCH | FF_SWISS,
          'Microsoft YaHei UI'
        );
        btnFont = api.gdi32.CreateFontW(
          -13,
          0,
          0,
          0,
          FW_SEMIBOLD,
          0,
          0,
          0,
          DEFAULT_CHARSET,
          OUT_DEFAULT_PRECIS,
          CLIP_DEFAULT_PRECIS,
          CLEARTYPE_QUALITY,
          DEFAULT_PITCH | FF_SWISS,
          'Microsoft YaHei UI'
        );

        api.gdi32.SetBkMode(memDC, TRANSPARENT);
        api.gdi32.SetTextColor(memDC, rgbToColorRef(textColorRgb));
        if (titleFont) {
          oldFont = api.gdi32.SelectObject(memDC, titleFont);
        }
        api.user32.DrawTextW(
          memDC,
          String(title ?? ''),
          -1,
          { left: 14, top: 10, right: w - 14, bottom: 36 },
          DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS
        );

        if (btnFont) {
          api.gdi32.SelectObject(memDC, btnFont);
        }
        for (const btn of Array.isArray(buttons) ? buttons : []) {
          const btnRgb =
            btn.variant === 'primary'
              ? [37, 99, 235]
              : btn.variant === 'danger'
                ? [220, 38, 38]
                : [63, 63, 70];
          const bBrush = api.gdi32.CreateSolidBrush(rgbToColorRef(btnRgb));
          if (bBrush) {
            btnBrushes.push(bBrush);
            const rect = {
              left: Math.floor(btn.x),
              top: Math.floor(btn.y),
              right: Math.floor(btn.x + btn.width),
              bottom: Math.floor(btn.y + btn.height),
            };
            api.user32.FillRect(memDC, rect, bBrush);
            api.user32.DrawTextW(
              memDC,
              String(btn.label ?? ''),
              -1,
              rect,
              DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX
            );
          }
        }

        const blend = {
          BlendOp: AC_SRC_OVER,
          BlendFlags: 0,
          SourceConstantAlpha: Math.max(0, Math.min(255, Math.round(alpha))),
          AlphaFormat: 0,
        };
        const ok = api.user32.UpdateLayeredWindow(
          hwnd,
          screenDC,
          { x: px, y: py },
          { cx: w, cy: h },
          memDC,
          { x: 0, y: 0 },
          0,
          blend,
          ULW_ALPHA
        );
        if (!ok) throw new Error('UpdateLayeredWindow 绘制 persist 提示卡失败');
        api.user32.SetWindowPos(
          hwnd,
          HWND_TOPMOST,
          0,
          0,
          0,
          0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        );
        if (typeof onClick === 'function') {
          interactiveHandlers.set(Number(hwnd), { onClick });
        } else {
          interactiveHandlers.delete(Number(hwnd));
        }
        return true;
      } finally {
        for (const b of btnBrushes) api.gdi32.DeleteObject(b);
        if (bgBrush) api.gdi32.DeleteObject(bgBrush);
        if (borderBrush) api.gdi32.DeleteObject(borderBrush);
        if (oldFont && memDC) api.gdi32.SelectObject(memDC, oldFont);
        if (titleFont) api.gdi32.DeleteObject(titleFont);
        if (btnFont) api.gdi32.DeleteObject(btnFont);
        if (oldBmp && memDC) api.gdi32.SelectObject(memDC, oldBmp);
        if (hBitmap) api.gdi32.DeleteObject(hBitmap);
        if (memDC) api.gdi32.DeleteDC(memDC);
        api.user32.ReleaseDC(0, screenDC);
      }
    },

    hideOverlayWindow(hwnd) {
      if (!hwnd) return false;
      interactiveHandlers.delete(Number(hwnd));
      const api = getApi();
      return Boolean(api.user32.ShowWindow(hwnd, SW_HIDE));
    },

    destroyOverlayWindow(hwnd) {
      if (!hwnd) return false;
      interactiveHandlers.delete(Number(hwnd));
      const api = getApi();
      return Boolean(api.user32.DestroyWindow(hwnd));
    },

    /**
     * 非阻塞排空当前线程的 Win32 窗口消息队列，分发全局热键（WM_HOTKEY）、托盘交互（WM_TRAYICON）与可点击浮窗（WM_LBUTTONUP）。
     */
    pumpMessages(maxBatch = 64) {
      const api = getApi();
      const msg = {
        hwnd: 0,
        message: 0,
        wParam: 0,
        lParam: 0,
        time: 0,
        pt: { x: 0, y: 0 },
      };
      let count = 0;
      while (count < maxBatch && api.user32.PeekMessageW(msg, 0, 0, 0, PM_REMOVE)) {
        const msgId = Number(msg.message);
        if (msgId === WM_HOTKEY) {
          const hotkeyId = Number(msg.wParam);
          const entry = hotkeyHandlers.get(hotkeyId);
          if (entry && typeof entry.onTrigger === 'function') {
            try {
              entry.onTrigger({
                id: hotkeyId,
                wParam: hotkeyId,
                lParam: Number(msg.lParam),
              });
            } catch {
              // 热键回调异常不得拖垮消息泵
            }
          }
        } else if (msgId === WM_TRAYICON) {
          const hwnd = Number(msg.hwnd);
          const entry = trayHandlers.get(hwnd);
          if (entry && typeof entry.onEvent === 'function') {
            try {
              entry.onEvent({
                hwnd,
                id: Number(msg.wParam),
                mouseMsg: Number(msg.lParam) & 0xffff,
              });
            } catch {
              // 托盘事件回调异常不得拖垮消息泵
            }
          }
        } else if (msgId === WM_LBUTTONUP) {
          const hwnd = Number(msg.hwnd);
          const entry = interactiveHandlers.get(hwnd);
          if (entry && typeof entry.onClick === 'function') {
            const lp = Number(msg.lParam) >>> 0;
            const localX = (lp << 16) >> 16;
            const localY = ((lp >>> 16) << 16) >> 16;
            try {
              entry.onClick({ hwnd, x: localX, y: localY });
            } catch {
              // 交互浮窗回调异常不得拖垮消息泵
            }
          } else {
            api.user32.TranslateMessage(msg);
            api.user32.DispatchMessageW(msg);
          }
        } else {
          api.user32.TranslateMessage(msg);
          api.user32.DispatchMessageW(msg);
        }
        count += 1;
      }
      return count;
    },
  };
}
