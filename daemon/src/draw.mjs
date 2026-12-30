// 屏幕标注 overlay 模块：复用 indicator 透明分层窗口（click-through、不抢焦点），
// 支持 text / rect / circle / ellipse / arrow / line / path 屏幕绝对坐标标注、
// TTL 自动消失、最多 20 组淘汰最旧、用户介入退让（yielding）全清与 Esc 急停清除；
// 日志只记类型/坐标/文字长度/点数，绝不记原文。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePngFromBgra } from './capture.mjs';
import { BUILD_ID } from './build.mjs';
import { computeDrawTextLineHeight } from './native.mjs';
import {
  DEFAULT_USER_INPUT_POLL_INTERVAL_MS,
  INTERACTIVE_OVERLAY_EX_STYLE,
  OVERLAY_EX_STYLE,
} from './indicator.mjs';

export { computeDrawTextLineHeight };

export const DEFAULT_DRAW_TTL_MS = 5000;
export const MAX_DRAW_TTL_MS = 60000;
export const MAX_DRAW_GROUPS = 20;
export const MAX_SHAPES_PER_GROUP = 100;
export const MAX_PATH_POINTS = 2000;
export const MAX_DRAW_ANIMATE_MS = 60000;
export const DRAW_ANIMATE_FPS = 30;
export const DRAW_ANIMATE_FRAME_MS = Math.round(1000 / DRAW_ANIMATE_FPS);
export const MAX_DRAW_ID_LENGTH = 64;
export const MAX_DRAW_CANVAS_DIM = 4096;

export const DEFAULT_PERSIST_PROMPT_TIMEOUT_MS = 15000;
export const DEFAULT_DRAW_SAVES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'saves'
);
export const DEFAULT_SAVE_CROP_PADDING_PX = 16;
export const PERSIST_PROMPT_TITLE = '保留这幅标注？';
export const PERSIST_PROMPT_CARD_WIDTH = 312;
export const PERSIST_PROMPT_CARD_HEIGHT = 88;
export const PERSIST_PROMPT_ACTIONS = Object.freeze([
  Object.freeze({ id: 'save', label: '保存', variant: 'primary' }),
  Object.freeze({ id: 'keep', label: '保留在桌面', variant: 'secondary' }),
  Object.freeze({ id: 'discard', label: '丢弃', variant: 'danger' }),
]);

export const DEFAULT_DRAW_COLOR = '#2563eb';
export const DEFAULT_DRAW_COLOR_RGB = Object.freeze([37, 99, 235]); // 与 acting 蓝一致
export const DEFAULT_DRAW_ALPHA = 235;
export const DEFAULT_DRAW_STROKE_WIDTH = 3;
export const MAX_DRAW_STROKE_WIDTH = 64;
export const DEFAULT_DRAW_FONT_SIZE = 18;
export const MIN_DRAW_FONT_SIZE = 8;
export const MAX_DRAW_FONT_SIZE = 128;
export const DEFAULT_RECT_LABEL_PADDING = 8;
export const MAX_RECT_LABEL_PADDING = 256;

export const DRAW_SHAPE_TYPES = Object.freeze([
  'text',
  'rect',
  'circle',
  'ellipse',
  'arrow',
  'line',
  'path',
]);

const DRAW_SHAPE_TYPE_SET = new Set(DRAW_SHAPE_TYPES);

const NAMED_COLORS = Object.freeze({
  blue: [37, 99, 235],
  red: [239, 68, 68],
  green: [34, 197, 94],
  yellow: [234, 179, 8],
  orange: [249, 115, 22],
  purple: [168, 85, 247],
  cyan: [6, 182, 212],
  magenta: [217, 70, 239],
  pink: [236, 72, 153],
  teal: [20, 184, 166],
  lime: [132, 204, 22],
  white: [255, 255, 255],
  black: [0, 0, 0],
  gray: [107, 114, 128],
  grey: [107, 114, 128],
});

// 5x7 ASCII 位图字形表（非 Win32 单测或 GDI 字体创建失败时的保底文字栅格化）
const FALLBACK_GLYPHS_5X7 = Object.freeze({
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  '"': [0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00],
  '#': [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  '$': [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "'": [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '*': [0x00, 0x0a, 0x04, 0x1f, 0x04, 0x0a, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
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
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  ';': [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
  '<': [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  '=': [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  '>': [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  '@': [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e],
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
  '[': [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  '\\': [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01],
  ']': [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  '^': [0x04, 0x0a, 0x11, 0x00, 0x00, 0x00, 0x00],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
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

// 非 ASCII/CJK 字符在无 GDI 环境下的保底字形（清晰方框交叉纹，保证像素非空）
const FALLBACK_UNKNOWN_GLYPH_5X7 = Object.freeze([0x1f, 0x11, 0x15, 0x15, 0x15, 0x11, 0x1f]);

export class DrawValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'DrawValidationError';
    this.statusCode = 400;
    this.details = details;
  }
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * 解析颜色为 { colorRgb: [r, g, b], alpha: 0..255 }。
 * 支持 #rgb / #rrggbb / #rrggbbaa、常用颜色名、rgb()/rgba() 与 [r,g,b(,a)] 数组；缺省默认蓝色。
 */
export function parseDrawColor(
  color,
  { fallbackRgb = DEFAULT_DRAW_COLOR_RGB, fallbackAlpha = DEFAULT_DRAW_ALPHA } = {}
) {
  if (color === undefined || color === null || color === '') {
    return {
      colorRgb: [fallbackRgb[0], fallbackRgb[1], fallbackRgb[2]],
      alpha: fallbackAlpha,
    };
  }

  if (Array.isArray(color)) {
    if (color.length !== 3 && color.length !== 4) {
      throw new DrawValidationError('颜色数组必须为 [r, g, b] 或 [r, g, b, a]');
    }
    const nums = color.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) {
      throw new DrawValidationError('颜色数组包含非法数值');
    }
    const r = Math.max(0, Math.min(255, Math.round(nums[0])));
    const g = Math.max(0, Math.min(255, Math.round(nums[1])));
    const b = Math.max(0, Math.min(255, Math.round(nums[2])));
    let alpha = fallbackAlpha;
    if (color.length === 4) {
      alpha =
        nums[3] >= 0 && nums[3] <= 1
          ? Math.round(nums[3] * 255)
          : Math.max(0, Math.min(255, Math.round(nums[3])));
    }
    return { colorRgb: [r, g, b], alpha };
  }

  if (typeof color !== 'string') {
    throw new DrawValidationError(`非法颜色值: ${String(color)}`);
  }

  const s = color.trim().toLowerCase();
  if (!s) {
    return {
      colorRgb: [fallbackRgb[0], fallbackRgb[1], fallbackRgb[2]],
      alpha: fallbackAlpha,
    };
  }

  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, s)) {
    const rgb = NAMED_COLORS[s];
    return { colorRgb: [rgb[0], rgb[1], rgb[2]], alpha: fallbackAlpha };
  }

  const hexMatch = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return {
        colorRgb: [
          parseInt(hex[0] + hex[0], 16),
          parseInt(hex[1] + hex[1], 16),
          parseInt(hex[2] + hex[2], 16),
        ],
        alpha: fallbackAlpha,
      };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : fallbackAlpha;
    return { colorRgb: [r, g, b], alpha };
  }

  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/.exec(
      s
    );
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))));
    let alpha = fallbackAlpha;
    if (rgbMatch[4] !== undefined) {
      const aVal = Number(rgbMatch[4]);
      alpha =
        aVal >= 0 && aVal <= 1
          ? Math.round(aVal * 255)
          : Math.max(0, Math.min(255, Math.round(aVal)));
    }
    return { colorRgb: [r, g, b], alpha };
  }

  throw new DrawValidationError(`无法解析的颜色值: "${color}"`);
}

function parseStrokeWidth(raw, fallback = DEFAULT_DRAW_STROKE_WIDTH, label = 'strokeWidth') {
  if (raw === undefined || raw === null) return fallback;
  if (!isFiniteNum(raw) || raw <= 0) {
    throw new DrawValidationError(`${label} 必须为正数`);
  }
  return Math.max(1, Math.min(MAX_DRAW_STROKE_WIDTH, raw));
}

function parseFontSize(raw, fallback = DEFAULT_DRAW_FONT_SIZE) {
  if (raw === undefined || raw === null) return fallback;
  if (!isFiniteNum(raw) || raw <= 0) {
    throw new DrawValidationError('fontSize 必须为正数');
  }
  return Math.max(MIN_DRAW_FONT_SIZE, Math.min(MAX_DRAW_FONT_SIZE, Math.round(raw)));
}

function parseAnimateMs(raw, fallback = 0, label = 'animateMs') {
  if (raw === undefined || raw === null) return fallback;
  if (!isFiniteNum(raw) || raw < 0) {
    throw new DrawValidationError(`${label} 必须为非负数（毫秒）`);
  }
  if (raw === 0) return 0;
  return Math.max(1, Math.min(MAX_DRAW_ANIMATE_MS, Math.round(raw)));
}

function deduplicatePathPoints(points) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const out = [{ x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) >= 1e-6) {
      out.push({ x: curr.x, y: curr.y });
    }
  }
  return out;
}

/**
 * 纯函数：对路径点列进行向心 Catmull-Rom 样条拟合（alpha = 0.5，无尖点、不过冲）。
 * 当去重后点数 < 3 时直接返回去重点列。
 */
export function fitCatmullRomPath(points, { maxTotalSegments = 8000 } = {}) {
  const clean = deduplicatePathPoints(points);
  if (clean.length < 3) return clean;

  const n = clean.length;
  const segCount = n - 1;
  const maxStepsPerSeg = Math.max(1, Math.min(32, Math.floor(maxTotalSegments / segCount)));

  const first = clean[0];
  const second = clean[1];
  const prevLast = clean[n - 2];
  const last = clean[n - 1];
  const ext = [
    { x: 2 * first.x - second.x, y: 2 * first.y - second.y },
    ...clean,
    { x: 2 * last.x - prevLast.x, y: 2 * last.y - prevLast.y },
  ];

  const sampled = [{ x: clean[0].x, y: clean[0].y }];
  for (let i = 0; i < segCount; i++) {
    const p0 = ext[i];
    const p1 = ext[i + 1];
    const p2 = ext[i + 2];
    const p3 = ext[i + 3];

    const d01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const d12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const d23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);

    const t0 = 0;
    const t1 = t0 + Math.max(1e-4, Math.sqrt(d01));
    const t2 = t1 + Math.max(1e-4, Math.sqrt(d12));
    const t3 = t2 + Math.max(1e-4, Math.sqrt(d23));

    const targetSteps = d12 > 1 ? Math.max(2, Math.ceil(d12 / 4)) : 1;
    const steps = Math.max(1, Math.min(maxStepsPerSeg, targetSteps));

    for (let s = 1; s < steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const w01a = (t1 - t) / (t1 - t0);
      const w01b = (t - t0) / (t1 - t0);
      const a1x = w01a * p0.x + w01b * p1.x;
      const a1y = w01a * p0.y + w01b * p1.y;

      const w12a = (t2 - t) / (t2 - t1);
      const w12b = (t - t1) / (t2 - t1);
      const a2x = w12a * p1.x + w12b * p2.x;
      const a2y = w12a * p1.y + w12b * p2.y;

      const w23a = (t3 - t) / (t3 - t2);
      const w23b = (t - t2) / (t3 - t2);
      const a3x = w23a * p2.x + w23b * p3.x;
      const a3y = w23a * p2.y + w23b * p3.y;

      const w02a = (t2 - t) / (t2 - t0);
      const w02b = (t - t0) / (t2 - t0);
      const b1x = w02a * a1x + w02b * a2x;
      const b1y = w02a * a1y + w02b * a2y;

      const w13a = (t3 - t) / (t3 - t1);
      const w13b = (t - t1) / (t3 - t1);
      const b2x = w13a * a2x + w13b * a3x;
      const b2y = w13a * a2y + w13b * a3y;

      const cx = w12a * b1x + w12b * b2x;
      const cy = w12a * b1y + w12b * b2y;
      sampled.push({ x: cx, y: cy });
    }
    sampled.push({ x: p2.x, y: p2.y });
  }

  return sampled;
}

function computePathCumLengths(points) {
  const n = points.length;
  const cum = new Float64Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    cum[i] = total;
  }
  return { cumLengths: cum, totalLength: total };
}

/**
 * 纯函数：按弧长进度 progress (0..1) 截取路径前缀点列（末段精确线性插值），用于动画逐帧生长。
 */
export function slicePathByProgress(points, cumLengths, totalLength, progress) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (progress >= 1 || points.length === 1 || totalLength <= 0) {
    return points;
  }
  if (progress <= 0) {
    return [points[0]];
  }

  const targetLen = totalLength * progress;
  // 二分查找最后一个 cumLengths[lo] <= targetLen 的索引
  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLengths[mid] <= targetLen) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const out = points.slice(0, lo + 1);
  if (lo + 1 < points.length) {
    const segStart = cumLengths[lo];
    const segLen = cumLengths[lo + 1] - segStart;
    if (segLen > 1e-9) {
      const u = Math.max(0, Math.min(1, (targetLen - segStart) / segLen));
      if (u > 1e-6) {
        const a = points[lo];
        const b = points[lo + 1];
        out.push({
          x: a.x + (b.x - a.x) * u,
          y: a.y + (b.y - a.y) * u,
        });
      }
    }
  }
  return out;
}

function parseRectPadding(raw, label = 'padding') {
  if (raw === undefined || raw === null) {
    return {
      top: DEFAULT_RECT_LABEL_PADDING,
      right: DEFAULT_RECT_LABEL_PADDING,
      bottom: DEFAULT_RECT_LABEL_PADDING,
      left: DEFAULT_RECT_LABEL_PADDING,
    };
  }
  if (isFiniteNum(raw)) {
    if (raw < 0) {
      throw new DrawValidationError(`${label} 不得为负数`);
    }
    const p = Math.max(0, Math.min(MAX_RECT_LABEL_PADDING, Math.round(raw)));
    return { top: p, right: p, bottom: p, left: p };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const parseSide = (v, fallback, sideName) => {
      if (v === undefined || v === null) return fallback;
      if (!isFiniteNum(v) || v < 0) {
        throw new DrawValidationError(`${label}.${sideName} 必须为非负数`);
      }
      return Math.max(0, Math.min(MAX_RECT_LABEL_PADDING, Math.round(v)));
    };
    const px = parseSide(raw.x, DEFAULT_RECT_LABEL_PADDING, 'x');
    const py = parseSide(raw.y, DEFAULT_RECT_LABEL_PADDING, 'y');
    return {
      top: parseSide(raw.top, py, 'top'),
      right: parseSide(raw.right, px, 'right'),
      bottom: parseSide(raw.bottom, py, 'bottom'),
      left: parseSide(raw.left, px, 'left'),
    };
  }
  throw new DrawValidationError(`${label} 必须为非负数或边距对象`);
}

function resolveLabelTextColor(shape, { fillColor, strokeColor, primaryColor }) {
  if (shape.textColor !== undefined && shape.textColor !== null && shape.textColor !== '') {
    return parseDrawColor(shape.textColor);
  }
  if (fillColor && fillColor.alpha >= 128) {
    const [r, g, b] = fillColor.colorRgb;
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    return {
      colorRgb: luminance > 160 ? [24, 24, 28] : [255, 255, 255],
      alpha: DEFAULT_DRAW_ALPHA,
    };
  }
  const base = strokeColor ?? primaryColor;
  return {
    colorRgb: [base.colorRgb[0], base.colorRgb[1], base.colorRgb[2]],
    alpha: base.alpha,
  };
}

