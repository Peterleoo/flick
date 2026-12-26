import { deflateSync } from 'node:zlib';
import { createNative } from './native.mjs';

const MAX_CAPTURE_DIM = 8192;
export const MAX_LONG_EDGE = 1280;
export const DEFAULT_MASK_COLOR = Object.freeze({ r: 24, g: 24, b: 28 });

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 标准 IEEE 802.3 CRC-32 查找表（PNG 块校验）
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

function crc32(buf, start = 0, end = buf.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = data.length;
  const chunk = Buffer.allocUnsafe(12 + len);
  chunk.writeUInt32BE(len, 0);
  chunk.write(type, 4, 4, 'ascii');
  if (len > 0) {
    data.copy(chunk, 8);
  }
  const crc = crc32(chunk, 4, 8 + len);
  chunk.writeUInt32BE(crc, 8 + len);
  return chunk;
}

/**
 * 计算按最长边上限等比降采样后的目标尺寸与缩放比（与 downsampleBgra 保持完全一致）。
 */
export function computeDownsampledSize(width, height, maxLongEdge = MAX_LONG_EDGE) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }
  const limit = Math.max(1, Math.floor(maxLongEdge));
  const longEdge = Math.max(w, h);
  let dstW = w;
  let dstH = h;
  if (longEdge > limit) {
    if (w >= h) {
      dstW = limit;
      dstH = Math.max(1, Math.round((h * limit) / w));
    } else {
      dstH = limit;
      dstW = Math.max(1, Math.round((w * limit) / h));
    }
  }
  const scaleX = dstW / w;
  const scaleY = dstH / h;
  return {
    width: dstW,
    height: dstH,
    scaleX,
    scaleY,
    scale: Math.min(scaleX, scaleY),
    maxLongEdge: limit,
  };
}

/**
 * 采集当前显示器校准信息：物理分辨率、虚拟屏 rect、截图降采样尺寸与缩放比。
 */
export function getDisplayInfo(
  native,
  { maxLongEdge = MAX_LONG_EDGE, region = null, screenshot = null } = {}
) {
  let primary = null;
  if (native && typeof native.getPrimaryScreenInfo === 'function') {
    try {
      const info = native.getPrimaryScreenInfo();
      if (
        info &&
        Number.isFinite(info.width) &&
        info.width > 0 &&
        Number.isFinite(info.height) &&
        info.height > 0
      ) {
        primary = {
          x: Math.round(Number.isFinite(info.x) ? info.x : 0),
          y: Math.round(Number.isFinite(info.y) ? info.y : 0),
          width: Math.round(info.width),
          height: Math.round(info.height),
        };
      }
    } catch {
      primary = null;
    }
  }

  let virtualScreen = null;
  if (native && typeof native.getVirtualScreenRect === 'function') {
    try {
      const vr = native.getVirtualScreenRect();
      if (
        vr &&
        Number.isFinite(vr.width) &&
        vr.width > 0 &&
        Number.isFinite(vr.height) &&
        vr.height > 0
      ) {
        virtualScreen = {
          x: Math.round(Number.isFinite(vr.x) ? vr.x : 0),
          y: Math.round(Number.isFinite(vr.y) ? vr.y : 0),
          width: Math.round(vr.width),
          height: Math.round(vr.height),
        };
      }
    } catch {
      virtualScreen = null;
    }
  }

  const physical = primary
    ? { width: primary.width, height: primary.height }
    : virtualScreen
      ? { width: virtualScreen.width, height: virtualScreen.height }
      : null;

  const resolvedVirtual =
    virtualScreen ??
    (primary
      ? { x: primary.x, y: primary.y, width: primary.width, height: primary.height }
      : null);

  const limit = Math.max(1, Math.floor(maxLongEdge));
  let screenshotInfo = null;

  if (
    screenshot &&
    Number.isFinite(screenshot.width) &&
    screenshot.width > 0 &&
    Number.isFinite(screenshot.height) &&
    screenshot.height > 0
  ) {
    const src =
      screenshot.sourceRect ??
      region ??
      (physical
        ? { x: primary?.x ?? 0, y: primary?.y ?? 0, width: physical.width, height: physical.height }
        : null) ??
      resolvedVirtual;
    const srcW =
      src && Number.isFinite(src.width) && src.width > 0
        ? Math.round(src.width)
        : Math.round(screenshot.width);
    const srcH =
      src && Number.isFinite(src.height) && src.height > 0
        ? Math.round(src.height)
        : Math.round(screenshot.height);
    const srcX = src && Number.isFinite(src.x) ? Math.round(src.x) : 0;
    const srcY = src && Number.isFinite(src.y) ? Math.round(src.y) : 0;
    const scaleX =
      Number.isFinite(screenshot.scaleX) && screenshot.scaleX > 0
        ? screenshot.scaleX
        : screenshot.width / srcW;
    const scaleY =
      Number.isFinite(screenshot.scaleY) && screenshot.scaleY > 0
        ? screenshot.scaleY
        : screenshot.height / srcH;
    screenshotInfo = {
      sourceRect: { x: srcX, y: srcY, width: srcW, height: srcH },
      width: Math.round(screenshot.width),
      height: Math.round(screenshot.height),
      scaleX,
      scaleY,
      scale: Math.min(scaleX, scaleY),
    };
  } else {
    const fallbackRect =
      region &&
      Number.isFinite(region.width) &&
      region.width > 0 &&
      Number.isFinite(region.height) &&
      region.height > 0
        ? {
            x: Math.round(Number.isFinite(region.x) ? region.x : 0),
            y: Math.round(Number.isFinite(region.y) ? region.y : 0),
            width: Math.round(region.width),
            height: Math.round(region.height),
          }
        : physical
          ? {
              x: primary?.x ?? 0,
              y: primary?.y ?? 0,
              width: physical.width,
              height: physical.height,
            }
          : resolvedVirtual;

    if (fallbackRect) {
      const ds = computeDownsampledSize(fallbackRect.width, fallbackRect.height, limit);
      if (ds) {
        screenshotInfo = {
          sourceRect: fallbackRect,
          width: ds.width,
          height: ds.height,
          scaleX: ds.scaleX,
          scaleY: ds.scaleY,
          scale: ds.scale,
        };
      }
    }
  }

  return {
    physical,
    virtualScreen: resolvedVirtual,
    screenshotMaxLongEdge: limit,
    screenshot: screenshotInfo,
  };
}

