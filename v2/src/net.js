// 抓取层：node:https + 手动解压 + ETag 条件请求
//
// 为什么不用内置 fetch（undici）：实测抓一个 243KB 页面，undici 会让 RSS
// 从 46.5MB 抬到 67MB（+20MB），而 node:https 只涨 7MB。对一个以「省资源」
// 为第一目标的项目，这 13MB 不值得为语法糖付。
//
// 代价是要自己处理四件事，都写在下面了：重定向、压缩、超时、体积上限。

import http from "node:http"
import https from "node:https"
import zlib from "node:zlib"

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"

const MAX_BYTES = 12 * 1024 * 1024
const MAX_REDIRECTS = 5
const CACHE_MAX = 24
const CACHE_BYTES = 8 * 1024 * 1024

const cache = new Map()

function cacheGet(url) {
  const hit = cache.get(url)
  if (!hit) return null
  cache.delete(url)
  cache.set(url, hit)
  return hit
}

function cacheSet(url, entry) {
  cache.set(url, entry)
  let total = 0
  for (const e of cache.values()) total += e.html ? e.html.length : 0
  while (cache.size > CACHE_MAX || (total > CACHE_BYTES && cache.size > 1)) {
    const oldest = cache.keys().next().value
    const gone = cache.get(oldest)
    cache.delete(oldest)
    total -= gone?.html?.length || 0
  }
}

export function cacheStats() {
  return { entries: cache.size }
}

/** 从 Content-Type 或 <meta charset> 里嗅探编码 */
export function sniffCharset(buf, contentType) {
  let cs = ""
  if (contentType) {
    const m = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)
    if (m) cs = m[1]
  }
  if (!cs) {
    const head = buf.subarray(0, 4096).toString("latin1")
    let m = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)
    if (!m) m = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)/i.exec(head)
    if (m) cs = m[1]
  }
  const low = (cs || "utf-8").toLowerCase()
  if (low === "gb2312" || low === "gbk" || low === "gb18030") return "gb18030"
  if (low === "utf8") return "utf-8"
  return low
}

export function decodeBody(buf, contentType) {
  const cs = sniffCharset(buf, contentType)
  try {
    return new TextDecoder(cs, { fatal: false }).decode(buf)
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(buf)
  }
}