function parseOptionalDrawColor(raw, { treatNullAsNone = true } = {}) {
  if (raw === undefined) {
    return { state: 'unset' };
  }
  if (raw === false) {
    return { state: 'none' };
  }
  if (raw === null) {
    return { state: treatNullAsNone ? 'none' : 'unset' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) {
      return { state: treatNullAsNone ? 'none' : 'unset' };
    }
    if (trimmed === 'none') {
      return { state: 'none' };
    }
  }
  const parsed = parseDrawColor(raw);
  return { state: 'color', colorRgb: parsed.colorRgb, alpha: parsed.alpha };
}

function resolveShapeFillAndStroke(shape, index, defaults = {}) {
  const shapeFill = parseOptionalDrawColor(shape.fill, { treatNullAsNone: true });
  let fillColor = null;
  if (shapeFill.state === 'color') {
    fillColor = { colorRgb: shapeFill.colorRgb, alpha: shapeFill.alpha };
  } else if (shapeFill.state === 'unset' && defaults.fillColor) {
    fillColor = defaults.fillColor;
  }

  const hasShapeStroke = shape.stroke !== undefined;
  const shapeStroke = parseOptionalDrawColor(hasShapeStroke ? shape.stroke : shape.color, {
    treatNullAsNone: hasShapeStroke,
  });

  let strokeColor = null;
  if (shapeStroke.state === 'color') {
    strokeColor = { colorRgb: shapeStroke.colorRgb, alpha: shapeStroke.alpha };
  } else if (shapeStroke.state === 'unset') {
    if (defaults.strokeExplicit) {
      strokeColor = defaults.strokeColor ?? null;
    } else if (!fillColor) {
      strokeColor = {
        colorRgb: defaults.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
        alpha: defaults.alpha ?? DEFAULT_DRAW_ALPHA,
      };
    }
  }

  if (!fillColor && !strokeColor) {
    throw new DrawValidationError(
      `第 ${index} 个 ${shape.type} 图形至少需要 fill 或 stroke 颜色`,
      { index }
    );
  }

  return { fillColor, strokeColor };
}

/**
 * 校验并规范化单个标注图形。
 */
export function normalizeDrawShape(shape, index, defaults = {}) {
  if (!shape || typeof shape !== 'object' || Array.isArray(shape)) {
    throw new DrawValidationError(`第 ${index} 个图形必须为对象`, { index });
  }
  const type = shape.type;
  if (typeof type !== 'string' || !DRAW_SHAPE_TYPE_SET.has(type)) {
    throw new DrawValidationError(`第 ${index} 个图形 type 非法: "${String(type)}"`, {
      index,
      type,
    });
  }

  const strokeWidth = parseStrokeWidth(
    shape.strokeWidth ?? shape.thickness,
    defaults.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH,
    `第 ${index} 个图形 strokeWidth`
  );

  const hasCustomMeasure = typeof defaults.measureText === 'function';
  const measureTextFn = hasCustomMeasure ? defaults.measureText : measureFallbackDrawText;

  if (type === 'text') {
    const parsedColor = parseDrawColor(shape.color, {
      fallbackRgb: defaults.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
      fallbackAlpha: defaults.alpha ?? DEFAULT_DRAW_ALPHA,
    });
    if (!isFiniteNum(shape.x) || !isFiniteNum(shape.y)) {
      throw new DrawValidationError(`第 ${index} 个 text 图形缺少有效 x/y 坐标`, { index });
    }
    if (typeof shape.text !== 'string' || shape.text.length === 0) {
      throw new DrawValidationError(`第 ${index} 个 text 图形缺少非空 text`, { index });
    }
    const fontSize = parseFontSize(shape.fontSize, DEFAULT_DRAW_FONT_SIZE);
    let measured = null;
    try {
      measured = measureTextFn(shape.text, fontSize);
    } catch {
      measured = null;
    }
    const hasValidMeasuredWidth = Boolean(measured && isFiniteNum(measured.width) && measured.width > 0);
    const rawMeasuredWidth = hasValidMeasuredWidth
      ? Math.ceil(measured.width)
      : measureFallbackDrawText(shape.text, fontSize).width;
    const measuredWidth =
      hasCustomMeasure && hasValidMeasuredWidth
        ? applyDrawTextEstimateWidthFloor(rawMeasuredWidth, shape.text, fontSize)
        : rawMeasuredWidth;
    const measuredHeight =
      measured && isFiniteNum(measured.height) && measured.height > 0
        ? Math.ceil(measured.height)
        : measureFallbackDrawText(shape.text, fontSize).height;
    return {
      type: 'text',
      x: Math.round(shape.x),
      y: Math.round(shape.y),
      text: shape.text,
      fontSize,
      measuredWidth,
      measuredHeight,
      colorRgb: parsedColor.colorRgb,
      alpha: parsedColor.alpha,
    };
  }

  if (type === 'rect') {
    if (!isFiniteNum(shape.x) || !isFiniteNum(shape.y)) {
      throw new DrawValidationError(`第 ${index} 个 rect 图形缺少有效 x/y 坐标`, { index });
    }
    const isLabelMode = shape.text !== undefined && shape.text !== null;
    if (isLabelMode) {
      if (typeof shape.text !== 'string' || shape.text.length === 0) {
        throw new DrawValidationError(`第 ${index} 个 rect 图形 label 模式需要非空 text`, {
          index,
        });
      }
      const fontSize = parseFontSize(shape.fontSize, DEFAULT_DRAW_FONT_SIZE);
      const padding = parseRectPadding(shape.padding, `第 ${index} 个 rect 图形 padding`);
      let measured = null;
      try {
        measured = measureTextFn(shape.text, fontSize);
      } catch {
        measured = null;
      }
      const hasValidTextWidth = Boolean(measured && isFiniteNum(measured.width) && measured.width > 0);
      const rawTextWidth = hasValidTextWidth
        ? Math.ceil(measured.width)
        : measureFallbackDrawText(shape.text, fontSize).width;
      const textWidth =
        hasCustomMeasure && hasValidTextWidth
          ? applyDrawTextEstimateWidthFloor(rawTextWidth, shape.text, fontSize)
          : rawTextWidth;
      const textHeight =
        measured && isFiniteNum(measured.height) && measured.height > 0
          ? Math.ceil(measured.height)
          : measureFallbackDrawText(shape.text, fontSize).height;

      const autoWidth = Math.max(1, textWidth + padding.left + padding.right);
      const autoHeight = Math.max(1, textHeight + padding.top + padding.bottom);

      let width = autoWidth;
      if (shape.width !== undefined && shape.width !== null) {
        if (!isFiniteNum(shape.width) || shape.width <= 0) {
          throw new DrawValidationError(`第 ${index} 个 rect 图形 width 必须为正数`, { index });
        }
        width = Math.max(Math.round(shape.width), autoWidth);
      }

      let height = autoHeight;
      if (shape.height !== undefined && shape.height !== null) {
        if (!isFiniteNum(shape.height) || shape.height <= 0) {
          throw new DrawValidationError(`第 ${index} 个 rect 图形 height 必须为正数`, { index });
        }
        height = Math.max(Math.round(shape.height), autoHeight);
      }

      const { fillColor, strokeColor } = resolveShapeFillAndStroke(shape, index, defaults);
      const primaryColor = strokeColor ?? fillColor;
      const textColor = resolveLabelTextColor(shape, { fillColor, strokeColor, primaryColor });
      const rx = Math.round(shape.x);
      const ry = Math.round(shape.y);
      const innerW = Math.max(0, width - padding.left - padding.right);
      const innerH = Math.max(0, height - padding.top - padding.bottom);
      const textX = Math.round(rx + padding.left + Math.max(0, innerW - textWidth) / 2);
      const textY = Math.round(ry + padding.top + Math.max(0, innerH - textHeight) / 2);

      return {
        type: 'rect',
        labelMode: true,
        x: rx,
        y: ry,
        width,
        height,
        text: shape.text,
        fontSize,
        padding,
        textX,
        textY,
        measuredWidth: textWidth,
        measuredHeight: textHeight,
        textColorRgb: textColor.colorRgb,
        textAlpha: textColor.alpha,
        strokeWidth,
        strokeRgb: strokeColor ? strokeColor.colorRgb : null,
        strokeAlpha: strokeColor ? strokeColor.alpha : 0,
        fillRgb: fillColor ? fillColor.colorRgb : null,
        fillAlpha: fillColor ? fillColor.alpha : 0,
        colorRgb: primaryColor.colorRgb,
        alpha: primaryColor.alpha,
      };
    }

    if (
      !isFiniteNum(shape.width) ||
      !isFiniteNum(shape.height) ||
      shape.width <= 0 ||
      shape.height <= 0
    ) {
      throw new DrawValidationError(
        `第 ${index} 个 rect 图形需要有效的 x/y 以及正数 width/height`,
        { index }
      );
    }
    const { fillColor, strokeColor } = resolveShapeFillAndStroke(shape, index, defaults);
    const primaryColor = strokeColor ?? fillColor;
    return {
      type: 'rect',
      x: Math.round(shape.x),
      y: Math.round(shape.y),
      width: Math.round(shape.width),
      height: Math.round(shape.height),
      strokeWidth,
      strokeRgb: strokeColor ? strokeColor.colorRgb : null,
      strokeAlpha: strokeColor ? strokeColor.alpha : 0,
      fillRgb: fillColor ? fillColor.colorRgb : null,
      fillAlpha: fillColor ? fillColor.alpha : 0,
      colorRgb: primaryColor.colorRgb,
      alpha: primaryColor.alpha,
    };
  }

  if (type === 'circle' || type === 'ellipse') {
    if (!isFiniteNum(shape.cx) || !isFiniteNum(shape.cy)) {
      throw new DrawValidationError(`第 ${index} 个 ${type} 图形缺少有效 cx/cy 坐标`, { index });
    }
    const rawRx = shape.rx ?? shape.r;
    const rawRy = shape.ry ?? (type === 'circle' ? rawRx : shape.r);
    if (!isFiniteNum(rawRx) || rawRx <= 0 || !isFiniteNum(rawRy) || rawRy <= 0) {
      throw new DrawValidationError(
        `第 ${index} 个 ${type} 图形需要正数半径（rx/ry${type === 'circle' ? ' 或 r' : ''}）`,
        { index }
      );
    }
    const { fillColor, strokeColor } = resolveShapeFillAndStroke(shape, index, defaults);
    const primaryColor = strokeColor ?? fillColor;
    return {
      type,
      cx: Math.round(shape.cx),
      cy: Math.round(shape.cy),
      rx: rawRx,
      ry: rawRy,
      strokeWidth,
      strokeRgb: strokeColor ? strokeColor.colorRgb : null,
      strokeAlpha: strokeColor ? strokeColor.alpha : 0,
      fillRgb: fillColor ? fillColor.colorRgb : null,
      fillAlpha: fillColor ? fillColor.alpha : 0,
      colorRgb: primaryColor.colorRgb,
      alpha: primaryColor.alpha,
    };
  }

  if (type === 'path') {
    if (!Array.isArray(shape.points) || shape.points.length === 0) {
      throw new DrawValidationError(`第 ${index} 个 path 图形需要非空 points 点列`, { index });
    }
    if (shape.points.length > MAX_PATH_POINTS) {
      throw new DrawValidationError(
        `第 ${index} 个 path 图形点数超出上限（最多 ${MAX_PATH_POINTS} 点，当前 ${shape.points.length} 点）`,
        { index, pointCount: shape.points.length, maxPoints: MAX_PATH_POINTS }
      );
    }
    const points = new Array(shape.points.length);
    for (let i = 0; i < shape.points.length; i++) {
      const pt = shape.points[i];
      if (!pt || typeof pt !== 'object' || Array.isArray(pt) || !isFiniteNum(pt.x) || !isFiniteNum(pt.y)) {
        throw new DrawValidationError(
          `第 ${index} 个 path 图形第 ${i} 个点缺少有效 x/y 坐标`,
          { index, pointIndex: i }
        );
      }
      points[i] = { x: pt.x, y: pt.y };
    }

    if (shape.smooth !== undefined && typeof shape.smooth !== 'boolean') {
      throw new DrawValidationError(`第 ${index} 个 path 图形 smooth 必须为布尔值`, { index });
    }
    const smooth = shape.smooth !== false;
    const animateMs = parseAnimateMs(
      shape.animateMs,
      defaults.animateMs ?? 0,
      `第 ${index} 个 path 图形 animateMs`
    );

    const parsedPathColor = parseDrawColor(
      shape.stroke !== undefined ? shape.stroke : shape.color,
      {
        fallbackRgb: defaults.strokeColor?.colorRgb ?? defaults.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
        fallbackAlpha: defaults.strokeColor?.alpha ?? defaults.alpha ?? DEFAULT_DRAW_ALPHA,
      }
    );

    const sampledPoints = smooth ? fitCatmullRomPath(points) : deduplicatePathPoints(points);
    const { cumLengths, totalLength } = computePathCumLengths(sampledPoints);

    return {
      type: 'path',
      points,
      sampledPoints,
      cumLengths,
      totalLength,
      smooth,
      animateMs,
      strokeWidth,
      colorRgb: parsedPathColor.colorRgb,
      alpha: parsedPathColor.alpha,
    };
  }

  // arrow / line
  const parsedLineColor = parseDrawColor(
    shape.stroke !== undefined ? shape.stroke : shape.color,
    {
      fallbackRgb: defaults.strokeColor?.colorRgb ?? defaults.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
      fallbackAlpha: defaults.strokeColor?.alpha ?? defaults.alpha ?? DEFAULT_DRAW_ALPHA,
    }
  );
  if (
    !isFiniteNum(shape.x1) ||
    !isFiniteNum(shape.y1) ||
    !isFiniteNum(shape.x2) ||
    !isFiniteNum(shape.y2)
  ) {
    throw new DrawValidationError(`第 ${index} 个 ${type} 图形缺少有效 x1/y1/x2/y2 坐标`, {
      index,
    });
  }
  return {
    type,
    x1: Math.round(shape.x1),
    y1: Math.round(shape.y1),
    x2: Math.round(shape.x2),
    y2: Math.round(shape.y2),
    strokeWidth,
    colorRgb: parsedLineColor.colorRgb,
    alpha: parsedLineColor.alpha,
  };
}

/**
 * 生成可回放的原始图形数组（深拷贝并补齐组级默认样式，可直接回传 POST /v1/draw 回放）。
 */