/**
 * 将 top-down 32bpp BGRA 像素缓冲区按最长边上限等比降采样（盒式平均）。
 * 未超出上限时直接原样返回，避免无谓拷贝。
 */
export function downsampleBgra(width, height, bgra, maxLongEdge = MAX_LONG_EDGE) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0) {
    throw new Error(`非法图像尺寸: ${w}x${h}`);
  }
  if (!Buffer.isBuffer(bgra) || bgra.length < w * h * 4) {
    throw new Error('BGRA 缓冲区长度不足');
  }
  const limit = Math.max(1, Math.floor(maxLongEdge));
  const longEdge = Math.max(w, h);
  if (longEdge <= limit) {
    return { width: w, height: h, bgra };
  }

  let dstW;
  let dstH;
  if (w >= h) {
    dstW = limit;
    dstH = Math.max(1, Math.round((h * limit) / w));
  } else {
    dstH = limit;
    dstW = Math.max(1, Math.round((w * limit) / h));
  }

  const out = Buffer.allocUnsafe(dstW * dstH * 4);
  const xStarts = new Int32Array(dstW);
  const xEnds = new Int32Array(dstW);
  for (let dx = 0; dx < dstW; dx++) {
    const x0 = Math.floor((dx * w) / dstW);
    let x1 = Math.floor(((dx + 1) * w) / dstW);
    if (x1 <= x0) x1 = Math.min(w, x0 + 1);
    xStarts[dx] = x0;
    xEnds[dx] = x1;
  }

  for (let dy = 0; dy < dstH; dy++) {
    const y0 = Math.floor((dy * h) / dstH);
    let y1 = Math.floor(((dy + 1) * h) / dstH);
    if (y1 <= y0) y1 = Math.min(h, y0 + 1);
    const rowCount = y1 - y0;
    const dstRowOffset = dy * dstW * 4;

    for (let dx = 0; dx < dstW; dx++) {
      const x0 = xStarts[dx];
      const x1 = xEnds[dx];
      const count = rowCount * (x1 - x0);
      let sumB = 0;
      let sumG = 0;
      let sumR = 0;

      for (let sy = y0; sy < y1; sy++) {
        let s = (sy * w + x0) * 4;
        for (let sx = x0; sx < x1; sx++) {
          sumB += bgra[s];
          sumG += bgra[s + 1];
          sumR += bgra[s + 2];
          s += 4;
        }
      }

      const d = dstRowOffset + dx * 4;
      out[d] = Math.round(sumB / count);
      out[d + 1] = Math.round(sumG / count);
      out[d + 2] = Math.round(sumR / count);
      out[d + 3] = 255;
    }
  }

  return { width: dstW, height: dstH, bgra: out };
}

