// Adapted patterns from Valen-Team/open-skydive (Apache License 2.0).
// SPDX-License-Identifier: Apache-2.0

import { createRequire } from 'node:module';
import { sanitizeControl } from './safety.mjs';

export const DEFAULT_MAX_NODES = 120;
export const MAX_NODES_LIMIT = 400;
export const DEFAULT_TIME_BUDGET_MS = 250;

// 无名结构容器噪音集合：无 name、未获焦且非密码控件时跳过上报，但仍展开其子节点
export const NOISE_CONTAINER_ROLES = new Set([
  'pane',
  'group',
  'custom',
  'separator',
  'thumb',
  'scrollbar',
]);

/**
 * 判断 UIA 节点是否为无意义的空结构容器噪音。
 */
export function isNoisyEmptyContainer(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.focused || node.sensitive || node.isPassword) return false;
  const name = typeof node.name === 'string' ? node.name.trim() : '';
  if (name.length > 0) return false;
  return NOISE_CONTAINER_ROLES.has(String(node.role ?? '').toLowerCase());
}

// UIA 属性 ID（CacheRequest 仅缓存结构与状态属性，绝不缓存 Name 与 Value）
export const UIA_PROP = Object.freeze({
  BOUNDING_RECTANGLE: 30001,
  CONTROL_TYPE: 30003,
  NAME: 30005, // 禁止加入 CacheRequest
  HAS_KEYBOARD_FOCUS: 30008,
  IS_ENABLED: 30010,
  IS_PASSWORD: 30019,
  IS_OFFSCREEN: 30022,
  VALUE_VALUE: 30045, // 禁止加入 CacheRequest 且永不读取敏感控件值
  EXPAND_COLLAPSE_STATE: 30070,
  SELECTION_ITEM_IS_SELECTED: 30079,
  TOGGLE_STATE: 30086,
});

// CacheRequest 允许缓存的属性清单（不含 Name / Value）
export const UIA_CACHE_PROPERTY_IDS = Object.freeze([
  UIA_PROP.BOUNDING_RECTANGLE,
  UIA_PROP.CONTROL_TYPE,
  UIA_PROP.HAS_KEYBOARD_FOCUS,
  UIA_PROP.IS_ENABLED,
  UIA_PROP.IS_PASSWORD,
  UIA_PROP.IS_OFFSCREEN,
  UIA_PROP.EXPAND_COLLAPSE_STATE,
  UIA_PROP.SELECTION_ITEM_IS_SELECTED,
  UIA_PROP.TOGGLE_STATE,
]);

// 严禁缓存的属性集合
export const FORBIDDEN_CACHE_PROPERTY_IDS = Object.freeze([
  UIA_PROP.NAME,
  UIA_PROP.VALUE_VALUE,
]);

// UIA ControlTypeId -> 统一 role 名称
export const CONTROL_TYPE_TO_ROLE = Object.freeze({
  50000: 'button',
  50001: 'calendar',
  50002: 'checkbox',
  50003: 'combobox',
  50004: 'edit',
  50005: 'hyperlink',
  50006: 'image',
  50007: 'listitem',
  50008: 'list',
  50009: 'menu',
  50010: 'menubar',
  50011: 'menuitem',
  50012: 'progressbar',
  50013: 'radiobutton',
  50014: 'scrollbar',
  50015: 'slider',
  50016: 'spinner',
  50017: 'statusbar',
  50018: 'tab',
  50019: 'tabitem',
  50020: 'text',
  50021: 'toolbar',
  50022: 'tooltip',
  50023: 'tree',
  50024: 'treeitem',
  50025: 'custom',
  50026: 'group',
  50027: 'thumb',
  50028: 'datagrid',
  50029: 'dataitem',
  50030: 'document',
  50031: 'splitbutton',
  50032: 'window',
  50033: 'pane',
  50034: 'header',
  50035: 'headeritem',
  50036: 'table',
  50037: 'titlebar',
  50038: 'separator',
  50039: 'semanticzoom',
  50040: 'appbar',
});

// CLSID_CUIAutomation {ff48dba4-60ef-4201-aa87-54103eef594e}
const CLSID_CUIAutomation = Buffer.from([
  0xa4, 0xdb, 0x48, 0xff, 0xef, 0x60, 0x01, 0x42,
  0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e,
]);

// IID_IUIAutomation {30cbe57d-d9d0-452a-ab13-7ac5ac4825ee}
const IID_IUIAutomation = Buffer.from([
  0x7d, 0xe5, 0xcb, 0x30, 0xd0, 0xd9, 0x2a, 0x45,
  0xab, 0x13, 0x7a, 0xc5, 0xac, 0x48, 0x25, 0xee,
]);