function buildReplayableShapes(rawShapes, groupRaw = {}) {
  const hasGroupColor = groupRaw.color !== undefined && groupRaw.color !== null && groupRaw.color !== '';
  const hasGroupStroke = groupRaw.stroke !== undefined;
  const hasGroupFill = groupRaw.fill !== undefined;
  const groupStrokeWidth = groupRaw.strokeWidth ?? groupRaw.thickness;
  const hasGroupStrokeWidth = groupStrokeWidth !== undefined && groupStrokeWidth !== null;
  const hasGroupAnimateMs = groupRaw.animateMs !== undefined && groupRaw.animateMs !== null;

  return rawShapes.map((shape) => {
    const cloned = JSON.parse(JSON.stringify(shape));
    const type = cloned.type;
    if (type === 'rect' || type === 'circle' || type === 'ellipse') {
      if (cloned.fill === undefined && hasGroupFill) {
        cloned.fill = groupRaw.fill;
      }
      if (cloned.stroke === undefined && cloned.color === undefined) {
        if (hasGroupStroke) {
          cloned.stroke = groupRaw.stroke;
        } else if (hasGroupColor) {
          cloned.color = groupRaw.color;
        }
      }
      if (cloned.strokeWidth === undefined && cloned.thickness === undefined && hasGroupStrokeWidth) {
        cloned.strokeWidth = groupStrokeWidth;
      }
    } else if (type === 'text') {
      if (cloned.color === undefined && hasGroupColor) {
        cloned.color = groupRaw.color;
      }
    } else if (type === 'path') {
      if (cloned.stroke === undefined && cloned.color === undefined) {
        if (hasGroupStroke && groupRaw.stroke !== null && groupRaw.stroke !== false && groupRaw.stroke !== 'none') {
          cloned.stroke = groupRaw.stroke;
        } else if (hasGroupColor) {
          cloned.color = groupRaw.color;
        }
      }
      if (cloned.strokeWidth === undefined && cloned.thickness === undefined && hasGroupStrokeWidth) {
        cloned.strokeWidth = groupStrokeWidth;
      }
      if (cloned.animateMs === undefined && hasGroupAnimateMs) {
        cloned.animateMs = groupRaw.animateMs;
      }
    } else if (type === 'arrow' || type === 'line') {
      if (cloned.stroke === undefined && cloned.color === undefined) {
        if (hasGroupStroke && groupRaw.stroke !== null && groupRaw.stroke !== false && groupRaw.stroke !== 'none') {
          cloned.stroke = groupRaw.stroke;
        } else if (hasGroupColor) {
          cloned.color = groupRaw.color;
        }
      }
      if (cloned.strokeWidth === undefined && cloned.thickness === undefined && hasGroupStrokeWidth) {
        cloned.strokeWidth = groupStrokeWidth;
      }
    }
    return cloned;
  });
}

/**
 * 校验并规范化 POST /v1/draw 请求体。
 */
export function validateDrawRequest(body, { measureText = null } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DrawValidationError('请求体必须为 JSON 对象');
  }

  let id = null;
  if (body.id !== undefined && body.id !== null) {
    if (typeof body.id !== 'string' || !body.id.trim()) {
      throw new DrawValidationError('id 必须为非空字符串');
    }
    const trimmed = body.id.trim();
    if (trimmed.length > MAX_DRAW_ID_LENGTH) {
      throw new DrawValidationError(`id 长度不得超过 ${MAX_DRAW_ID_LENGTH} 个字符`);
    }
    id = trimmed;
  }

  if (body.persist !== undefined && typeof body.persist !== 'boolean') {
    throw new DrawValidationError('persist 必须为布尔值');
  }
  const persist = body.persist === true;

  let ttlMs = DEFAULT_DRAW_TTL_MS;
  if (body.ttlMs !== undefined && body.ttlMs !== null) {
    if (!isFiniteNum(body.ttlMs) || body.ttlMs <= 0) {
      throw new DrawValidationError('ttlMs 必须为正数（毫秒）');
    }
    ttlMs = Math.max(1, Math.min(MAX_DRAW_TTL_MS, Math.floor(body.ttlMs)));
  }

  const parsedGroupFill = parseOptionalDrawColor(body.fill, { treatNullAsNone: true });
  const groupFillColor =
    parsedGroupFill.state === 'color'
      ? { colorRgb: parsedGroupFill.colorRgb, alpha: parsedGroupFill.alpha }
      : null;

  const hasBodyStroke = body.stroke !== undefined;
  const parsedGroupStroke = parseOptionalDrawColor(hasBodyStroke ? body.stroke : body.color, {
    treatNullAsNone: hasBodyStroke,
  });
  const groupStrokeExplicit = parsedGroupStroke.state !== 'unset';
  const groupStrokeColor =
    parsedGroupStroke.state === 'color'
      ? { colorRgb: parsedGroupStroke.colorRgb, alpha: parsedGroupStroke.alpha }
      : null;

  const parsedGroupColor = parseDrawColor(body.color, {
    fallbackRgb: groupStrokeColor?.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
    fallbackAlpha: groupStrokeColor?.alpha ?? DEFAULT_DRAW_ALPHA,
  });
  const groupStrokeWidth = parseStrokeWidth(
    body.strokeWidth ?? body.thickness,
    DEFAULT_DRAW_STROKE_WIDTH,
    'strokeWidth'
  );
  const groupAnimateMs = parseAnimateMs(body.animateMs, 0, 'animateMs');

  if (!Array.isArray(body.shapes) || body.shapes.length === 0) {
    throw new DrawValidationError('shapes 必须为非空数组');
  }
  if (body.shapes.length > MAX_SHAPES_PER_GROUP) {
    throw new DrawValidationError(
      `单组标注图形数超出上限（最多 ${MAX_SHAPES_PER_GROUP} 个，当前 ${body.shapes.length} 个）`
    );
  }

  const shapes = body.shapes.map((s, idx) =>
    normalizeDrawShape(s, idx, {
      colorRgb: parsedGroupColor.colorRgb,
      alpha: parsedGroupColor.alpha,
      strokeColor: groupStrokeColor,
      strokeExplicit: groupStrokeExplicit,
      fillColor: groupFillColor,
      strokeWidth: groupStrokeWidth,
      animateMs: groupAnimateMs,
      measureText,
    })
  );

  let effectiveAnimateMs = 0;
  for (const s of shapes) {
    if (s.type === 'path' && s.animateMs > effectiveAnimateMs) {
      effectiveAnimateMs = s.animateMs;
    }
  }

  const replayShapes = buildReplayableShapes(body.shapes, body);

  return {
    id,
    persist,
    ttlMs,
    animateMs: effectiveAnimateMs,
    shapes,
    replayShapes,
  };
}

/**
 * 计算单个规范化图形的视觉内容指纹（忽略 animateMs 等动画时序参数），
 * 用于同 id 增量更新时判定图形内容是否变化。
 */
export function computeDrawShapeContentKey(shape) {
  if (!shape || typeof shape !== 'object') return '';
  if (shape.type === 'path') {
    const pts = Array.isArray(shape.points) ? shape.points : [];
    return JSON.stringify([
      'path',
      pts.map((p) => [p.x, p.y]),
      shape.smooth !== false,
      shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH,
      shape.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
      shape.alpha ?? DEFAULT_DRAW_ALPHA,
    ]);
  }
  if (shape.type === 'text') {
    return JSON.stringify([
      'text',
      shape.x,
      shape.y,
      shape.text,
      shape.fontSize,
      shape.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
      shape.alpha ?? DEFAULT_DRAW_ALPHA,
    ]);
  }
  if (shape.type === 'rect') {
    return JSON.stringify([
      'rect',
      shape.x,
      shape.y,
      shape.width,
      shape.height,
      Boolean(shape.labelMode),
      shape.labelMode ? shape.text : null,
      shape.labelMode ? shape.fontSize : null,
      shape.labelMode ? shape.padding : null,
      shape.labelMode ? (shape.textColorRgb ?? null) : null,
      shape.labelMode ? (shape.textAlpha ?? 0) : 0,
      shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH,
      shape.strokeRgb ?? null,
      shape.strokeAlpha ?? 0,
      shape.fillRgb ?? null,
      shape.fillAlpha ?? 0,
    ]);
  }
  if (shape.type === 'circle' || shape.type === 'ellipse') {
    return JSON.stringify([
      shape.type,
      shape.cx,
      shape.cy,
      shape.rx,
      shape.ry,
      shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH,
      shape.strokeRgb ?? null,
      shape.strokeAlpha ?? 0,
      shape.fillRgb ?? null,
      shape.fillAlpha ?? 0,
    ]);
  }
  if (shape.type === 'arrow' || shape.type === 'line') {
    return JSON.stringify([
      shape.type,
      shape.x1,
      shape.y1,
      shape.x2,
      shape.y2,
      shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH,
      shape.colorRgb ?? DEFAULT_DRAW_COLOR_RGB,
      shape.alpha ?? DEFAULT_DRAW_ALPHA,
    ]);
  }
  return JSON.stringify(shape);
}

/**
 * 生成安全的标注日志摘要：只记类型、坐标与文字长度，绝不记录文字原文。
 */
export function summarizeDrawShape(shape) {
  if (!shape || typeof shape !== 'object') return { type: 'unknown' };
  if (shape.type === 'text') {
    return {
      type: 'text',
      x: shape.x,
      y: shape.y,
      textLength: typeof shape.text === 'string' ? shape.text.length : 0,
    };
  }
  if (shape.type === 'rect') {
    return {
      type: 'rect',
      x: shape.x,
      y: shape.y,
      width: shape.width,
      height: shape.height,
      ...(typeof shape.text === 'string' && shape.text.length > 0
        ? { textLength: shape.text.length }
        : {}),
    };
  }
  if (shape.type === 'circle' || shape.type === 'ellipse') {
    return {
      type: shape.type,
      cx: shape.cx,
      cy: shape.cy,
      rx: shape.rx,
      ry: shape.ry,
    };
  }
  if (shape.type === 'arrow' || shape.type === 'line') {
    return {
      type: shape.type,
      x1: shape.x1,
      y1: shape.y1,
      x2: shape.x2,
      y2: shape.y2,
    };
  }
  if (shape.type === 'path') {
    const pts = Array.isArray(shape.points) ? shape.points : [];
    const first = pts[0];
    const last = pts[pts.length - 1];
    return {
      type: 'path',
      pointCount: pts.length,
      smooth: shape.smooth !== false,
      ...(first ? { startX: first.x, startY: first.y } : {}),
      ...(last ? { endX: last.x, endY: last.y } : {}),
      ...(shape.animateMs > 0 ? { animateMs: shape.animateMs } : {}),
    };
  }
  return { type: String(shape.type ?? 'unknown') };
}

/**
 * 估算文本像素包围盒（支持多行与宽字符），供包围盒计算与 GDI 栅格化使用。
 */
export function estimateTextBox(text, fontSize = DEFAULT_DRAW_FONT_SIZE) {
  const fs = parseFontSize(fontSize);
  const lines = String(text ?? '').split(/\r?\n/);
  let maxLineW = 0;
  for (const line of lines) {
    let lineW = 0;
    for (const ch of Array.from(line)) {
      const code = ch.codePointAt(0) ?? 0;
      lineW += code > 0x7f ? fs * 1.1 : fs * 0.72;
    }
    if (lineW > maxLineW) maxLineW = lineW;
  }
  const width = Math.max(Math.ceil(fs), Math.ceil(maxLineW) + Math.ceil(fs * 0.6) + 8);
  const lineH = Math.ceil(fs * 1.35);
  const height = Math.max(lineH + 4, lines.length * lineH + 6);
  return { width, height };
}

const NATIVE_DRAW_TEXT_MIN_ESTIMATE_WIDTH_RATIO = 0.7;

/**
 * 对 native 测宽施加 estimate 宽度下限保护：
 * 若实测宽度小于 estimateTextBox(text, fontSize).width 的 70%，取 estimate 宽度，
 * 避免异常窄测宽导致 bounds 过小并裁切文字掩码。
 */
function applyDrawTextEstimateWidthFloor(
  width,
  text,
  fontSize = DEFAULT_DRAW_FONT_SIZE,
  maxWidth = MAX_DRAW_CANVAS_DIM
) {
  const rawW = Math.max(1, Math.ceil(width));
  const capW = Math.max(1, Math.min(MAX_DRAW_CANVAS_DIM, Math.floor(maxWidth)));
  if (typeof text !== 'string' || text.length === 0) {
    return Math.min(capW, rawW);
  }
  const estWidth = estimateTextBox(text, fontSize).width;
  const flooredEstWidth = Math.min(capW, estWidth);
  if (rawW < estWidth * NATIVE_DRAW_TEXT_MIN_ESTIMATE_WIDTH_RATIO) {
    return flooredEstWidth;
  }
  return Math.min(capW, rawW);
}

/**
 * 计算单个图形在屏幕绝对坐标系下的紧致包围盒。
 */
export function computeShapeBounds(shape) {
  if (!shape || typeof shape !== 'object') return null;
  const hasStroke =
    shape.strokeRgb !== undefined
      ? Array.isArray(shape.strokeRgb) && (shape.strokeAlpha ?? DEFAULT_DRAW_ALPHA) > 0
      : true;
  const stroke = hasStroke ? Number(shape.strokeWidth) || DEFAULT_DRAW_STROKE_WIDTH : 0;
  const pad = hasStroke ? Math.ceil(stroke / 2) + 2 : 2;

  if (shape.type === 'rect') {
    return {
      left: Math.floor(shape.x - pad),
      top: Math.floor(shape.y - pad),
      right: Math.ceil(shape.x + shape.width + pad),
      bottom: Math.ceil(shape.y + shape.height + pad),
    };
  }
  if (shape.type === 'circle' || shape.type === 'ellipse') {
    return {
      left: Math.floor(shape.cx - shape.rx - pad),
      top: Math.floor(shape.cy - shape.ry - pad),
      right: Math.ceil(shape.cx + shape.rx + pad),
      bottom: Math.ceil(shape.cy + shape.ry + pad),
    };
  }
  if (shape.type === 'line') {
    return {
      left: Math.floor(Math.min(shape.x1, shape.x2) - pad),
      top: Math.floor(Math.min(shape.y1, shape.y2) - pad),
      right: Math.ceil(Math.max(shape.x1, shape.x2) + pad),
      bottom: Math.ceil(Math.max(shape.y1, shape.y2) + pad),
    };
  }
  if (shape.type === 'path') {
    const pts =
      Array.isArray(shape.sampledPoints) && shape.sampledPoints.length > 0
        ? shape.sampledPoints
        : shape.points;
    if (!Array.isArray(pts) || pts.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
    return {
      left: Math.floor(minX - pad),
      top: Math.floor(minY - pad),
      right: Math.ceil(maxX + pad),
      bottom: Math.ceil(maxY + pad),
    };
  }
  if (shape.type === 'arrow') {
    const headPad = Math.ceil(Math.max(12, stroke * 4.2)) + pad;
    return {
      left: Math.floor(Math.min(shape.x1 - pad, shape.x2 - headPad)),
      top: Math.floor(Math.min(shape.y1 - pad, shape.y2 - headPad)),
      right: Math.ceil(Math.max(shape.x1 + pad, shape.x2 + headPad)),
      bottom: Math.ceil(Math.max(shape.y1 + pad, shape.y2 + headPad)),
    };
  }
  if (shape.type === 'text') {
    const hasMeasured =
      isFiniteNum(shape.measuredWidth) &&
      shape.measuredWidth > 0 &&
      isFiniteNum(shape.measuredHeight) &&
      shape.measuredHeight > 0;
    const box = hasMeasured
      ? {
          width: applyDrawTextEstimateWidthFloor(shape.measuredWidth, shape.text, shape.fontSize),
          height: shape.measuredHeight,
        }
      : measureFallbackDrawText(shape.text, shape.fontSize);
    return {
      left: Math.floor(shape.x - 2),
      top: Math.floor(shape.y - 2),
      right: Math.ceil(shape.x + box.width + 4),
      bottom: Math.ceil(shape.y + box.height + 4),
    };
  }
  return null;
}

/**
 * 计算所有活动图形的合并屏幕绝对坐标包围盒（可选按屏幕范围裁剪）。
 */
export function computeDrawBounds(shapes, { clipRect = null } = {}) {
  if (!Array.isArray(shapes) || shapes.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (const shape of shapes) {
    const b = computeShapeBounds(shape);
    if (!b) continue;
    if (b.left < left) left = b.left;
    if (b.top < top) top = b.top;
    if (b.right > right) right = b.right;
    if (b.bottom > bottom) bottom = b.bottom;
  }

  if (!Number.isFinite(left) || !Number.isFinite(top) || right <= left || bottom <= top) {
    return null;
  }

  if (
    clipRect &&
    Number.isFinite(clipRect.width) &&
    clipRect.width > 0 &&
    Number.isFinite(clipRect.height) &&
    clipRect.height > 0
  ) {
    const cx = Math.floor(Number.isFinite(clipRect.x) ? clipRect.x : 0);
    const cy = Math.floor(Number.isFinite(clipRect.y) ? clipRect.y : 0);
    const cr = cx + Math.floor(clipRect.width);
    const cb = cy + Math.floor(clipRect.height);
    left = Math.max(cx, left);
    top = Math.max(cy, top);
    right = Math.min(cr, right);
    bottom = Math.min(cb, bottom);
    if (right <= left || bottom <= top) return null;
  }

  const width = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(1, right - left));
  const height = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(1, bottom - top));
  return { x: left, y: top, width, height };
}