/**
 * 将 top-down 32bpp BGRA 像素缓冲区编码为标准 24bpp RGB PNG Buffer（纯内存，不落盘）。
 */
export function encodePngFromBgra(width, height, bgra) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0) {
    throw new Error(`非法图像尺寸: ${w}x${h}`);
  }
  if (!Buffer.isBuffer(bgra) || bgra.length < w * h * 4) {
    throw new Error('BGRA 缓冲区长度不足');
  }

  // IHDR: 13 字节（8-bit Truecolor RGB）
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  // 逐行构造带 Sub 滤波（filter=1）的 RGB 扫描线，显著提升桌面 UI 压缩率与速度
  const stride = 1 + w * 3;
  const raw = Buffer.allocUnsafe(stride * h);
  for (let row = 0; row < h; row++) {
    const srcRowOffset = row * w * 4;
    const dstRowOffset = row * stride;
    raw[dstRowOffset] = 1; // Filter type 1: Sub
    let prevR = 0;
    let prevG = 0;
    let prevB = 0;
    let d = dstRowOffset + 1;
    for (let col = 0; col < w; col++) {
      const s = srcRowOffset + col * 4;
      const b = bgra[s];
      const g = bgra[s + 1];
      const r = bgra[s + 2];
      raw[d] = (r - prevR) & 0xff;
      raw[d + 1] = (g - prevG) & 0xff;
      raw[d + 2] = (b - prevB) & 0xff;
      prevR = r;
      prevG = g;
      prevB = b;
      d += 3;
    }
  }

  const compressed = deflateSync(raw, { level: 6 });

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([PNG_SIGNATURE, ihdrChunk, idatChunk, iendChunk]);
}

/**
 * 生成指定尺寸的纯色 32bpp BGRA 缓冲区（用于敏感窗口整图打码，绝不读取原像素、不落盘）。
 */
export function fillSolidBgra(width, height, color = DEFAULT_MASK_COLOR) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0) {
    throw new Error(`非法图像尺寸: ${w}x${h}`);
  }
  const r = (color?.r ?? DEFAULT_MASK_COLOR.r) & 0xff;
  const g = (color?.g ?? DEFAULT_MASK_COLOR.g) & 0xff;
  const b = (color?.b ?? DEFAULT_MASK_COLOR.b) & 0xff;
  const pixel = Buffer.from([b, g, r, 255]);
  const out = Buffer.allocUnsafe(w * h * 4);
  out.fill(pixel);
  return out;
}

/**
 * 对 top-down 32bpp BGRA 像素缓冲区中的指定矩形区域（图像相对坐标）做纯色像素覆盖。
 * 不修改原缓冲区；若所有矩形均无有效交集则直接返回原缓冲区。
 */