// COM vtable 槽位索引（依据 Windows SDK UIAutomationClient.h）
const VTBL = Object.freeze({
  IUNKNOWN_RELEASE: 2,
  UIA_ELEMENT_FROM_HANDLE: 6,
  UIA_ELEMENT_FROM_HANDLE_BUILD_CACHE: 10,
  UIA_GET_CONTROL_VIEW_WALKER: 14,
  UIA_CREATE_CACHE_REQUEST: 20,
  CACHE_ADD_PROPERTY: 3,
  WALKER_FIRST_CHILD_BUILD_CACHE: 10,
  WALKER_NEXT_SIBLING_BUILD_CACHE: 12,
  EL_BUILD_UPDATED_CACHE: 9,
  EL_GET_CURRENT_NAME: 23,
  EL_GET_CACHED_CONTROL_TYPE: 53,
  EL_GET_CACHED_HAS_KEYBOARD_FOCUS: 58,
  EL_GET_CACHED_IS_ENABLED: 60,
  EL_GET_CACHED_IS_PASSWORD: 67,
  EL_GET_CACHED_IS_OFFSCREEN: 70,
  EL_GET_CACHED_BOUNDING_RECTANGLE: 75,
});

const COINIT_MULTITHREADED = 0x0;
const CLSCTX_INPROC_SERVER = 0x1;
const RPC_E_CHANGED_MODE = -2147417850; // 0x80010106
const PTR_SIZE = process.arch === 'ia32' ? 4 : 8;

let cachedCom = null;

/**
 * 规范化单个 UIA 原始节点并执行密码控件脱敏。
 */
export function normalizeUiaNode(raw) {
  const role =
    typeof raw.role === 'string'
      ? raw.role
      : CONTROL_TYPE_TO_ROLE[raw.controlType] ?? 'unknown';
  const isPassword = Boolean(raw.isPassword || raw.sensitive);
  const ctrl = {
    id: raw.id,
    role,
    // 密码控件强制脱敏为空串，绝不读取/透传其名称或值
    name: isPassword ? '' : String(raw.name ?? ''),
    rect: {
      x: Math.round(raw.rect?.x ?? 0),
      y: Math.round(raw.rect?.y ?? 0),
      width: Math.max(0, Math.round(raw.rect?.width ?? 0)),
      height: Math.max(0, Math.round(raw.rect?.height ?? 0)),
    },
    enabled: Boolean(raw.enabled),
    focused: Boolean(raw.focused),
    sensitive: isPassword,
  };
  if (raw.selected !== undefined) ctrl.selected = Boolean(raw.selected);
  if (raw.checked !== undefined) ctrl.checked = Boolean(raw.checked);
  if (raw.expanded !== undefined) ctrl.expanded = Boolean(raw.expanded);
  return sanitizeControl(ctrl);
}

/**
 * 懒加载 Win32 COM + IUIAutomation 绑定。非 win32 平台仅在调用时抛错。
 */
