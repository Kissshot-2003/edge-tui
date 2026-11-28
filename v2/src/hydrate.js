// 图片水合：把页面里的 media 块变成可渲染的字符画/二维码网格
//
// 这一层和 UI 无关：给一批 media（src/alt），回一个 Map(src → cells)。
// 失败也写进 Map（值为 null），这样上层不会对同一张图反复重试。

import { fetchBinary } from "./net.js"
import { decodePng } from "./png.js"
import { renderArt } from "./image.js"
import { qrFromRgba, qrToCells, isQrCandidate } from "./qr.js"

/**
 * @param {Array<{src:string, alt?:string, w?:number, h?:number}>} media
 * @param {{pageUrl:string, jar?:object, maxCols?:number, maxRows?:number,
 *          concurrency?:number, limit?:number, maxBytes?:number,
 *          cache?:Map, onProgress?:(done:number,total:number)=>void}} opts
 * @returns {Promise<Map<string, object|null>>}
 */
export async function hydrateMedia(media, opts = {}) {
  const {
    pageUrl = "",
    jar = null,
    maxCols = 72,
    maxRows = 22,
    concurrency = 4,
    limit = 12,
    maxBytes = 2 * 1024 * 1024,
    cache = new Map(),
    onProgress = null,
  } = opts

  const uniq = []
  for (const m of media || []) {
    if (m && m.src && !uniq.some((x) => x.src === m.src)) uniq.push(m)
  }
  const todo = uniq.filter((m) => !cache.has(m.src)).slice(0, limit)
  const total = todo.length
  if (!total) return cache

  let done = 0
  const tick = () => {
    if (onProgress) {
      try {
        onProgress(done, total)
      } catch {}
    }
  }
  tick()

  const worker = async () => {
    for (;;) {
      const m = todo.shift()
      if (!m) return
      try {
        const r = await fetchBinary(m.src, { jar, referer: pageUrl, maxBytes })
        const img = decodePng(r.buf)
        if (!img) {
          cache.set(m.src, null)
          continue
        }
        const qr = isQrCandidate(m.alt, img.width, img.height) ? qrFromRgba(img.data, img.width, img.height) : null
        cache.set(m.src, qr ? qrToCells(qr) : renderArt(img, { maxCols, maxRows }))
      } catch {
        cache.set(m.src, null)
      } finally {
        done++
        tick()
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker))
  // 缓存别无限膨胀：一张 72×22 的网格约 1600 个格子，留 24 张足够翻几页
  while (cache.size > 24) cache.delete(cache.keys().next().value)
  return cache
}

/** 从 blocks 里收集去重后的 media 列表 */
export function collectMedia(blocks) {
  const out = []
  for (const b of blocks || []) {
    if (b && b.media && b.media.src && !out.some((m) => m.src === b.media.src)) out.push(b.media)
  }
  return out
}
