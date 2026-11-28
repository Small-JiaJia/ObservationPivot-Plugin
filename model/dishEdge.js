/**
 * 料理图底色采样（纯 Node，不解码整个图像）。
 *
 * 观测枢的料理图统一是 123×128 的 PNG，**四角透明、四条边是图片自己的背景色**
 * （芙宁娜的深蓝、丝柯克的灰）。放进圆角方框后容器底色会从圆角漏出来，
 * 看着像「缺了一块」。把边缘色采样出来当容器底色，圆角就无缝了，图案一点不裁。
 *
 * 为了不为这一个需求引入 sharp/jimp 这种重依赖，这里写了个最小的 PNG 解码：
 * 走 zlib 解压 + 反滤波，只取需要的像素。PNG 本身是逐行滤波的，
 * 所以还是得完整解一遍，但代码量很小。
 */

import zlib from 'node:zlib'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const cache = new Map()

/** 解 PNG（支持 8bit RGB/RGBA/调色板，够用）→ { w, h, data: Uint8Array RGBA } */
function decodePng (buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) return null
  let p = 8
  let w = 0, h = 0, bitDepth = 8, colorType = 6, palette = null, trns = null
  const idat = []
  while (p < buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('ascii', p + 4, p + 8)
    const body = buf.subarray(p + 8, p + 8 + len)
    if (type === 'IHDR') {
      w = body.readUInt32BE(0)
      h = body.readUInt32BE(4)
      bitDepth = body[8]
      colorType = body[9]
    } else if (type === 'PLTE') {
      palette = Buffer.from(body)
    } else if (type === 'tRNS') {
      trns = Buffer.from(body)
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(body))
    } else if (type === 'IEND') break
    p += 12 + len
  }
  if (!w || !h || bitDepth !== 8) return null
  const raw = zlib.inflateSync(Buffer.concat(idat))

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  if (!channels) return null
  const stride = w * channels
  const out = new Uint8Array(w * h * 4)
  let prev = new Uint8Array(stride)
  let off = 0
  for (let y = 0; y < h; y++) {
    const filter = raw[off++]
    const line = raw.subarray(off, off + stride)
    off += stride
    const cur = new Uint8Array(stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      const v = line[x]
      let val
      switch (filter) {
        case 0: val = v; break
        case 1: val = v + a; break
        case 2: val = v + b; break
        case 3: val = v + ((a + b) >> 1); break
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
          val = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default: val = v
      }
      cur[x] = val & 0xff
    }
    prev = cur
    for (let x = 0; x < w; x++) {
      const si = x * channels
      const di = (y * w + x) * 4
      if (colorType === 3 && palette) {
        const pi = cur[si] * 3
        out[di] = palette[pi]; out[di + 1] = palette[pi + 1]; out[di + 2] = palette[pi + 2]
        out[di + 3] = trns && cur[si] < trns.length ? (trns[cur[si]] ?? 255) : 255
      } else if (colorType === 0) {
        out[di] = out[di + 1] = out[di + 2] = cur[si]; out[di + 3] = 255
      } else if (colorType === 4) {
        out[di] = out[di + 1] = out[di + 2] = cur[si]; out[di + 3] = cur[si + 1]
      } else {
        out[di] = cur[si]; out[di + 1] = cur[si + 1]; out[di + 2] = cur[si + 2]
        out[di + 3] = channels === 4 ? cur[si + 3] : 255
      }
    }
  }
  return { w, h, data: out }
}

/**
 * 采样图片四条边的平均色（跳过透明像素）。
 * @param {Buffer} buf PNG 内容
 * @returns {string} "rgb(r, g, b)"，失败返回 ''
 */
export function edgeColor (buf) {
  try {
    const img = decodePng(buf)
    if (!img) return ''
    const { w, h, data } = img
    const px = (x, y) => {
      const i = (y * w + x) * 4
      return [data[i], data[i + 1], data[i + 2], data[i + 3]]
    }
    const pts = []
    for (let x = 0; x < w; x += 3) { pts.push(px(x, 1)); pts.push(px(x, h - 2)) }
    for (let y = 0; y < h; y += 3) { pts.push(px(1, y)); pts.push(px(w - 2, y)) }
    const ok = pts.filter(([, , , a]) => a > 200)
    if (!ok.length) return ''
    const sum = ok.reduce((acc, [r, g, b]) => [acc[0] + r, acc[1] + g, acc[2] + b], [0, 0, 0])
    const n = ok.length
    return `rgb(${Math.round(sum[0] / n)}, ${Math.round(sum[1] / n)}, ${Math.round(sum[2] / n)})`
  } catch {
    return ''
  }
}

/**
 * 取一个网络图片的底部边缘色，带缓存。图片下载失败返回 ''（模板用默认底）。
 * @param {string} url
 */
export async function dishBgColor (url) {
  if (!url) return ''
  if (cache.has(url)) return cache.get(url)
  let color = ''
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) })
    if (r.ok) color = edgeColor(Buffer.from(await r.arrayBuffer()))
  } catch {
    color = ''
  }
  cache.set(url, color)
  return color
}

/** 本地文件版（测试/调试用） */
export function dishBgColorLocal (file) {
  try {
    return edgeColor(fs.readFileSync(file))
  } catch {
    return ''
  }
}