/**
 * 校验 native measure 返回尺寸是否合理：
 * 仅校验 width/height 为正有限数且 height 与纯公式行高一致；
 * width 不再作为丢弃条件，避免比例字体窄字符或中英混排被误杀回退到 5x7 估宽。
 */
function isNativeDrawTextMeasureHeightValid(
  dims,
  fallback,
  { maxHeight = MAX_DRAW_CANVAS_DIM } = {}
) {
  if (
    !dims ||
    !fallback ||
    !isFiniteNum(dims.width) ||
    !isFiniteNum(dims.height) ||
    dims.width <= 0 ||
    dims.height <= 0 ||
    fallback.width <= 0 ||
    fallback.height <= 0
  ) {
    return false;
  }
  const maxH = Math.max(1, Math.floor(maxHeight));
  const expectedHeight = Math.min(maxH, fallback.height);
  const h = Math.ceil(dims.height);
  return h === expectedHeight;
}

/**
 * 纯函数：将 native 栅格化文字掩码的高度垂直居中 pad 或 crop 到目标公式高度，
 * width 严格保留 native 原宽度，永不丢弃 native 字形像素。
 */
export function normalizeDrawTextMaskHeight(raster, targetHeight) {
  if (
    !raster ||
    !raster.mask ||
    !Number.isInteger(raster.width) ||
    !Number.isInteger(raster.height) ||
    raster.width <= 0 ||
    raster.height <= 0 ||
    raster.mask.length < raster.width * raster.height
  ) {
    return null;
  }
  const srcW = raster.width;
  const srcH = raster.height;
  const dstH = Math.max(1, Math.min(MAX_DRAW_CANVAS_DIM, Math.floor(targetHeight)));
  if (srcH === dstH) {
    return raster;
  }

  const srcMask = raster.mask;
  const dstMask = new Uint8Array(srcW * dstH);
  if (srcH < dstH) {
    const padTop = Math.floor((dstH - srcH) / 2);
    if (typeof srcMask.subarray === 'function') {
      dstMask.set(srcMask.subarray(0, srcW * srcH), padTop * srcW);
    } else {
      for (let sy = 0; sy < srcH; sy++) {
        const srcOff = sy * srcW;
        const dstOff = (padTop + sy) * srcW;
        for (let x = 0; x < srcW; x++) {
          dstMask[dstOff + x] = srcMask[srcOff + x];
        }
      }
    }
  } else {
    const cropTop = Math.floor((srcH - dstH) / 2);
    if (typeof srcMask.subarray === 'function') {
      dstMask.set(srcMask.subarray(cropTop * srcW, (cropTop + dstH) * srcW), 0);
    } else {
      for (let dy = 0; dy < dstH; dy++) {
        const srcOff = (cropTop + dy) * srcW;
        const dstOff = dy * srcW;
        for (let x = 0; x < srcW; x++) {
          dstMask[dstOff + x] = srcMask[srcOff + x];
        }
      }
    }
  }

  return {
    width: srcW,
    height: dstH,
    mask: dstMask,
  };
}

/**
 * 纯函数：使用内置 5x7 字形表计算回退栅格化文字的像素宽高
 * （高度统一采用纯公式 lineHeight = ceil(fontPx * 1.4) + 4，与 rasterizeFallbackDrawTextMask 及 GDI 路径完全一致）。
 */
export function measureFallbackDrawText(text, fontSize = DEFAULT_DRAW_FONT_SIZE) {
  const fs = parseFontSize(fontSize);
  const lines = String(text ?? '').split(/\r?\n/);
  const glyphW = 5;
  const glyphH = 7;
  const gapCols = 1;
  const scale = Math.max(1, fs / glyphH);
  const lineHeight = computeDrawTextLineHeight(fs);

  let maxCols = 0;
  for (const line of lines) {
    const count = Array.from(line).length;
    const cols = count > 0 ? count * glyphW + (count - 1) * gapCols : 0;
    if (cols > maxCols) maxCols = cols;
  }
  if (maxCols === 0) return { width: 0, height: 0 };

  const width = Math.max(1, Math.ceil(maxCols * scale) + 2);
  const height = Math.max(1, lines.length * lineHeight);
  return { width, height };
}

/**
 * 测量标注文字实际像素宽高：优先走与渲染相同的 native GDI 测宽路径，
 * 校验 height 与纯公式行高一致性；当 native 测宽小于 estimateTextBox 宽度的 70% 时取 estimate 宽度，
 * 仅当无 GDI、native 抛错/返回空或 height 与公式不一致时走按请求 fontSize 的 fallback。
 */
export function measureDrawText(
  text,
  fontSize = DEFAULT_DRAW_FONT_SIZE,
  { native = null, maxWidth = MAX_DRAW_CANVAS_DIM, maxHeight = MAX_DRAW_CANVAS_DIM } = {}
) {
  if (typeof text !== 'string') {
    throw new DrawValidationError('text 必须为字符串');
  }
  const fs = parseFontSize(fontSize, DEFAULT_DRAW_FONT_SIZE);
  if (text.length === 0) {
    return { width: 0, height: 0, fontSize: fs };
  }
  const fb = measureFallbackDrawText(text, fs);
  if (fb.width <= 0 || fb.height <= 0) {
    return { width: 0, height: 0, fontSize: fs };
  }
  if (native && typeof native.measureDrawText === 'function') {
    try {
      const m = native.measureDrawText({ text, fontSize: fs, maxWidth, maxHeight });
      if (isNativeDrawTextMeasureHeightValid(m, fb, { maxHeight })) {
        return {
          width: applyDrawTextEstimateWidthFloor(m.width, text, fs, maxWidth),
          height: Math.ceil(m.height),
          fontSize: fs,
        };
      }
    } catch {
      // 回退到内置 5x7 测宽
    }
  }
  return { width: fb.width, height: fb.height, fontSize: fs };
}

/**
 * 纯函数：使用内置 5x7 字形表（含超采样抗锯齿）栅格化标注文字为灰度掩码（0..255），
 * 行高统一采用纯公式 lineHeight = ceil(fontPx * 1.4) + 4 并在行内垂直居中。
 */
export function rasterizeFallbackDrawTextMask(text, fontSize = DEFAULT_DRAW_FONT_SIZE) {
  const fs = parseFontSize(fontSize);
  const lines = String(text ?? '').split(/\r?\n/);
  const glyphW = 5;
  const glyphH = 7;
  const gapCols = 1;
  const scale = Math.max(1, fs / glyphH);
  const linePxH = Math.ceil(glyphH * scale);
  const lineHeight = computeDrawTextLineHeight(fs);

  const lineGlyphs = lines.map((line) =>
    Array.from(line).map((ch) => {
      if (Object.prototype.hasOwnProperty.call(FALLBACK_GLYPHS_5X7, ch)) {
        return FALLBACK_GLYPHS_5X7[ch];
      }
      const lower = ch.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(FALLBACK_GLYPHS_5X7, lower)) {
        return FALLBACK_GLYPHS_5X7[lower];
      }
      return FALLBACK_UNKNOWN_GLYPH_5X7;
    })
  );

  let maxCols = 0;
  for (const glyphs of lineGlyphs) {
    const cols = glyphs.length > 0 ? glyphs.length * glyphW + (glyphs.length - 1) * gapCols : 0;
    if (cols > maxCols) maxCols = cols;
  }
  if (maxCols === 0) return { width: 0, height: 0, mask: new Uint8Array(0) };

  const width = Math.max(1, Math.ceil(maxCols * scale) + 2);
  const height = Math.max(1, lines.length * lineHeight);
  const mask = new Uint8Array(width * height);
  const sub = 2;
  const invSub2 = 1 / (sub * sub);
  const stride = glyphW + gapCols;
  const lineOffsetY = Math.max(0, Math.floor((lineHeight - linePxH) / 2));

  for (let lineIdx = 0; lineIdx < lineGlyphs.length; lineIdx++) {
    const glyphs = lineGlyphs[lineIdx];
    if (glyphs.length === 0) continue;
    const totalCols = glyphs.length * glyphW + (glyphs.length - 1) * gapCols;
    const lineTop = lineIdx * lineHeight + lineOffsetY;
    const yStart = Math.max(0, lineTop);
    const yEnd = Math.min(height - 1, lineTop + linePxH);
    const xEnd = Math.min(width - 1, Math.ceil(1 + totalCols * scale));

    for (let y = yStart; y <= yEnd; y++) {
      for (let x = 1; x <= xEnd; x++) {
        let hits = 0;
        for (let sy = 0; sy < sub; sy++) {
          const gy = (y + (sy + 0.5) / sub - lineTop) / scale;
          const row = Math.floor(gy);
          if (row < 0 || row >= glyphH) continue;
          for (let sx = 0; sx < sub; sx++) {
            const gx = (x + (sx + 0.5) / sub - 1) / scale;
            const col = Math.floor(gx);
            if (col < 0 || col >= totalCols) continue;
            const charIdx = Math.floor(col / stride);
            const localCol = col - charIdx * stride;
            if (localCol >= glyphW || charIdx >= glyphs.length) continue;
            if ((glyphs[charIdx][row] & (1 << (glyphW - 1 - localCol))) !== 0) {
              hits++;
            }
          }
        }
        if (hits > 0) {
          const idx = y * width + x;
          const val = Math.round(hits * invSub2 * 255);
          if (val > mask[idx]) mask[idx] = val;
        }
      }
    }
  }

  return { width, height, mask };
}

/**
 * Porter-Duff source-over 预乘 Alpha 混合到 32bpp BGRA 缓冲区。
 */
function blendPixelPremulBGRA(buf, width, height, x, y, cr, cg, cb, srcAlpha) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const sa = srcAlpha <= 0 ? 0 : srcAlpha >= 1 ? 1 : srcAlpha;
  if (sa <= 0) return;

  const off = (y * width + x) * 4;
  const inv = 1 - sa;
  const dstB = buf[off] / 255;
  const dstG = buf[off + 1] / 255;
  const dstR = buf[off + 2] / 255;
  const dstA = buf[off + 3] / 255;

  const outR = cr * sa + dstR * inv;
  const outG = cg * sa + dstG * inv;
  const outB = cb * sa + dstB * inv;
  const outA = sa + dstA * inv;

  const a = Math.max(0, Math.min(255, Math.round(outA * 255)));
  if (a <= 0) return;
  buf[off] = Math.min(a, Math.max(0, Math.round(outB * 255)));
  buf[off + 1] = Math.min(a, Math.max(0, Math.round(outG * 255)));
  buf[off + 2] = Math.min(a, Math.max(0, Math.round(outR * 255)));
  buf[off + 3] = a;
}

function getShapePaintChannels(shape) {
  const fillRgb = Array.isArray(shape.fillRgb) ? shape.fillRgb : null;
  const fillAlpha = fillRgb !== null ? (shape.fillAlpha ?? DEFAULT_DRAW_ALPHA) : 0;
  const hasFill = fillRgb !== null && fillAlpha > 0;

  const strokeRgb =
    shape.strokeRgb !== undefined
      ? Array.isArray(shape.strokeRgb)
        ? shape.strokeRgb
        : null
      : Array.isArray(shape.colorRgb)
        ? shape.colorRgb
        : null;
  const strokeAlpha =
    strokeRgb !== null
      ? shape.strokeRgb !== undefined
        ? (shape.strokeAlpha ?? DEFAULT_DRAW_ALPHA)
        : (shape.alpha ?? DEFAULT_DRAW_ALPHA)
      : 0;
  const hasStroke = strokeRgb !== null && strokeAlpha > 0;

  return { fillRgb, fillAlpha, hasFill, strokeRgb, strokeAlpha, hasStroke };
}

function drawRectOnBuffer(buf, width, height, shape, ox, oy) {
  const lx = shape.x - ox;
  const ly = shape.y - oy;
  const rw = shape.width;
  const rh = shape.height;
  const { fillRgb, fillAlpha, hasFill, strokeRgb, strokeAlpha, hasStroke } =
    getShapePaintChannels(shape);

  // 1. 实心填充（先于描边绘制，确保描边清晰叠在填充之上）
  if (hasFill) {
    const fx0 = Math.max(0, Math.floor(lx));
    const fx1 = Math.min(width - 1, Math.ceil(lx + rw) - 1);
    const fy0 = Math.max(0, Math.floor(ly));
    const fy1 = Math.min(height - 1, Math.ceil(ly + rh) - 1);
    if (fx0 <= fx1 && fy0 <= fy1) {
      const fr = fillRgb[0] / 255;
      const fg = fillRgb[1] / 255;
      const fb = fillRgb[2] / 255;
      const fa = fillAlpha / 255;
      for (let y = fy0; y <= fy1; y++) {
        for (let x = fx0; x <= fx1; x++) {
          blendPixelPremulBGRA(buf, width, height, x, y, fr, fg, fb, fa);
        }
      }
    }
  }

  // 2. 描边
  if (!hasStroke) return;

  const half = (shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH) / 2;
  const pad = Math.ceil(half) + 1;

  const x0 = Math.max(0, Math.floor(lx - pad));
  const x1 = Math.min(width - 1, Math.ceil(lx + rw + pad));
  const y0 = Math.max(0, Math.floor(ly - pad));
  const y1 = Math.min(height - 1, Math.ceil(ly + rh + pad));
  if (x0 > x1 || y0 > y1) return;

  const cx = lx + rw / 2;
  const cy = ly + rh / 2;
  const hw = rw / 2;
  const hh = rh / 2;
  const cr = strokeRgb[0] / 255;
  const cg = strokeRgb[1] / 255;
  const cb = strokeRgb[2] / 255;
  const baseA = strokeAlpha / 255;

  const innerX0 = Math.ceil(lx + pad);
  const innerX1 = Math.floor(lx + rw - pad);
  const innerY0 = Math.ceil(ly + pad);
  const innerY1 = Math.floor(ly + rh - pad);
  const hasHole = innerX0 <= innerX1 && innerY0 <= innerY1;

  const paintRowSpan = (y, sx, ex) => {
    const py = y + 0.5;
    const qy = Math.abs(py - cy) - hh;
    for (let x = sx; x <= ex; x++) {
      const px = x + 0.5;
      const qx = Math.abs(px - cx) - hw;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const inside = Math.min(Math.max(qx, qy), 0);
      const distToEdge = Math.abs(outside + inside);
      const cov = Math.max(0, Math.min(1, half + 0.5 - distToEdge));
      if (cov > 0) {
        blendPixelPremulBGRA(buf, width, height, x, y, cr, cg, cb, cov * baseA);
      }
    }
  };

  for (let y = y0; y <= y1; y++) {
    if (!hasHole || y < innerY0 || y > innerY1) {
      paintRowSpan(y, x0, x1);
    } else {
      paintRowSpan(y, x0, Math.min(x1, innerX0 - 1));
      paintRowSpan(y, Math.max(x0, innerX1 + 1), x1);
    }
  }
}