export function maskBgraRects(width, height, bgra, rects = [], color = DEFAULT_MASK_COLOR) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0) {
    throw new Error(`非法图像尺寸: ${w}x${h}`);
  }
  if (!Buffer.isBuffer(bgra) || bgra.length < w * h * 4) {
    throw new Error('BGRA 缓冲区长度不足');
  }

  const clipped = [];
  for (const rect of Array.isArray(rects) ? rects : []) {
    if (!rect || typeof rect !== 'object') continue;
    const rx = Number(rect.x);
    const ry = Number(rect.y);
    const rw = Number(rect.width);
    const rh = Number(rect.height);
    if (
      !Number.isFinite(rx) ||
      !Number.isFinite(ry) ||
      !Number.isFinite(rw) ||
      !Number.isFinite(rh) ||
      rw <= 0 ||
      rh <= 0
    ) {
      continue;
    }
    const x0 = Math.max(0, Math.min(w, Math.floor(rx)));
    const y0 = Math.max(0, Math.min(h, Math.floor(ry)));
    const x1 = Math.max(0, Math.min(w, Math.ceil(rx + rw)));
    const y1 = Math.max(0, Math.min(h, Math.ceil(ry + rh)));
    if (x1 > x0 && y1 > y0) {
      clipped.push({ x0, y0, x1, y1 });
    }
  }

  if (clipped.length === 0) {
    return bgra;
  }

  const r = (color?.r ?? DEFAULT_MASK_COLOR.r) & 0xff;
  const g = (color?.g ?? DEFAULT_MASK_COLOR.g) & 0xff;
  const b = (color?.b ?? DEFAULT_MASK_COLOR.b) & 0xff;
  const pixel = Buffer.from([b, g, r, 255]);
  const out = Buffer.from(bgra.subarray(0, w * h * 4));
  const rowBytes = w * 4;

  for (const { x0, y0, x1, y1 } of clipped) {
    for (let py = y0; py < y1; py++) {
      const start = py * rowBytes + x0 * 4;
      const end = py * rowBytes + x1 * 4;
      out.fill(pixel, start, end);
    }
  }

  return out;
}

/**
 * 创建截图器。截图全程驻留内存，按需在像素层打码并降采样（最长边上限 1280）后编码为 PNG base64，严禁落盘。
 */
export function createCapturer({ native = null, maxLongEdge = MAX_LONG_EDGE } = {}) {
  let resolvedNative = native;
  const getNative = () => {
    if (!resolvedNative) {
      resolvedNative = createNative();
    }
    return resolvedNative;
  };

  return {
    maxLongEdge,
    captureRegion(region, options = {}) {
      if (!region || typeof region !== 'object') {
        throw new Error('缺少有效的截图区域 region');
      }
      const x = Math.round(region.x);
      const y = Math.round(region.y);
      const width = Math.round(region.width);
      const height = Math.round(region.height);
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0 ||
        width > MAX_CAPTURE_DIM ||
        height > MAX_CAPTURE_DIM
      ) {
        throw new Error(`非法截图区域: ${JSON.stringify(region)}`);
      }
      const maskAll = Boolean(options?.maskAll);
      const maskColor = options?.maskColor ?? DEFAULT_MASK_COLOR;
      const raw = getNative().captureBitmapBGRA({ x, y, width, height });

      let scaled;
      if (maskAll) {
        const rawW = Math.floor(raw.width);
        const rawH = Math.floor(raw.height);
        if (rawW <= 0 || rawH <= 0) {
          throw new Error(`非法图像尺寸: ${rawW}x${rawH}`);
        }
        const limit = Math.max(1, Math.floor(maxLongEdge));
        let dstW = rawW;
        let dstH = rawH;
        if (Math.max(rawW, rawH) > limit) {
          if (rawW >= rawH) {
            dstW = limit;
            dstH = Math.max(1, Math.round((rawH * limit) / rawW));
          } else {
            dstH = limit;
            dstW = Math.max(1, Math.round((rawW * limit) / rawH));
          }
        }
        scaled = {
          width: dstW,
          height: dstH,
          bgra: fillSolidBgra(dstW, dstH, maskColor),
        };
      } else {
        let bgra = raw.bgra;
        const rawMaskRects = Array.isArray(options?.maskRects) ? options.maskRects : [];
        if (rawMaskRects.length > 0) {
          const scaleX = raw.width / width;
          const scaleY = raw.height / height;
          const relativeRects = rawMaskRects
            .filter((r) => r && typeof r === 'object')
            .map((r) => ({
              x: (r.x - x) * scaleX,
              y: (r.y - y) * scaleY,
              width: r.width * scaleX,
              height: r.height * scaleY,
            }));
          bgra = maskBgraRects(raw.width, raw.height, bgra, relativeRects, maskColor);
        }
        scaled = downsampleBgra(raw.width, raw.height, bgra, maxLongEdge);
      }

      const pngBuf = encodePngFromBgra(scaled.width, scaled.height, scaled.bgra);
      const scaleX = scaled.width / width;
      const scaleY = scaled.height / height;
      return {
        format: 'png',
        data: pngBuf.toString('base64'),
        width: scaled.width,
        height: scaled.height,
        sourceRect: { x, y, width, height },
        scaleX,
        scaleY,
        scale: Math.min(scaleX, scaleY),
      };
    },
  };
}