function ensureComBindings() {
  if (cachedCom) return cachedCom;
  if (process.platform !== 'win32') {
    throw new Error(`UIA COM 仅支持 win32 平台，当前为 ${process.platform}`);
  }
  const require = createRequire(import.meta.url);
  const koffi = require('koffi');

  const RECT_COM = koffi.struct('UIA_RECT', {
    left: 'int32',
    top: 'int32',
    right: 'int32',
    bottom: 'int32',
  });

  const ole32 = koffi.load('ole32.dll');
  const oleaut32 = koffi.load('oleaut32.dll');

  const CoInitializeEx = ole32.func('int32 __stdcall CoInitializeEx(void *pvReserved, uint32 dwCoInit)');
  const CoCreateInstance = ole32.func(
    'int32 __stdcall CoCreateInstance(uint8 *rclsid, void *pUnkOuter, uint32 dwClsContext, uint8 *riid, _Out_ void **ppv)'
  );
  const SysFreeString = oleaut32.func('void __stdcall SysFreeString(void *bstr)');
  const SysStringLen = oleaut32.func('uint32 __stdcall SysStringLen(void *bstr)');

  const hrInit = CoInitializeEx(null, COINIT_MULTITHREADED);
  if (hrInit < 0 && hrInit !== RPC_E_CHANGED_MODE) {
    throw new Error(`CoInitializeEx 失败: 0x${(hrInit >>> 0).toString(16)}`);
  }

  const outAutomation = [null];
  const hrCreate = CoCreateInstance(
    CLSID_CUIAutomation,
    null,
    CLSCTX_INPROC_SERVER,
    IID_IUIAutomation,
    outAutomation
  );
  if (hrCreate < 0 || !outAutomation[0]) {
    throw new Error(`CoCreateInstance(CUIAutomation) 失败: 0x${(hrCreate >>> 0).toString(16)}`);
  }

  // COM vtable 方法原型
  const protoRelease = koffi.proto('uint32 __stdcall ComRelease(void *self)');
  const protoElementFromHandle = koffi.proto(
    'int32 __stdcall UiaElementFromHandle(void *self, uintptr hwnd, _Out_ void **element)'
  );
  const protoGetControlViewWalker = koffi.proto(
    'int32 __stdcall UiaGetControlViewWalker(void *self, _Out_ void **walker)'
  );
  const protoCreateCacheRequest = koffi.proto(
    'int32 __stdcall UiaCreateCacheRequest(void *self, _Out_ void **cacheRequest)'
  );
  const protoCacheAddProperty = koffi.proto(
    'int32 __stdcall UiaCacheAddProperty(void *self, int32 propertyId)'
  );
  const protoBuildUpdatedCache = koffi.proto(
    'int32 __stdcall UiaBuildUpdatedCache(void *self, void *cacheRequest, _Out_ void **updated)'
  );
  const protoWalkerChildCache = koffi.proto(
    'int32 __stdcall UiaWalkerChildCache(void *self, void *element, void *cacheRequest, _Out_ void **outEl)'
  );
  const protoGetInt = koffi.proto('int32 __stdcall UiaGetInt(void *self, _Out_ int32 *retVal)');
  const protoGetRect = koffi.proto('int32 __stdcall UiaGetRect(void *self, _Out_ UIA_RECT *retVal)');
  const protoGetBstr = koffi.proto('int32 __stdcall UiaGetBstr(void *self, _Out_ void **retVal)');

  function vtableFn(comPtr, slotIndex, proto) {
    const vtablePtr = koffi.decode(comPtr, 'void *');
    const slotPtr = koffi.decode(vtablePtr, slotIndex * PTR_SIZE, 'void *');
    return koffi.decode(slotPtr, proto);
  }

  function releaseCom(ptr) {
    if (!ptr) return;
    try {
      vtableFn(ptr, VTBL.IUNKNOWN_RELEASE, protoRelease)(ptr);
    } catch {
      // ignore
    }
  }

  function readBstr(bstrPtr) {
    if (!bstrPtr) return '';
    try {
      const len = SysStringLen(bstrPtr);
      if (len === 0) return '';
      const raw = koffi.decode(bstrPtr, koffi.array('uint16', len));
      return Buffer.from(raw.buffer, raw.byteOffset, len * 2).toString('utf16le');
    } finally {
      SysFreeString(bstrPtr);
    }
  }

  const automation = outAutomation[0];
  cachedCom = {
    automation,
    vtableFn,
    releaseCom,
    readBstr,
    protos: {
      protoElementFromHandle,
      protoGetControlViewWalker,
      protoCreateCacheRequest,
      protoCacheAddProperty,
      protoBuildUpdatedCache,
      protoWalkerChildCache,
      protoGetInt,
      protoGetRect,
      protoGetBstr,
    },
  };
  return cachedCom;
}

/**
 * 创建 UIA 控件树读取器。
 * - CacheRequest 仅缓存结构/状态属性，绝不缓存 Name 与 Value。
 * - 遇到 IsPassword=true 的控件，绝不读取 Name 或 Value/Text。
 * - 严格遵守 timeBudgetMs 与 maxNodes 预算，超限标 truncated:true。
 */