function drawEllipseOnBuffer(buf, width, height, shape, ox, oy) {
  const cx = shape.cx - ox;
  const cy = shape.cy - oy;
  const rx = shape.rx;
  const ry = shape.ry;
  const isCircle = Math.abs(rx - ry) < 1e-6;
  const { fillRgb, fillAlpha, hasFill, strokeRgb, strokeAlpha, hasStroke } =
    getShapePaintChannels(shape);

  // 1. 实心填充（含边缘 1px 抗锯齿，内部完全实心）
  if (hasFill) {
    const fillPad = 1.5;
    const fy0 = Math.max(0, Math.floor(cy - ry - fillPad));
    const fy1 = Math.min(height - 1, Math.ceil(cy + ry + fillPad));
    if (fy0 <= fy1) {
      const fr = fillRgb[0] / 255;
      const fg = fillRgb[1] / 255;
      const fb = fillRgb[2] / 255;
      const fa = fillAlpha / 255;
      const fillOuterRx = rx + fillPad;
      const fillOuterRy = ry + fillPad;

      for (let y = fy0; y <= fy1; y++) {
        const dy = y + 0.5 - cy;
        const outerRatio = dy / fillOuterRy;
        if (Math.abs(outerRatio) >= 1) continue;
        const outerSpan = fillOuterRx * Math.sqrt(1 - outerRatio * outerRatio);
        const sx = Math.max(0, Math.floor(cx - outerSpan - 1));
        const ex = Math.min(width - 1, Math.ceil(cx + outerSpan + 1));
        if (sx > ex) continue;

        for (let x = sx; x <= ex; x++) {
          const dx = x + 0.5 - cx;
          let sdf;
          if (isCircle) {
            sdf = Math.hypot(dx, dy) - rx;
          } else {
            const nx = dx / rx;
            const ny = dy / ry;
            const f = nx * nx + ny * ny - 1;
            const gLen = Math.hypot((2 * nx) / rx, (2 * ny) / ry);
            sdf = gLen > 1e-6 ? f / gLen : -Math.min(rx, ry);
          }
          const cov = Math.max(0, Math.min(1, 0.5 - sdf));
          if (cov > 0) {
            blendPixelPremulBGRA(buf, width, height, x, y, fr, fg, fb, cov * fa);
          }
        }
      }
    }
  }

  // 2. 描边
  if (!hasStroke) return;

  const half = (shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH) / 2;
  const pad = half + 1.5;

  const y0 = Math.max(0, Math.floor(cy - ry - pad));
  const y1 = Math.min(height - 1, Math.ceil(cy + ry + pad));
  if (y0 > y1) return;

  const cr = strokeRgb[0] / 255;
  const cg = strokeRgb[1] / 255;
  const cb = strokeRgb[2] / 255;
  const baseA = strokeAlpha / 255;
  const outerRx = rx + pad;
  const outerRy = ry + pad;
  const innerRx = rx - pad;
  const innerRy = ry - pad;

  const paintSpan = (y, sx, ex) => {
    const dy = y + 0.5 - cy;
    for (let x = sx; x <= ex; x++) {
      const dx = x + 0.5 - cx;
      let distToEdge;
      if (isCircle) {
        distToEdge = Math.abs(Math.hypot(dx, dy) - rx);
      } else {
        const nx = dx / rx;
        const ny = dy / ry;
        const f = nx * nx + ny * ny - 1;
        const gLen = Math.hypot((2 * nx) / rx, (2 * ny) / ry);
        distToEdge = gLen > 1e-6 ? Math.abs(f) / gLen : Math.min(rx, ry);
      }
      const cov = Math.max(0, Math.min(1, half + 0.5 - distToEdge));
      if (cov > 0) {
        blendPixelPremulBGRA(buf, width, height, x, y, cr, cg, cb, cov * baseA);
      }
    }
  };

  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const outerRatio = dy / outerRy;
    if (Math.abs(outerRatio) >= 1) continue;
    const outerSpan = outerRx * Math.sqrt(1 - outerRatio * outerRatio);
    const sx = Math.max(0, Math.floor(cx - outerSpan - 1));
    const ex = Math.min(width - 1, Math.ceil(cx + outerSpan + 1));
    if (sx > ex) continue;

    if (innerRx > 1 && innerRy > 1 && Math.abs(dy) < innerRy) {
      const innerRatio = dy / innerRy;
      const innerSpan = innerRx * Math.sqrt(Math.max(0, 1 - innerRatio * innerRatio));
      const leftEnd = Math.min(ex, Math.ceil(cx - innerSpan + 1));
      const rightStart = Math.max(sx, Math.floor(cx + innerSpan - 1));
      if (leftEnd >= rightStart) {
        paintSpan(y, sx, ex);
      } else {
        paintSpan(y, sx, leftEnd);
        paintSpan(y, rightStart, ex);
      }
    } else {
      paintSpan(y, sx, ex);
    }
  }
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function drawSegmentCoverageOnBuffer(
  buf,
  width,
  height,
  ax,
  ay,
  bx,
  by,
  strokeWidth,
  cr,
  cg,
  cb,
  baseA,
  skipPredicate = null
) {
  const half = strokeWidth / 2;
  const pad = half + 1.5;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + pad));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + pad));
  if (minX > maxX || minY > maxY) return;

  const vx = bx - ax;
  const vy = by - ay;
  const len = Math.hypot(vx, vy);
  const absVy = Math.abs(vy);

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    let rowMinX = minX;
    let rowMaxX = maxX;
    if (absVy > 1e-4) {
      const xCenter = ax + ((py - ay) * vx) / vy;
      const bandX = (pad * len) / absVy + 1.5;
      rowMinX = Math.max(minX, Math.floor(xCenter - bandX));
      rowMaxX = Math.min(maxX, Math.ceil(xCenter + bandX));
    }
    for (let x = rowMinX; x <= rowMaxX; x++) {
      if (skipPredicate && skipPredicate(x, y)) continue;
      const dist = pointToSegmentDist(x + 0.5, py, ax, ay, bx, by);
      const cov = Math.max(0, Math.min(1, half + 0.5 - dist));
      if (cov > 0) {
        blendPixelPremulBGRA(buf, width, height, x, y, cr, cg, cb, cov * baseA);
      }
    }
  }
}

function drawLineOnBuffer(buf, width, height, shape, ox, oy) {
  const ax = shape.x1 - ox;
  const ay = shape.y1 - oy;
  const bx = shape.x2 - ox;
  const by = shape.y2 - oy;
  const stroke = shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH;
  const cr = shape.colorRgb[0] / 255;
  const cg = shape.colorRgb[1] / 255;
  const cb = shape.colorRgb[2] / 255;
  const baseA = (shape.alpha ?? DEFAULT_DRAW_ALPHA) / 255;

  drawSegmentCoverageOnBuffer(buf, width, height, ax, ay, bx, by, stroke, cr, cg, cb, baseA);
}

/**
 * 栅格化铅笔路径：
 * - 基于分段胶囊最小距离（最大覆盖率掩码）实现精确圆头、圆角连接与 1px 抗锯齿；
 * - 整条路径统一合并到局部覆盖率缓冲后单次预乘混合，避免半透明节点叠加发暗。
 */
function drawPathOnBuffer(buf, width, height, shape, ox, oy) {
  const basePts =
    Array.isArray(shape.sampledPoints) && shape.sampledPoints.length > 0
      ? shape.sampledPoints
      : shape.points;
  if (!Array.isArray(basePts) || basePts.length === 0) return;

  let pts = basePts;
  if (isFiniteNum(shape.progress) && shape.progress < 1) {
    let cumLengths = shape.cumLengths;
    let totalLength = shape.totalLength;
    if (!cumLengths || cumLengths.length !== basePts.length || !isFiniteNum(totalLength)) {
      const computed = computePathCumLengths(basePts);
      cumLengths = computed.cumLengths;
      totalLength = computed.totalLength;
    }
    pts = slicePathByProgress(basePts, cumLengths, totalLength, shape.progress);
  }
  if (pts.length === 0) return;

  const stroke = shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH;
  const half = stroke / 2;
  const outerR = half + 0.5;
  const outerR2 = outerR * outerR;
  const innerR = Math.max(0, half - 0.5);
  const innerR2 = innerR * innerR;
  const pad = outerR + 1;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const lx = pts[i].x - ox;
    const ly = pts[i].y - oy;
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }

  const x0 = Math.max(0, Math.floor(minX - pad));
  const x1 = Math.min(width - 1, Math.ceil(maxX + pad));
  const y0 = Math.max(0, Math.floor(minY - pad));
  const y1 = Math.min(height - 1, Math.ceil(maxY + pad));
  if (x0 > x1 || y0 > y1) return;

  const covW = x1 - x0 + 1;
  const covH = y1 - y0 + 1;
  const covMask = new Uint8Array(covW * covH);

  const stampSegment = (ax, ay, bx, by) => {
    const sMinX = Math.max(x0, Math.floor(Math.min(ax, bx) - pad));
    const sMaxX = Math.min(x1, Math.ceil(Math.max(ax, bx) + pad));
    const sMinY = Math.max(y0, Math.floor(Math.min(ay, by) - pad));
    const sMaxY = Math.min(y1, Math.ceil(Math.max(ay, by) + pad));
    if (sMinX > sMaxX || sMinY > sMaxY) return;

    const vx = bx - ax;
    const vy = by - ay;
    const lenSq = vx * vx + vy * vy;
    const len = lenSq > 1e-9 ? Math.sqrt(lenSq) : 0;
    const absVy = Math.abs(vy);

    for (let y = sMinY; y <= sMaxY; y++) {
      const py = y + 0.5;
      let rowMinX = sMinX;
      let rowMaxX = sMaxX;
      if (len > 0 && absVy > 1e-4) {
        const xCenter = ax + ((py - ay) * vx) / vy;
        const bandX = (pad * len) / absVy + 1.5;
        rowMinX = Math.max(sMinX, Math.floor(xCenter - bandX));
        rowMaxX = Math.min(sMaxX, Math.ceil(xCenter + bandX));
      }
      const rowOff = (y - y0) * covW - x0;
      for (let x = rowMinX; x <= rowMaxX; x++) {
        const idx = rowOff + x;
        if (covMask[idx] === 255) continue;
        const px = x + 0.5;
        let distSq;
        if (lenSq <= 1e-9) {
          const dx = px - ax;
          const dy = py - ay;
          distSq = dx * dx + dy * dy;
        } else {
          let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dx = px - (ax + t * vx);
          const dy = py - (ay + t * vy);
          distSq = dx * dx + dy * dy;
        }
        if (distSq >= outerR2) continue;
        let covByte;
        if (distSq <= innerR2) {
          covByte = 255;
        } else {
          const cov = outerR - Math.sqrt(distSq);
          covByte = cov >= 1 ? 255 : cov <= 0 ? 0 : Math.round(cov * 255);
        }
        if (covByte > covMask[idx]) {
          covMask[idx] = covByte;
        }
      }
    }
  };

  if (pts.length === 1) {
    const px = pts[0].x - ox;
    const py = pts[0].y - oy;
    stampSegment(px, py, px, py);
  } else {
    for (let i = 0; i < pts.length - 1; i++) {
      stampSegment(pts[i].x - ox, pts[i].y - oy, pts[i + 1].x - ox, pts[i + 1].y - oy);
    }
  }

  const cr = shape.colorRgb[0] / 255;
  const cg = shape.colorRgb[1] / 255;
  const cb = shape.colorRgb[2] / 255;
  const baseA = (shape.alpha ?? DEFAULT_DRAW_ALPHA) / 255;

  for (let cy = 0; cy < covH; cy++) {
    const rowOff = cy * covW;
    const py = y0 + cy;
    for (let cx = 0; cx < covW; cx++) {
      const m = covMask[rowOff + cx];
      if (m === 0) continue;
      blendPixelPremulBGRA(buf, width, height, x0 + cx, py, cr, cg, cb, (m / 255) * baseA);
    }
  }
}

/**
 * 计算点到实心三角形的有符号距离（内部为负，外部为正）。
 */
function signedDistanceToTriangle(px, py, p0x, p0y, p1x, p1y, p2x, p2y) {
  const d0 = pointToSegmentDist(px, py, p0x, p0y, p1x, p1y);
  const d1 = pointToSegmentDist(px, py, p1x, p1y, p2x, p2y);
  const d2 = pointToSegmentDist(px, py, p2x, p2y, p0x, p0y);
  const minDist = Math.min(d0, d1, d2);

  const c0 = (p1x - p0x) * (py - p0y) - (p1y - p0y) * (px - p0x);
  const c1 = (p2x - p1x) * (py - p1y) - (p2y - p1y) * (px - p1x);
  const c2 = (p0x - p2x) * (py - p2y) - (p0y - p2y) * (px - p2x);
  const inside = (c0 >= 0 && c1 >= 0 && c2 >= 0) || (c0 <= 0 && c1 <= 0 && c2 <= 0);
  return inside ? -minDist : minDist;
}

function drawArrowOnBuffer(buf, width, height, shape, ox, oy) {
  const ax = shape.x1 - ox;
  const ay = shape.y1 - oy;
  const bx = shape.x2 - ox;
  const by = shape.y2 - oy;
  const stroke = shape.strokeWidth ?? DEFAULT_DRAW_STROKE_WIDTH;
  const cr = shape.colorRgb[0] / 255;
  const cg = shape.colorRgb[1] / 255;
  const cb = shape.colorRgb[2] / 255;
  const baseA = (shape.alpha ?? DEFAULT_DRAW_ALPHA) / 255;

  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) {
    drawSegmentCoverageOnBuffer(buf, width, height, ax, ay, bx, by, stroke, cr, cg, cb, baseA);
    return;
  }

  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.min(len * 0.85, Math.max(11, stroke * 4.2));
  const headHalfW = headLen * 0.45;

  const baseX = bx - ux * headLen;
  const baseY = by - uy * headLen;
  const p1x = baseX - uy * headHalfW;
  const p1y = baseY + ux * headHalfW;
  const p2x = baseX + uy * headHalfW;
  const p2y = baseY - ux * headHalfW;

  // 箭身止于箭头底部略微深入处，并在箭头包围盒内取 max(shaftCov, headCov) 避免叠加发暗
  const shaftEndX = bx - ux * (headLen * 0.72);
  const shaftEndY = by - uy * (headLen * 0.72);
  const half = stroke / 2;

  const hMinX = Math.max(0, Math.floor(Math.min(bx, p1x, p2x) - 2));
  const hMaxX = Math.min(width - 1, Math.ceil(Math.max(bx, p1x, p2x) + 2));
  const hMinY = Math.max(0, Math.floor(Math.min(by, p1y, p2y) - 2));
  const hMaxY = Math.min(height - 1, Math.ceil(Math.max(by, p1y, p2y) + 2));

  // 先绘箭头包围盒之外的箭身像素
  drawSegmentCoverageOnBuffer(
    buf,
    width,
    height,
    ax,
    ay,
    shaftEndX,
    shaftEndY,
    stroke,
    cr,
    cg,
    cb,
    baseA,
    (x, y) => x >= hMinX && x <= hMaxX && y >= hMinY && y <= hMaxY
  );

  // 再在箭头包围盒内统一合并箭身与实心三角形箭头
  for (let y = hMinY; y <= hMaxY; y++) {
    const py = y + 0.5;
    for (let x = hMinX; x <= hMaxX; x++) {
      const px = x + 0.5;
      const triSdf = signedDistanceToTriangle(px, py, bx, by, p1x, p1y, p2x, p2y);
      const headCov = Math.max(0, Math.min(1, 0.5 - triSdf));
      const shaftDist = pointToSegmentDist(px, py, ax, ay, shaftEndX, shaftEndY);
      const shaftCov = Math.max(0, Math.min(1, half + 0.5 - shaftDist));
      const cov = Math.max(headCov, shaftCov);
      if (cov > 0) {
        blendPixelPremulBGRA(buf, width, height, x, y, cr, cg, cb, cov * baseA);
      }
    }
  }
}