export function normalizeUrl(input, base) {
  let s = String(input || "").trim()
  if (!s) return ""
  if (/^https?:\/\//i.test(s)) return s
  if (/^[\w-]+:\/\//.test(s)) return s
  if (/^[^\s/]+\.[^\s/]{2,}([/:?#]|$)/.test(s)) return "https://" + s
  if (base) {
    try {
      return new URL(s, base).href
    } catch {}
  }
  return "https://cn.bing.com/search?q=" + encodeURIComponent(s)
}

function looksLikeHtml(buf, contentType) {
  if (/html|xml|text\/plain/i.test(contentType || "")) return true
  const head = buf.subarray(0, 512).toString("latin1").trimStart().toLowerCase()
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.includes("<head")
}

function decompress(buf, encoding) {
  const enc = String(encoding || "").toLowerCase().trim()
  try {
    if (enc === "gzip" || enc === "x-gzip") return zlib.gunzipSync(buf)
    if (enc === "deflate") return zlib.inflateSync(buf)
    if (enc === "br") return zlib.brotliDecompressSync(buf)
  } catch {
    return buf
  }
  return buf
}

function rawGet(url, timeout, extraHeaders, req_ = {}) {
  return new Promise((resolve, reject) => {
    let u
    try {
      u = new URL(url)
    } catch {
      reject(new Error("地址无效"))
      return
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      reject(new Error(`不支持的协议：${u.protocol}`))
      return
    }
    const mod = u.protocol === "http:" ? http : https
    const method = (req_.method || "GET").toUpperCase()
    const body = req_.body
    const headers = {
      "user-agent": UA,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      "accept-encoding": "gzip, deflate, br",
      ...extraHeaders,
    }
    if (body) {
      headers["content-type"] = "application/x-www-form-urlencoded"
      headers["content-length"] = Buffer.byteLength(body)
    }
    const req = mod.request(u, { method, headers }, (res) => {
      const chunks = []
      let total = 0
      let tooBig = false
      res.on("data", (c) => {
        if (tooBig) return
        total += c.length
        if (total > MAX_BYTES) {
          tooBig = true
          chunks.length = 0
          res.destroy()
          req.destroy()
          reject(new Error("响应超过 12MB 上限"))
          return
        }
        chunks.push(c)
      })
      res.on("end", () => {
        if (tooBig) return
        resolve({ status: res.statusCode || 0, headers: res.headers, buf: Buffer.concat(chunks) })
      })
      res.on("error", reject)
    })
    req.on("error", (e) => {
      if (e?.code === "ETIMEDOUT" || e?.code === "ECONNRESET") reject(new Error(`请求超时（${Math.round(timeout / 1000)}s）`))
      else reject(e)
    })
    req.setTimeout(timeout, () => {
      const e = new Error("timeout")
      e.code = "ETIMEDOUT"
      req.destroy(e)
    })
    if (body) req.write(body)
    req.end()
  })
}

async function getWithRedirects(url, timeout, extraHeaders, reqOpts = {}, jar = null) {
  let cur = url
  let opts = reqOpts
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const headers = { ...extraHeaders }
    if (jar) {
      const c = jar.header(cur)
      if (c) headers.cookie = c
    }
    const r = await rawGet(cur, timeout, headers, opts)
    // 每一跳都可能种 Cookie（登录、会话、跳转埋点），必须在跳转前收下
    if (jar && r.headers["set-cookie"]) jar.setFromResponse(r.headers["set-cookie"], cur)
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      const next = new URL(r.headers.location, cur).href
      if (next === cur) break
      cur = next
      // 303 或 301/302 的 POST 按浏览器习惯降级为 GET
      if (r.status === 303 || (opts.method && opts.method !== "GET")) opts = { method: "GET" }
      // 跨域重定向时不能再带条件请求头（会让源站困惑），但保留也无害
      continue
    }
    return { ...r, finalUrl: cur }
  }
  throw new Error("重定向次数过多")
}

/**
 * @returns {{url:string, html:string, contentType:string, status:number,
 *            fromCache:boolean, revalidated:boolean, bytes:number, elapsed:number,
 *            etag:string, lastModified:string}}
 */
export async function fetchPage(url, { timeout = 15000, force = false, method = "GET", body = "", jar = null } = {}) {
  const t0 = performance.now()
  const isPost = method !== "GET"
  const prev = isPost || force ? null : cacheGet(url)
  const cond = {}
  if (prev?.etag) cond["if-none-match"] = prev.etag
  if (prev?.lastModified) cond["if-modified-since"] = prev.lastModified

  const r = await getWithRedirects(url, timeout, cond, isPost ? { method, body } : {}, jar)
  const finalUrl = r.finalUrl || url

  if (r.status === 304 && prev) {
    cacheSet(url, prev)
    if (finalUrl !== url) cacheSet(finalUrl, prev)
    return { ...prev, fromCache: true, revalidated: true, status: 304, elapsed: performance.now() - t0 }
  }
  if (r.status < 200 || r.status >= 300) {
    const err = new Error(`HTTP ${r.status}`)
    err.status = r.status
    // 错误页也可能 gzip/GBK：先解压再解码，否则报错里只有乱码
    const rawErr = decompress(r.buf, r.headers["content-encoding"])
    try {
      err.body = decodeBody(rawErr.subarray(0, 4000), String(r.headers["content-type"] || "")).slice(0, 400)
    } catch {
      err.body = ""
    }
    throw err
  }

  const contentType = String(r.headers["content-type"] || "")
  const raw = decompress(r.buf, r.headers["content-encoding"])
  if (!looksLikeHtml(raw, contentType) && !/text\//i.test(contentType)) {
    const err = new Error(`不是网页：${contentType || "未知类型"}`)
    err.status = r.status
    throw err
  }

  const entry = {
    url: finalUrl,
    html: decodeBody(raw, contentType),
    contentType,
    status: r.status,
    etag: String(r.headers.etag || ""),
    lastModified: String(r.headers["last-modified"] || ""),
    bytes: raw.byteLength,
  }
  if (!isPost) {
    cacheSet(url, entry)
    if (finalUrl !== url) cacheSet(finalUrl, entry)
  }
  return { ...entry, fromCache: false, revalidated: false, elapsed: performance.now() - t0 }
}

/**
 * 二进制抓取（图片用）：同一条 Cookie/重定向链路，但不过 HTML 类型检查。
 * @returns {{buf:Buffer, contentType:string, url:string}}
 */
export async function fetchBinary(url, { timeout = 12000, maxBytes = 2 * 1024 * 1024, jar = null, referer = "" } = {}) {
  const extra = referer ? { referer } : {}
  const r = await getWithRedirects(url, timeout, extra, {}, jar)
  if (r.status < 200 || r.status >= 300) {
    const err = new Error(`HTTP ${r.status}`)
    err.status = r.status
    throw err
  }
  const raw = decompress(r.buf, r.headers["content-encoding"])
  if (raw.byteLength > maxBytes) {
    const err = new Error(`图片超过 ${(maxBytes / 1048576).toFixed(1)}MB`)
    err.code = "TOO_BIG"
    throw err
  }
  return {
    buf: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength),
    contentType: String(r.headers["content-type"] || ""),
    url: r.finalUrl || url,
  }
}