export function createUiaProvider() {
  return {
    snapshot(hwnd, { maxNodes = DEFAULT_MAX_NODES, timeBudgetMs = DEFAULT_TIME_BUDGET_MS } = {}) {
      const com = ensureComBindings();
      const { automation, vtableFn, releaseCom, readBstr, protos } = com;
      const limitNodes = Math.min(MAX_NODES_LIMIT, Math.max(1, Math.floor(maxNodes)));
      const deadline = performance.now() + Math.max(1, timeBudgetMs);

      const elFromHwnd = vtableFn(automation, VTBL.UIA_ELEMENT_FROM_HANDLE, protos.protoElementFromHandle);
      const getWalker = vtableFn(automation, VTBL.UIA_GET_CONTROL_VIEW_WALKER, protos.protoGetControlViewWalker);
      const createCache = vtableFn(automation, VTBL.UIA_CREATE_CACHE_REQUEST, protos.protoCreateCacheRequest);

      const rootOut = [null];
      if (elFromHwnd(automation, Number(hwnd), rootOut) < 0 || !rootOut[0]) {
        return { controls: [], truncated: false };
      }

      const walkerOut = [null];
      const cacheOut = [null];
      let rootCached = null;
      try {
        if (getWalker(automation, walkerOut) < 0 || !walkerOut[0]) {
          return { controls: [], truncated: false };
        }
        if (createCache(automation, cacheOut) < 0 || !cacheOut[0]) {
          return { controls: [], truncated: false };
        }

        const cacheReq = cacheOut[0];
        const addProp = vtableFn(cacheReq, VTBL.CACHE_ADD_PROPERTY, protos.protoCacheAddProperty);
        // 仅添加白名单结构/状态属性，严禁加入 Name(30005) 与 Value(30045)
        for (const propId of UIA_CACHE_PROPERTY_IDS) {
          addProp(cacheReq, propId);
        }

        const updatedOut = [null];
        const buildCache = vtableFn(rootOut[0], VTBL.EL_BUILD_UPDATED_CACHE, protos.protoBuildUpdatedCache);
        if (buildCache(rootOut[0], cacheReq, updatedOut) < 0 || !updatedOut[0]) {
          return { controls: [], truncated: false };
        }
        rootCached = updatedOut[0];

        const walker = walkerOut[0];
        const getFirstChild = vtableFn(walker, VTBL.WALKER_FIRST_CHILD_BUILD_CACHE, protos.protoWalkerChildCache);
        const getNextSibling = vtableFn(walker, VTBL.WALKER_NEXT_SIBLING_BUILD_CACHE, protos.protoWalkerChildCache);

        const controls = [];
        let truncated = false;

        // 迭代 BFS 遍历，控制内存与时间预算
        const queue = [rootCached];
        rootCached = null; // 交由 queue 统一释放

        while (queue.length > 0) {
          const el = queue.shift();
          try {
            if (controls.length >= limitNodes || performance.now() >= deadline) {
              truncated = true;
              break;
            }

            const outInt = [0];
            const rect = { left: 0, top: 0, right: 0, bottom: 0 };

            // 先读缓存状态属性
            const isOffscreenHr = vtableFn(el, VTBL.EL_GET_CACHED_IS_OFFSCREEN, protos.protoGetInt)(el, outInt);
            const isOffscreen = isOffscreenHr >= 0 && outInt[0] !== 0;

            const isPwdHr = vtableFn(el, VTBL.EL_GET_CACHED_IS_PASSWORD, protos.protoGetInt)(el, outInt);
            const isPassword = isPwdHr >= 0 && outInt[0] !== 0;

            const ctHr = vtableFn(el, VTBL.EL_GET_CACHED_CONTROL_TYPE, protos.protoGetInt)(el, outInt);
            const controlType = ctHr >= 0 ? outInt[0] : 0;

            const enabledHr = vtableFn(el, VTBL.EL_GET_CACHED_IS_ENABLED, protos.protoGetInt)(el, outInt);
            const enabled = enabledHr >= 0 ? outInt[0] !== 0 : true;

            const focusHr = vtableFn(el, VTBL.EL_GET_CACHED_HAS_KEYBOARD_FOCUS, protos.protoGetInt)(el, outInt);
            const focused = focusHr >= 0 && outInt[0] !== 0;

            const rectHr = vtableFn(el, VTBL.EL_GET_CACHED_BOUNDING_RECTANGLE, protos.protoGetRect)(el, rect);
            const width = rectHr >= 0 ? Math.max(0, rect.right - rect.left) : 0;
            const height = rectHr >= 0 ? Math.max(0, rect.bottom - rect.top) : 0;

            if (!isOffscreen && width > 0 && height > 0) {
              let name = '';
              // 仅非密码控件按需读取 CurrentName；密码控件永不读 Name/Value/Text
              if (!isPassword) {
                const bstrOut = [null];
                if (vtableFn(el, VTBL.EL_GET_CURRENT_NAME, protos.protoGetBstr)(el, bstrOut) >= 0 && bstrOut[0]) {
                  name = readBstr(bstrOut[0]);
                }
              }
              const normalized = normalizeUiaNode({
                controlType,
                name,
                rect: { x: rect.left, y: rect.top, width, height },
                enabled,
                focused,
                isPassword,
              });
              if (!isNoisyEmptyContainer(normalized)) {
                controls.push(normalized);
              }
            }

            // 展开子节点
            if (controls.length < limitNodes && performance.now() < deadline) {
              const childOut = [null];
              if (getFirstChild(walker, el, cacheReq, childOut) >= 0 && childOut[0]) {
                let child = childOut[0];
                while (child) {
                  if (queue.length + controls.length >= limitNodes * 2 || performance.now() >= deadline) {
                    releaseCom(child);
                    truncated = true;
                    break;
                  }
                  queue.push(child);
                  const nextOut = [null];
                  if (getNextSibling(walker, child, cacheReq, nextOut) >= 0 && nextOut[0]) {
                    child = nextOut[0];
                  } else {
                    child = null;
                  }
                }
              }
            }
          } finally {
            releaseCom(el);
          }
        }

        // 释放队列中未处理的 COM 引用
        while (queue.length > 0) {
          releaseCom(queue.shift());
        }

        return { controls, truncated };
      } finally {
        releaseCom(rootCached);
        releaseCom(cacheOut[0]);
        releaseCom(walkerOut[0]);
        releaseCom(rootOut[0]);
      }
    },
  };
}