function drawTextOnBuffer(
  buf,
  width,
  height,
  shape,
  ox,
  oy,
  textRasterizer,
  { skipShadow = false, clipLocalRect = null, onTextRasterized = null, sourceShape = shape } = {}
) {
  const lx = Math.floor(shape.x - ox);
  const ly = Math.floor(shape.y - oy);
  const requestedFontSize = parseFontSize(shape.fontSize, DEFAULT_DRAW_FONT_SIZE);
  const estWidth = estimateTextBox(shape.text, requestedFontSize).width;
  const availWidth = clipLocalRect
    ? Math.max(1, Math.min(width - Math.max(0, lx), clipLocalRect.right - lx))
    : Math.max(1, width - Math.max(0, lx));
  const maxWidth = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(availWidth, estWidth));
  const lineCount = Math.max(1, String(shape.text ?? '').split(/\r?\n/).length);
  const formulaHeight = Math.min(
    MAX_DRAW_CANVAS_DIM,
    Math.max(1, lineCount * computeDrawTextLineHeight(requestedFontSize))
  );
  const availHeight = clipLocalRect
    ? Math.max(1, Math.min(height - Math.max(0, ly), clipLocalRect.bottom - ly))
    : Math.max(1, height - Math.max(0, ly));
  const maxHeight = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(availHeight, formulaHeight));
  let raster = null;
  if (typeof textRasterizer === 'function') {
    try {
      raster = textRasterizer(shape.text, {
        fontSize: requestedFontSize,
        maxWidth,
        maxHeight,
      });
    } catch {
      raster = null;
    }
  }
  const hasNativeMask = Boolean(
    raster &&
      raster.mask &&
      Number.isInteger(raster.width) &&
      Number.isInteger(raster.height) &&
      raster.width > 0 &&
      raster.height > 0 &&
      raster.mask.length >= raster.width * raster.height
  );
  if (hasNativeMask) {
    // 永不因 dims 不一致丢弃 native 掩码（含非 ASCII 文本时绝不误走 5x7 fallback）：
    // width 以 native 为准，height 与公式不一致时垂直居中 pad/crop 到公式高度。
    raster = normalizeDrawTextMaskHeight(raster, formulaHeight);
  } else {
    // 仅在无 GDI / native 返回 null 或抛错时兜底走内置 5x7 fallback
    raster = rasterizeFallbackDrawTextMask(shape.text, requestedFontSize);
  }
  if (!raster || !raster.mask || raster.width <= 0 || raster.height <= 0) return;

  if (typeof onTextRasterized === 'function') {
    onTextRasterized(sourceShape, { width: raster.width, height: raster.height });
  }

  const minClipX = clipLocalRect ? Math.max(0, clipLocalRect.left) : 0;
  const maxClipX = clipLocalRect ? Math.min(width, clipLocalRect.right) : width;
  const minClipY = clipLocalRect ? Math.max(0, clipLocalRect.top) : 0;
  const maxClipY = clipLocalRect ? Math.min(height, clipLocalRect.bottom) : height;

  const cr = shape.colorRgb[0] / 255;
  const cg = shape.colorRgb[1] / 255;
  const cb = shape.colorRgb[2] / 255;
  const baseA = (shape.alpha ?? DEFAULT_DRAW_ALPHA) / 255;

  // 1px 柔和暗色阴影防浅色桌面融合（实心 label 框内无需阴影）
  if (!skipShadow) {
    const shadowA = baseA * 0.45;
    const sr = 16 / 255;
    const sg = 16 / 255;
    const sb = 20 / 255;
    for (let ty = 0; ty < raster.height; ty++) {
      const dy = ly + ty + 1;
      if (dy < minClipY || dy >= maxClipY) continue;
      const rowOff = ty * raster.width;
      for (let tx = 0; tx < raster.width; tx++) {
        const m = raster.mask[rowOff + tx];
        if (m === 0) continue;
        const dx = lx + tx + 1;
        if (dx < minClipX || dx >= maxClipX) continue;
        blendPixelPremulBGRA(buf, width, height, dx, dy, sr, sg, sb, (m / 255) * shadowA);
      }
    }
  }

  // 主体标注文字
  for (let ty = 0; ty < raster.height; ty++) {
    const dy = ly + ty;
    if (dy < minClipY || dy >= maxClipY) continue;
    const rowOff = ty * raster.width;
    for (let tx = 0; tx < raster.width; tx++) {
      const m = raster.mask[rowOff + tx];
      if (m === 0) continue;
      const dx = lx + tx;
      if (dx < minClipX || dx >= maxClipX) continue;
      blendPixelPremulBGRA(buf, width, height, dx, dy, cr, cg, cb, (m / 255) * baseA);
    }
  }
}

/**
 * 纯函数：将一组屏幕绝对坐标图形栅格化为 32bpp 预乘 Alpha BGRA 像素缓冲区
 * （供 UpdateLayeredWindow + AC_SRC_ALPHA 使用，透明底）。
 */
export function buildDrawPixelsBGRA({
  bounds,
  shapes = [],
  textRasterizer = null,
  onTextRasterized = null,
} = {}) {
  const effectiveBounds = bounds ?? computeDrawBounds(shapes);
  if (!effectiveBounds || effectiveBounds.width <= 0 || effectiveBounds.height <= 0) {
    return Buffer.alloc(0);
  }
  const { x: ox, y: oy, width, height } = effectiveBounds;
  const buf = Buffer.alloc(width * height * 4);

  for (const shape of shapes) {
    if (!shape || typeof shape !== 'object') continue;
    if (shape.type === 'rect') {
      drawRectOnBuffer(buf, width, height, shape, ox, oy);
      if (shape.labelMode && typeof shape.text === 'string' && shape.text.length > 0) {
        const clipLocalRect = {
          left: Math.floor(shape.x - ox),
          top: Math.floor(shape.y - oy),
          right: Math.ceil(shape.x + shape.width - ox),
          bottom: Math.ceil(shape.y + shape.height - oy),
        };
        drawTextOnBuffer(
          buf,
          width,
          height,
          {
            type: 'text',
            x: shape.textX,
            y: shape.textY,
            text: shape.text,
            fontSize: shape.fontSize,
            colorRgb: shape.textColorRgb ?? shape.colorRgb,
            alpha: shape.textAlpha ?? shape.alpha,
          },
          ox,
          oy,
          textRasterizer,
          {
            skipShadow: Boolean(shape.fillRgb && shape.fillAlpha >= 128),
            clipLocalRect,
            onTextRasterized,
            sourceShape: shape,
          }
        );
      }
    } else if (shape.type === 'circle' || shape.type === 'ellipse') {
      drawEllipseOnBuffer(buf, width, height, shape, ox, oy);
    } else if (shape.type === 'line') {
      drawLineOnBuffer(buf, width, height, shape, ox, oy);
    } else if (shape.type === 'path') {
      drawPathOnBuffer(buf, width, height, shape, ox, oy);
    } else if (shape.type === 'arrow') {
      drawArrowOnBuffer(buf, width, height, shape, ox, oy);
    } else if (shape.type === 'text') {
      drawTextOnBuffer(buf, width, height, shape, ox, oy, textRasterizer, {
        onTextRasterized,
        sourceShape: shape,
      });
    }
  }

  return buf;
}

/**
 * 纯函数：生成保存文件用的时间戳命名（YYYYMMDD-HHMMSS-mmm，Windows 文件名安全）。
 */
export function formatSaveTimestamp(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}-${pad3(d.getMilliseconds())}`;
}

/**
 * 纯函数：计算保存标注裁剪截图的屏幕区域（基于图形包围盒适度留白并按屏幕裁剪）。
 */
export function computeSaveCropBounds(
  shapes,
  { clipRect = null, padding = DEFAULT_SAVE_CROP_PADDING_PX } = {}
) {
  const base = computeDrawBounds(shapes, { clipRect });
  if (!base) return null;
  const pad = Math.max(0, Math.floor(Number(padding) || 0));
  let left = base.x - pad;
  let top = base.y - pad;
  let right = base.x + base.width + pad;
  let bottom = base.y + base.height + pad;

  if (
    clipRect &&
    Number.isFinite(clipRect.width) &&
    clipRect.width > 0 &&
    Number.isFinite(clipRect.height) &&
    clipRect.height > 0
  ) {
    const cx = Math.floor(Number.isFinite(clipRect.x) ? clipRect.x : 0);
    const cy = Math.floor(Number.isFinite(clipRect.y) ? clipRect.y : 0);
    const cr = cx + Math.floor(clipRect.width);
    const cb = cy + Math.floor(clipRect.height);
    left = Math.max(cx, left);
    top = Math.max(cy, top);
    right = Math.min(cr, right);
    bottom = Math.min(cb, bottom);
  }

  const width = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(1, right - left));
  const height = Math.min(MAX_DRAW_CANVAS_DIM, Math.max(1, bottom - top));
  return { x: left, y: top, width, height };
}

/**
 * 纯函数：计算右下角 persist 保存提示卡布局（可点击、非 click-through、不抢焦点，自动避开任务栏）。
 */
export function computePersistPromptLayout(workArea, { margin = 16 } = {}) {
  const wx = Math.floor(workArea?.x ?? 0);
  const wy = Math.floor(workArea?.y ?? 0);
  const ww = Math.max(0, Math.floor(workArea?.width ?? 1280));
  const wh = Math.max(0, Math.floor(workArea?.height ?? 720));
  const width = PERSIST_PROMPT_CARD_WIDTH;
  const height = PERSIST_PROMPT_CARD_HEIGHT;
  const x = Math.max(wx, wx + ww - width - margin);
  const y = Math.max(wy, wy + wh - height - margin);

  const btnY = 44;
  const btnH = 30;
  const buttons = [
    { ...PERSIST_PROMPT_ACTIONS[0], x: 14, y: btnY, width: 76, height: btnH },
    { ...PERSIST_PROMPT_ACTIONS[1], x: 98, y: btnY, width: 114, height: btnH },
    { ...PERSIST_PROMPT_ACTIONS[2], x: 220, y: btnY, width: 78, height: btnH },
  ];

  return {
    x,
    y,
    width,
    height,
    title: PERSIST_PROMPT_TITLE,
    exStyle: INTERACTIVE_OVERLAY_EX_STYLE,
    buttons,
  };
}

/**
 * 纯函数：命中测试右下角 persist 提示卡中的三个操作按钮（窗口局部坐标）。
 */
export function hitTestPersistPromptButton(layout, localX, localY) {
  if (!layout || !Array.isArray(layout.buttons)) return null;
  if (!isFiniteNum(localX) || !isFiniteNum(localY)) return null;
  for (const btn of layout.buttons) {
    if (
      localX >= btn.x &&
      localX < btn.x + btn.width &&
      localY >= btn.y &&
      localY < btn.y + btn.height
    ) {
      return btn;
    }
  }
  return null;
}

const EMERGENCY_STOP_REASONS = new Set([
  'esc_emergency_stop',
  'hotkey_emergency_stop',
  'tray_disable',
  'api_stop',
  'stopped',
]);

function isEmergencyStopReason(reason) {
  return typeof reason === 'string' && EMERGENCY_STOP_REASONS.has(reason);
}

/**
 * 创建屏幕标注管理器实例。
 * - 复用 indicator 的透明分层窗口路线（OVERLAY_EX_STYLE: click-through、不抢焦点）
 * - 每组标注独立 id + ttlMs（默认 5000，上限 60000），到期自动清除并重绘；
 *   支持 persist=true：不随 ttl 消失、用户介入退让时保留在桌面并在右下角弹可点击提示卡
 *   （「保留这幅标注？[保存][保留在桌面][丢弃]」，15 秒超时默认保留在桌面）
 * - 同时最多 20 组，超限优先淘汰最旧非 persist 组，否则淘汰最旧组
 * - Esc 急停全清含 persist，急停前若有未保存 persist 标注会在动作日志记录一条
 * - Win32 渲染失败只记日志绝不崩溃主流程
 */
export function createDrawManager({
  native = null,
  indicator = null,
  safety = null,
  logger = console,
  maxGroups = MAX_DRAW_GROUPS,
  animateFrameMs = DRAW_ANIMATE_FRAME_MS,
  savesDir = DEFAULT_DRAW_SAVES_DIR,
  promptTimeoutMs = DEFAULT_PERSIST_PROMPT_TIMEOUT_MS,
  promptPollIntervalMs = 50,
  userInputPollIntervalMs = DEFAULT_USER_INPUT_POLL_INTERVAL_MS,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  nowFn = () => Date.now(),
} = {}) {
  const groupLimit = Math.max(1, Math.floor(maxGroups));
  const frameIntervalMs = Math.max(1, Math.round(Number(animateFrameMs) || DRAW_ANIMATE_FRAME_MS));
  const resolvedPromptTimeoutMs =
    Number.isFinite(promptTimeoutMs) && promptTimeoutMs > 0
      ? Math.floor(promptTimeoutMs)
      : DEFAULT_PERSIST_PROMPT_TIMEOUT_MS;
  const groups = new Map(); // id -> { id, persist, saved, shapes, replayShapes, ttlMs, animateMs, createdAtMs, expiresAtMs, animating, animElapsedMs, animTimer, timer }
  let drawHwnd = 0;
  let promptHwnd = 0;
  let promptVisible = false;
  let promptLayout = null;
  let promptTimer = null;
  let promptPumpTimer = null;
  let persistRearmState = 'none'; // 'none' | 'wait_idle' | 'wait_busy'
  let persistRearmTimer = null;
  let disposed = false;
  let unsubscribeIndicator = null;

  function logWarn(msg) {
    try {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[draw] ${msg}`);
      } else if (logger && typeof logger.error === 'function') {
        logger.error(`[draw] ${msg}`);
      }
    } catch {
      // ignore
    }
  }

  function safeCall(opName, fn) {
    try {
      return fn();
    } catch (err) {
      logWarn(`${opName} 失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  function ensureDrawWindow() {
    if (drawHwnd || disposed) return drawHwnd;
    if (!native || typeof native.createOverlayWindow !== 'function') return 0;
    const hwnd = safeCall('createOverlayWindow(draw)', () =>
      native.createOverlayWindow({ exStyle: OVERLAY_EX_STYLE })
    );
    if (hwnd) {
      drawHwnd = hwnd;
    }
    return drawHwnd;
  }

  function ensurePromptWindow() {
    if (promptHwnd || disposed) return promptHwnd;
    if (!native || typeof native.createOverlayWindow !== 'function') return 0;
    const hwnd = safeCall('createOverlayWindow(persistPrompt)', () =>
      native.createOverlayWindow({ exStyle: INTERACTIVE_OVERLAY_EX_STYLE, clickable: true })
    );
    if (hwnd) {
      promptHwnd = hwnd;
    }
    return promptHwnd;
  }

  function hideDrawWindow() {
    if (!drawHwnd || !native || typeof native.hideOverlayWindow !== 'function') return;
    safeCall('hideOverlayWindow(draw)', () => native.hideOverlayWindow(drawHwnd));
    if (typeof native.pumpMessages === 'function') {
      safeCall('pumpMessages', () => native.pumpMessages());
    }
  }

  function getClipRect() {
    if (!native) return null;
    if (typeof native.getVirtualScreenRect === 'function') {
      const vr = safeCall('getVirtualScreenRect', () => native.getVirtualScreenRect());
      if (vr && vr.width > 0 && vr.height > 0) return vr;
    }
    if (typeof native.getPrimaryScreenInfo === 'function') {
      const pr = safeCall('getPrimaryScreenInfo', () => native.getPrimaryScreenInfo());
      if (pr && pr.width > 0 && pr.height > 0) return pr;
    }
    return null;
  }

  function getWorkArea() {
    if (native && typeof native.getPrimaryScreenInfo === 'function') {
      const pr = safeCall('getPrimaryScreenInfo', () => native.getPrimaryScreenInfo());
      if (pr && pr.workArea && pr.workArea.width > 0 && pr.workArea.height > 0) {
        return pr.workArea;
      }
      if (pr && pr.width > 0 && pr.height > 0) {
        return { x: pr.x ?? 0, y: pr.y ?? 0, width: pr.width, height: pr.height };
      }
    }
    return { x: 0, y: 0, width: 1280, height: 720 };
  }

  function getPersistGroups() {
    const list = [];
    for (const group of groups.values()) {
      if (group.persist) list.push(group);
    }
    return list;
  }

  function hasPersistGroups() {
    for (const group of groups.values()) {
      if (group.persist) return true;
    }
    return false;
  }

  function clearPromptTimer() {
    if (promptTimer !== null) {
      clearTimeoutFn(promptTimer);
      promptTimer = null;
    }
  }

  function stopPromptPump() {
    if (promptPumpTimer) {
      clearInterval(promptPumpTimer);
      promptPumpTimer = null;
    }
  }

  function startPromptPumpIfNeeded() {
    if (promptPumpTimer || disposed || !promptVisible) return;
    if (!native || typeof native.pumpMessages !== 'function') return;
    if (!(promptPollIntervalMs > 0)) return;
    promptPumpTimer = setInterval(() => {
      safeCall('pumpMessages(persistPrompt)', () => native.pumpMessages());
    }, promptPollIntervalMs);
    if (typeof promptPumpTimer.unref === 'function') {
      promptPumpTimer.unref();
    }
  }

  function stopPersistRearm() {
    persistRearmState = 'none';
    if (persistRearmTimer) {
      clearInterval(persistRearmTimer);
      persistRearmTimer = null;
    }
  }

  function pollPersistInterventionInternal() {
    if (disposed || promptVisible || !hasPersistGroups() || safety?.isStopped?.()) {
      stopPersistRearm();
      return false;
    }
    if (persistRearmState === 'none') return false;
    if (!safety || typeof safety.isUserBusy !== 'function') return false;

    const busy = Boolean(safeCall('isUserBusy(persistRearm)', () => safety.isUserBusy())?.busy);
    if (persistRearmState === 'wait_idle') {
      if (!busy) {
        persistRearmState = 'wait_busy';
      }
      return false;
    }
    if (persistRearmState === 'wait_busy') {
      if (busy) {
        stopPersistRearm();
        showPersistPrompt();
        return true;
      }
      return false;
    }
    return false;
  }

  function armPersistRearm() {
    stopPersistRearm();
    if (disposed || !hasPersistGroups() || safety?.isStopped?.()) return;
    const busy = Boolean(safeCall('isUserBusy(armRearm)', () => safety?.isUserBusy?.())?.busy);
    persistRearmState = busy ? 'wait_idle' : 'wait_busy';
    if (userInputPollIntervalMs > 0 && safety && typeof safety.isUserBusy === 'function') {
      persistRearmTimer = setInterval(() => {
        pollPersistInterventionInternal();
      }, userInputPollIntervalMs);
      if (typeof persistRearmTimer.unref === 'function') {
        persistRearmTimer.unref();
      }
    }
  }

  function hidePersistPrompt() {
    clearPromptTimer();
    stopPromptPump();
    promptVisible = false;
    promptLayout = null;
    if (promptHwnd && native && typeof native.hideOverlayWindow === 'function') {
      safeCall('hideOverlayWindow(persistPrompt)', () => native.hideOverlayWindow(promptHwnd));
      if (typeof native.pumpMessages === 'function') {
        safeCall('pumpMessages', () => native.pumpMessages());
      }
    }
  }

  function showPersistPrompt() {
    if (disposed || promptVisible || !hasPersistGroups() || safety?.isStopped?.()) {
      return false;
    }
    stopPersistRearm();
    const layout = computePersistPromptLayout(getWorkArea());
    promptVisible = true;
    promptLayout = layout;

    if (native) {
      const hwnd = ensurePromptWindow();
      if (hwnd && typeof native.renderPersistPromptOverlay === 'function') {
        safeCall('renderPersistPromptOverlay', () =>
          native.renderPersistPromptOverlay(hwnd, {
            x: layout.x,
            y: layout.y,
            width: layout.width,
            height: layout.height,
            title: layout.title,
            buttons: layout.buttons,
            onClick: ({ x, y }) => {
              handlePersistPromptClickInternal(x, y);
            },
          })
        );
        if (typeof native.pumpMessages === 'function') {
          safeCall('pumpMessages', () => native.pumpMessages());
        }
      }
    }

    clearPromptTimer();
    const timer = setTimeoutFn(() => {
      promptTimer = null;
      if (disposed || !promptVisible) return;
      handlePersistPromptActionInternal('keep', { reason: 'timeout' });
    }, resolvedPromptTimeoutMs);
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }
    promptTimer = timer;
    startPromptPumpIfNeeded();
    return true;
  }

  function allocateSaveFilePaths(timestampStr) {
    const dir = path.resolve(savesDir);
    fs.mkdirSync(dir, { recursive: true });
    let stem = timestampStr;
    let suffix = 0;
    while (
      fs.existsSync(path.join(dir, `${stem}.png`)) ||
      fs.existsSync(path.join(dir, `${stem}.json`))
    ) {
      suffix += 1;
      stem = `${timestampStr}-${suffix}`;
    }
    return {
      dir,
      stem,
      pngPath: path.join(dir, `${stem}.png`),
      jsonPath: path.join(dir, `${stem}.json`),
    };
  }

  function captureCroppedPngForShapes(targetShapes, cropRect) {
    if (native && typeof native.captureBitmapBGRA === 'function') {
      try {
        const raw = native.captureBitmapBGRA({
          x: cropRect.x,
          y: cropRect.y,
          width: cropRect.width,
          height: cropRect.height,
        });
        if (raw && raw.width > 0 && raw.height > 0 && Buffer.isBuffer(raw.bgra)) {
          return {
            pngBuf: encodePngFromBgra(raw.width, raw.height, raw.bgra),
            width: raw.width,
            height: raw.height,
            captureFallback: false,
          };
        }
      } catch (err) {
        logWarn(
          `captureBitmapBGRA(draw:save) 失败，回退纯标注栅格化: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const bgra = buildDrawPixelsBGRA({
      bounds: cropRect,
      shapes: targetShapes,
    });
    return {
      pngBuf: encodePngFromBgra(cropRect.width, cropRect.height, bgra),
      width: cropRect.width,
      height: cropRect.height,
      captureFallback: true,
    };
  }

  function saveGroupsInternal(targetGroups, { source = 'api' } = {}) {
    if (!Array.isArray(targetGroups) || targetGroups.length === 0) {
      return {
        statusCode: 404,
        body: { ok: false, error: 'no_active_draw' },
      };
    }

    const targetShapes = [];
    const replayShapes = [];
    const savedIds = [];
    const groupsPayload = [];

    for (const g of targetGroups) {
      savedIds.push(g.id);
      for (const s of g.shapes) {
        targetShapes.push(s);
      }
      const groupReplay = Array.isArray(g.replayShapes) ? g.replayShapes : [];
      for (const rs of groupReplay) {
        replayShapes.push(rs);
      }
      groupsPayload.push({
        id: g.id,
        persist: Boolean(g.persist),
        createdAt: new Date(g.createdAtMs).toISOString(),
        shapes: groupReplay,
      });
    }

    const cropRect = computeSaveCropBounds(targetShapes, { clipRect: getClipRect() });
    if (!cropRect) {
      return {
        statusCode: 400,
        body: { ok: false, error: '无法计算有效标注裁剪区域' },
      };
    }

    const nowMs = nowFn();
    const savedAtIso = new Date(nowMs).toISOString();
    const timestamp = formatSaveTimestamp(nowMs);
    const { pngPath, jsonPath } = allocateSaveFilePaths(timestamp);

    const { pngBuf, width, height, captureFallback } = captureCroppedPngForShapes(
      targetShapes,
      cropRect
    );

    const jsonPayload = {
      version: 1,
      savedAt: savedAtIso,
      ids: savedIds,
      bounds: cropRect,
      pngFile: path.basename(pngPath),
      persist: targetGroups.some((g) => g.persist),
      shapes: replayShapes,
      groups: groupsPayload,
    };

    fs.writeFileSync(pngPath, pngBuf);
    fs.writeFileSync(jsonPath, `${JSON.stringify(jsonPayload, null, 2)}\n`, 'utf8');

    for (const g of targetGroups) {
      g.saved = true;
    }

    safety?.logAction?.({
      tool: 'draw:save',
      source,
      ids: savedIds,
      pngPath,
      jsonPath,
      bounds: cropRect,
      shapeCount: replayShapes.length,
      ...(captureFallback ? { captureFallback: true } : {}),
      result: 'ok',
    });

    return {
      statusCode: 200,
      body: {
        ok: true,
        id: savedIds.length === 1 ? savedIds[0] : null,
        ids: savedIds,
        pngPath,
        jsonPath,
        bounds: cropRect,
        width,
        height,
        shapeCount: replayShapes.length,
        savedAt: savedAtIso,
        ...(captureFallback ? { captureFallback: true } : {}),
      },
    };
  }

  function handlePersistPromptActionInternal(action, { reason = 'user_click' } = {}) {
    if (disposed) {
      return { ok: false, error: 'draw overlay 已释放' };
    }
    if (action !== 'save' && action !== 'keep' && action !== 'discard') {
      throw new DrawValidationError(`非法 persist 提示卡操作: "${String(action)}"`);
    }

    // 先隐藏提示卡，避免保存截图时把提示卡自身截入
    hidePersistPrompt();

    const persistList = getPersistGroups();
    const persistIds = persistList.map((g) => g.id);

    if (action === 'keep') {
      armPersistRearm();
      safety?.logAction?.({
        tool: 'draw:persist_prompt',
        action: 'keep',
        reason,
        ids: persistIds,
        activePersistCount: persistList.length,
        result: 'ok',
      });
      return {
        ok: true,
        action: 'keep',
        reason,
        ids: persistIds,
        activePersistCount: persistList.length,
      };
    }

    if (action === 'discard') {
      stopPersistRearm();
      for (const gid of persistIds) {
        removeGroupInternal(gid);
      }
      syncOverlay();
      safety?.logAction?.({
        tool: 'draw:persist_prompt',
        action: 'discard',
        reason,
        cleared: persistIds.length,
        clearedIds: persistIds,
        result: 'ok',
      });
      return {
        ok: true,
        action: 'discard',
        reason,
        cleared: persistIds.length,
        clearedIds: persistIds,
        activeCount: groups.size,
      };
    }

    // action === 'save'
    let saveRes;
    try {
      saveRes = saveGroupsInternal(persistList, { source: 'prompt' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logWarn(`persist 提示卡保存失败（保留标注防止丢失）: ${msg}`);
      armPersistRearm();
      safety?.logAction?.({
        tool: 'draw:persist_prompt',
        action: 'save',
        reason,
        ids: persistIds,
        result: 'error',
        error: msg,
      });
      return { ok: false, action: 'save', error: msg };
    }

    if (saveRes.statusCode >= 200 && saveRes.statusCode < 300) {
      stopPersistRearm();
      for (const gid of persistIds) {
        removeGroupInternal(gid);
      }
      syncOverlay();
      safety?.logAction?.({
        tool: 'draw:persist_prompt',
        action: 'save',
        reason,
        ids: persistIds,
        pngPath: saveRes.body.pngPath,
        jsonPath: saveRes.body.jsonPath,
        result: 'ok',
      });
      return {
        ok: true,
        action: 'save',
        reason,
        saved: saveRes.body,
        clearedIds: persistIds,
        activeCount: groups.size,
      };
    }

    armPersistRearm();
    return {
      ok: false,
      action: 'save',
      reason,
      error: saveRes.body?.error ?? '保存失败',
    };
  }

  function handlePersistPromptClickInternal(localX, localY) {
    if (!promptVisible || !promptLayout) {
      return { hit: false, button: null, result: null };
    }
    const btn = hitTestPersistPromptButton(promptLayout, localX, localY);
    if (!btn) {
      return { hit: false, button: null, result: null };
    }
    const result = handlePersistPromptActionInternal(btn.id, { reason: 'user_click' });
    return { hit: true, button: btn, result };
  }

  function collectAllShapes() {
    const all = [];
    for (const group of groups.values()) {
      for (const shape of group.shapes) {
        if (shape.type === 'path' && shape.animateMs > 0 && group.animating) {
          const progress = Math.max(0, Math.min(1, group.animElapsedMs / shape.animateMs));
          all.push({ ...shape, progress });
        } else {
          all.push(shape);
        }
      }
    }
    return all;
  }

  function measureTextInternal(text, fontSize = DEFAULT_DRAW_FONT_SIZE) {
    return measureDrawText(text, fontSize, { native });
  }

  function syncOverlay({ onTextRasterized = null } = {}) {
    if (disposed || !native) return;
    if (groups.size === 0) {
      hideDrawWindow();
      return;
    }

    const allShapes = collectAllShapes();
    const bounds = computeDrawBounds(allShapes, { clipRect: getClipRect() });
    if (!bounds) {
      hideDrawWindow();
      return;
    }

    const hwnd = ensureDrawWindow();
    if (!hwnd) return;

    if (typeof native.renderDrawOverlay === 'function') {
      safeCall('renderDrawOverlay', () =>
        native.renderDrawOverlay(hwnd, {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          shapes: allShapes,
          renderPixels: (textRasterizer) =>
            buildDrawPixelsBGRA({
              bounds,
              shapes: allShapes,
              textRasterizer,
              onTextRasterized,
            }),
        })
      );
      if (typeof native.pumpMessages === 'function') {
        safeCall('pumpMessages', () => native.pumpMessages());
      }
    }
  }

  function removeGroupInternal(id) {
    const group = groups.get(id);
    if (!group) return false;
    if (group.animTimer !== null) {
      clearTimeoutFn(group.animTimer);
      group.animTimer = null;
    }
    if (group.timer !== null) {
      clearTimeoutFn(group.timer);
      group.timer = null;
    }
    group.animating = false;
    groups.delete(id);
    return true;
  }

  function scheduleGroupTtlTimer(entry) {
    if (disposed || entry.persist || groups.get(entry.id) !== entry) return;
    if (entry.timer !== null) {
      clearTimeoutFn(entry.timer);
      entry.timer = null;
    }
    const timer = setTimeoutFn(() => {
      entry.timer = null;
      if (disposed) return;
      if (groups.get(entry.id) !== entry) return;
      groups.delete(entry.id);
      syncOverlay();
    }, entry.ttlMs);
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }
    entry.timer = timer;
  }

  function scheduleGroupAnimationFrame(entry) {
    if (disposed || groups.get(entry.id) !== entry || !entry.animating) return;
    const remaining = entry.animateMs - entry.animElapsedMs;
    if (remaining <= 0) {
      entry.animating = false;
      entry.animElapsedMs = entry.animateMs;
      syncOverlay();
      if (!entry.persist) {
        scheduleGroupTtlTimer(entry);
      }
      return;
    }
    let delay = Math.min(frameIntervalMs, remaining);
    if (remaining - delay > 0 && remaining - delay < 8) {
      delay = remaining;
    }
    delay = Math.max(1, Math.round(delay));
    const targetElapsed = entry.animElapsedMs + delay;
    const animTimer = setTimeoutFn(() => {
      entry.animTimer = null;
      if (disposed) return;
      if (groups.get(entry.id) !== entry) return;
      if (safety?.isStopped?.()) {
        removeGroupInternal(entry.id);
        syncOverlay();
        return;
      }
      const wallElapsed = Math.max(0, nowFn() - entry.createdAtMs);
      entry.animElapsedMs = Math.min(entry.animateMs, Math.max(wallElapsed, targetElapsed));
      if (entry.animElapsedMs >= entry.animateMs) {
        entry.animating = false;
        entry.animElapsedMs = entry.animateMs;
        syncOverlay();
        if (!entry.persist) {
          scheduleGroupTtlTimer(entry);
        }
      } else {
        syncOverlay();
        scheduleGroupAnimationFrame(entry);
      }
    }, delay);
    if (animTimer && typeof animTimer.unref === 'function') {
      animTimer.unref();
    }
    entry.animTimer = animTimer;
  }

  function pickEvictionCandidateId() {
    for (const [gid, g] of groups.entries()) {
      if (!g.persist) return gid;
    }
    return groups.keys().next().value;
  }

  function clearInternal({ id = null, reason = 'api_clear', log = true, includePersist = true } = {}) {
    if (id !== null && id !== undefined) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new DrawValidationError('id 必须为非空字符串');
      }
      const targetId = id.trim();
      const existed = removeGroupInternal(targetId);
      if (!hasPersistGroups()) {
        hidePersistPrompt();
        stopPersistRearm();
      }
      syncOverlay();
      if (log) {
        safety?.logAction?.({
          tool: 'draw:clear',
          id: targetId,
          cleared: existed ? 1 : 0,
          reason,
          result: 'ok',
        });
      }
      return {
        ok: true,
        cleared: existed ? 1 : 0,
        clearedIds: existed ? [targetId] : [],
        activeCount: groups.size,
      };
    }

    if (includePersist) {
      const unsavedPersistIds = [];
      for (const g of groups.values()) {
        if (g.persist && !g.saved) {
          unsavedPersistIds.push(g.id);
        }
      }
      if (isEmergencyStopReason(reason) && unsavedPersistIds.length > 0) {
        safety?.logAction?.({
          tool: 'draw:persist_unsaved_on_stop',
          reason,
          unsavedCount: unsavedPersistIds.length,
          unsavedIds: unsavedPersistIds,
          result: 'cleared_unsaved',
        });
      }
      hidePersistPrompt();
      stopPersistRearm();
    }

    const clearedIds = [];
    for (const [gid, g] of Array.from(groups.entries())) {
      if (!includePersist && g.persist) continue;
      removeGroupInternal(gid);
      clearedIds.push(gid);
    }

    if (!hasPersistGroups()) {
      hidePersistPrompt();
      stopPersistRearm();
    }

    syncOverlay();
    if (log && (clearedIds.length > 0 || reason === 'api_clear')) {
      safety?.logAction?.({
        tool: 'draw:clear',
        id: null,
        cleared: clearedIds.length,
        reason,
        result: 'ok',
      });
    }
    return {
      ok: true,
      cleared: clearedIds.length,
      clearedIds,
      activeCount: groups.size,
    };
  }

  // 与 indicator 状态机接线：
  // - yielding（用户介入退让）：普通标注全清；若有 persist 标注则保留在桌面并弹右下角提示卡
  // - stopped（急停）：全清含 persist，并记录未保存 persist 日志
  if (indicator && typeof indicator.onStateChange === 'function') {
    unsubscribeIndicator = indicator.onStateChange((nextState) => {
      if (nextState === 'yielding') {
        const hadPersist = hasPersistGroups();
        if (groups.size > 0) {
          clearInternal({ reason: 'yielding', log: true, includePersist: false });
        } else {
          hideDrawWindow();
        }
        if (hadPersist && hasPersistGroups()) {
          showPersistPrompt();
        }
      } else if (nextState === 'stopped') {
        if (groups.size > 0) {
          clearInternal({ reason: 'stopped', log: true, includePersist: true });
        } else {
          hidePersistPrompt();
          stopPersistRearm();
          hideDrawWindow();
        }
      } else if (
        nextState === 'acting' ||
        nextState === 'idle-keep' ||
        nextState === 'approval'
      ) {
        stopPersistRearm();
      }
    });
  }
  if (indicator && typeof indicator.setExternalOverlayChecker === 'function') {
    indicator.setExternalOverlayChecker(() => groups.size > 0);
  }
  if (safety && typeof safety.setDrawManager === 'function') {
    safety.setDrawManager({
      clear: (opts) => clearInternal({ ...opts, includePersist: true }),
    });
  }

  return {
    measure(body = {}) {
      if (disposed) {
        return { statusCode: 500, body: { ok: false, error: 'draw overlay 已释放' } };
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new DrawValidationError('请求体必须为 JSON 对象');
      }
      const measured = measureTextInternal(body.text, body.fontSize);
      return {
        statusCode: 200,
        body: {
          ok: true,
          width: measured.width,
          height: measured.height,
          fontSize: measured.fontSize,
        },
      };
    },

    draw(body, { controller } = {}) {
      if (disposed) {
        return { statusCode: 500, body: { ok: false, error: 'draw overlay 已释放' } };
      }

      const validated = validateDrawRequest(body, { measureText: measureTextInternal });

      if (safety?.checkEmergencyStop?.()) {
        return {
          statusCode: 409,
          body: { ok: false, stopped: true, error: 'daemon 处于急停状态，无法绘制标注' },
        };
      }

      if (safety?.isUserBusy?.().busy) {
        return {
          statusCode: 200,
          body: { ok: false, busy: true, error: '用户正在操作，已让行' },
        };
      }

      if (promptVisible) {
        hidePersistPrompt();
      }
      stopPersistRearm();

      const id = validated.id ?? `drw_${crypto.randomBytes(6).toString('hex')}`;
      const evictedIds = [];

      // 同 id 增量更新：记录旧组内图形内容计数，随后移除旧记录并重插到尾部（最新）
      const prevGroup = groups.get(id) ?? null;
      const prevShapeCounts = new Map();
      if (prevGroup && Array.isArray(prevGroup.shapes)) {
        for (const prevShape of prevGroup.shapes) {
          const key = computeDrawShapeContentKey(prevShape);
          prevShapeCounts.set(key, (prevShapeCounts.get(key) ?? 0) + 1);
        }
        removeGroupInternal(id);
      }

      // 超出上限优先淘汰最旧非 persist 组，否则淘汰最旧组
      while (groups.size >= groupLimit) {
        const oldestId = pickEvictionCandidateId();
        if (oldestId === undefined) break;
        removeGroupInternal(oldestId);
        evictedIds.push(oldestId);
      }

      // 同 id 增量更新时，组内内容未变的带 animateMs 图形不重播动画（直接静态显示），
      // 仅新增或内容发生变化的图形播放动画。
      let groupAnimateMs = 0;
      const shapes = validated.shapes.map((shape) => {
        if (prevShapeCounts.size > 0) {
          const key = computeDrawShapeContentKey(shape);
          const remaining = prevShapeCounts.get(key) ?? 0;
          if (remaining > 0) {
            if (remaining === 1) {
              prevShapeCounts.delete(key);
            } else {
              prevShapeCounts.set(key, remaining - 1);
            }
            if (shape.type === 'path' && shape.animateMs > 0) {
              return { ...shape, animateMs: 0 };
            }
            return shape;
          }
        }
        if (shape.type === 'path' && shape.animateMs > groupAnimateMs) {
          groupAnimateMs = shape.animateMs;
        }
        return shape;
      });

      const createdAtMs = nowFn();
      const isPersist = validated.persist === true;
      // 非 persist 时 ttlMs 从动画完成后起算；persist 时不随 ttl 消失
      const effectiveTtlMs = isPersist ? null : validated.ttlMs;
      const expiresAtMs = isPersist ? null : createdAtMs + groupAnimateMs + validated.ttlMs;
      const entry = {
        id,
        persist: isPersist,
        saved: false,
        shapes,
        replayShapes: validated.replayShapes,
        ttlMs: effectiveTtlMs,
        animateMs: groupAnimateMs,
        createdAtMs,
        expiresAtMs,
        animating: groupAnimateMs > 0,
        animElapsedMs: 0,
        animTimer: null,
        timer: null,
      };

      groups.set(id, entry);
      if (entry.animating) {
        scheduleGroupAnimationFrame(entry);
      } else if (!entry.persist) {
        scheduleGroupTtlTimer(entry);
      }

      // 更新控制者身份头与被控提示（确保用户输入退让轮询处于激活状态）
      if (controller !== undefined) {
        indicator?.setController?.(controller);
      }
      if (
        !safety?.isStopped?.() &&
        (safety?.pendingCount?.() ?? 0) === 0 &&
        !safety?.isUserBusy?.().busy
      ) {
        if (typeof indicator?.notifyDraw === 'function') {
          indicator.notifyDraw({ controller });
        } else {
          indicator?.notifyObserve?.({ controller });
        }
      }

      const rasterizedSizes = new Map();
      syncOverlay({
        onTextRasterized: (shapeRef, dims) => {
          rasterizedSizes.set(shapeRef, dims);
        },
      });

      const texts = [];
      for (let idx = 0; idx < shapes.length; idx++) {
        const s = shapes[idx];
        if (s.type === 'text') {
          const actual = rasterizedSizes.get(s);
          texts.push({
            index: idx,
            type: 'text',
            x: s.x,
            y: s.y,
            fontSize: s.fontSize,
            width: actual ? actual.width : s.measuredWidth,
            height: actual ? actual.height : s.measuredHeight,
          });
        } else if (s.type === 'rect' && s.labelMode) {
          const actual = rasterizedSizes.get(s);
          texts.push({
            index: idx,
            type: 'rect',
            x: s.textX,
            y: s.textY,
            fontSize: s.fontSize,
            width: actual ? actual.width : s.measuredWidth,
            height: actual ? actual.height : s.measuredHeight,
            rect: {
              x: s.x,
              y: s.y,
              width: s.width,
              height: s.height,
            },
          });
        }
      }

      // 审计日志只记类型/坐标/文字长度/点数，绝不记原文
      safety?.logAction?.({
        tool: 'draw',
        id,
        persist: isPersist,
        ttlMs: effectiveTtlMs,
        ...(groupAnimateMs > 0 ? { animateMs: groupAnimateMs } : {}),
        shapeCount: shapes.length,
        shapes: shapes.map(summarizeDrawShape),
        evictedCount: evictedIds.length,
        ...(controller ? { controller } : {}),
        result: 'ok',
      });

      return {
        statusCode: 200,
        body: {
          ok: true,
          build: BUILD_ID,
          id,
          persist: isPersist,
          ttlMs: effectiveTtlMs,
          ...(groupAnimateMs > 0 ? { animateMs: groupAnimateMs } : {}),
          expiresAt: expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null,
          shapeCount: shapes.length,
          activeCount: groups.size,
          evictedIds,
          texts,
        },
      };
    },

    save(body = {}, { source = 'api' } = {}) {
      if (disposed) {
        return { statusCode: 500, body: { ok: false, error: 'draw overlay 已释放' } };
      }
      if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) {
        throw new DrawValidationError('请求体必须为 JSON 对象');
      }
      const rawId = body?.id;
      if (rawId !== undefined && rawId !== null) {
        if (typeof rawId !== 'string' || !rawId.trim()) {
          throw new DrawValidationError('id 必须为非空字符串');
        }
        const targetId = rawId.trim();
        const group = groups.get(targetId);
        if (!group) {
          return {
            statusCode: 404,
            body: { ok: false, error: 'draw_not_found', id: targetId },
          };
        }
        return saveGroupsInternal([group], { source });
      }

      const persistList = getPersistGroups();
      const targets = persistList.length > 0 ? persistList : Array.from(groups.values());
      return saveGroupsInternal(targets, { source });
    },

    clear(body = {}, { reason = 'api_clear' } = {}) {
      if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) {
        throw new DrawValidationError('请求体必须为 JSON 对象');
      }
      const id = body?.id;
      const res = clearInternal({ id, reason, log: true, includePersist: true });
      return { statusCode: 200, body: res };
    },

    getPersistPromptState() {
      return {
        visible: promptVisible,
        layout: promptLayout,
        groupIds: getPersistGroups().map((g) => g.id),
        timeoutMs: resolvedPromptTimeoutMs,
        timerActive: promptTimer !== null,
        rearmState: persistRearmState,
      };
    },

    handlePersistPromptAction(action, opts = {}) {
      return handlePersistPromptActionInternal(action, opts);
    },

    handlePersistPromptClick(localX, localY) {
      return handlePersistPromptClickInternal(localX, localY);
    },

    pollPersistInterventionNow() {
      return pollPersistInterventionInternal();
    },

    getActiveGroups() {
      return Array.from(groups.values()).map((g) => ({
        id: g.id,
        persist: g.persist,
        saved: g.saved,
        ttlMs: g.ttlMs,
        animateMs: g.animateMs,
        animating: g.animating,
        createdAtMs: g.createdAtMs,
        expiresAtMs: g.expiresAtMs,
        shapes: g.shapes,
      }));
    },

    activeCount() {
      return groups.size;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearPromptTimer();
      stopPromptPump();
      stopPersistRearm();
      promptVisible = false;
      promptLayout = null;
      if (typeof unsubscribeIndicator === 'function') {
        unsubscribeIndicator();
        unsubscribeIndicator = null;
      }
      if (indicator && typeof indicator.setExternalOverlayChecker === 'function') {
        indicator.setExternalOverlayChecker(null);
      }
      for (const group of groups.values()) {
        if (group.animTimer !== null) {
          clearTimeoutFn(group.animTimer);
          group.animTimer = null;
        }
        if (group.timer !== null) {
          clearTimeoutFn(group.timer);
          group.timer = null;
        }
        group.animating = false;
      }
      groups.clear();
      if (promptHwnd && native && typeof native.destroyOverlayWindow === 'function') {
        const hwnd = promptHwnd;
        promptHwnd = 0;
        safeCall('destroyOverlayWindow(persistPrompt)', () => native.destroyOverlayWindow(hwnd));
      } else {
        promptHwnd = 0;
      }
      if (drawHwnd && native && typeof native.destroyOverlayWindow === 'function') {
        const hwnd = drawHwnd;
        drawHwnd = 0;
        safeCall('destroyOverlayWindow(draw)', () => native.destroyOverlayWindow(hwnd));
        if (typeof native.pumpMessages === 'function') {
          safeCall('pumpMessages', () => native.pumpMessages());
        }
      } else {
        drawHwnd = 0;
      }
    },
  };
}
