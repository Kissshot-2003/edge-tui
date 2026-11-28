// Cookie jar：让「登录一次，之后都能读」这件事成立
//
// 浏览器把 Cookie 当成安全边界（HttpOnly 不给 JS 看）；我们不是浏览器，
// 是一个**终端客户端** —— HttpOnly 的会话 Cookie 恰恰是我们要发给服务端的东西，
// 所以这里照收照发。
//
// 实现只覆盖 RFC 6265 里真正会影响登录的那几条：
//   Domain 匹配（host-only / 子域）、Path 前缀、Secure、过期、Max-Age。
// 故意**不做** Public Suffix List：那需要一份几十 KB 的域名表，
// 而这里最坏情况只是接受一个本该拒绝的域 Cookie，代价可控。

import fs from "node:fs"
import path from "node:path"
import { dataDir } from "./store.js"

const MAX_COOKIES = 3000
const SAVE_DEBOUNCE = 800

function now() {
  return Date.now()
}

function pathMatch(reqPath, cookiePath) {
  if (cookiePath === "/") return true
  if (reqPath === cookiePath) return true
  if (!reqPath.startsWith(cookiePath)) return false
  return cookiePath.endsWith("/") || reqPath[cookiePath.length] === "/"
}

function domainMatch(host, c) {
  if (c.hostOnly) return host === c.domain
  return host === c.domain || host.endsWith("." + c.domain)
}

function defaultPath(reqPath) {
  if (!reqPath || reqPath[0] !== "/") return "/"
  const i = reqPath.lastIndexOf("/")
  return i <= 0 ? "/" : reqPath.slice(0, i)
}

/**
 * 解析一条 Set-Cookie。返回 null 表示这条不能用。
 * @param {string} line
 * @param {string} requestUrl
 */
export function parseSetCookie(line, requestUrl) {
  if (!line || typeof line !== "string") return null
  let u
  try {
    u = new URL(requestUrl)
  } catch {
    return null
  }
  const parts = line.split(";")
  const first = parts.shift()
  if (!first) return null
  const eq = first.indexOf("=")
  if (eq <= 0) return null
  const name = first.slice(0, eq).trim()
  const value = first.slice(eq + 1).trim()
  if (!name) return null

  const host = u.hostname.toLowerCase()
  let domain = host
  let hostOnly = true
  let cpath = defaultPath(u.pathname)
  let expires = Infinity
  let secure = false
  let httpOnly = false
  let sameSite = ""

  for (const raw of parts) {
    const seg = raw.trim()
    if (!seg) continue
    const i = seg.indexOf("=")
    const key = (i < 0 ? seg : seg.slice(0, i)).trim().toLowerCase()
    const val = i < 0 ? "" : seg.slice(i + 1).trim()
    if (key === "domain" && val) {
      const d = val.replace(/^\./, "").toLowerCase()
      if (!d) continue
      // 只接受自己或父域；其它一律拒绝（防伪造）
      if (host === d || host.endsWith("." + d)) {
        domain = d
        hostOnly = false
      } else {
        return null
      }
    } else if (key === "path") {
      if (val.startsWith("/")) cpath = val
    } else if (key === "expires") {
      const t = Date.parse(val)
      if (Number.isFinite(t)) expires = t
    } else if (key === "max-age") {
      const n = Number(val)
      if (Number.isFinite(n)) expires = n <= 0 ? 0 : now() + n * 1000
    } else if (key === "secure") {
      secure = true
    } else if (key === "httponly") {
      httpOnly = true
    } else if (key === "samesite") {
      sameSite = val.toLowerCase()
    }
  }

  return { name, value, domain, path: cpath, expires, secure, httpOnly, sameSite, hostOnly, created: now() }
}

export function createJar({ file } = {}) {
  const cookies = new Map()
  const storeFile = file === null ? null : file || path.join(dataDir(), "cookies.json")
  let timer = null
  let dirty = false

  const keyOf = (c) => `${c.domain}\n${c.path}\n${c.name}`

  function purgeExpired() {
    const t = now()
    for (const [k, c] of cookies) if (c.expires !== Infinity && c.expires <= t) cookies.delete(k)
  }

  function set(c) {
    if (!c) return
    const t = now()
    if (c.expires !== Infinity && c.expires <= t) {
      cookies.delete(keyOf(c))
      return
    }
    cookies.set(keyOf(c), c)
    while (cookies.size > MAX_COOKIES) cookies.delete(cookies.keys().next().value)
    dirty = true
    scheduleSave()
  }

  function scheduleSave() {
    if (!storeFile || timer) return
    timer = setTimeout(() => {
      timer = null
      save()
    }, SAVE_DEBOUNCE)
    timer.unref?.()
  }

  /** 从响应头写入（支持数组或多条换行拼接） */
  function setFromResponse(setCookie, requestUrl) {
    if (!setCookie) return 0
    const list = Array.isArray(setCookie) ? setCookie : String(setCookie).split(/,(?=[^;,]+=)/)
    let n = 0
    for (const line of list) {
      const c = parseSetCookie(line, requestUrl)
      if (c) {
        set(c)
        n++
      }
    }
    return n
  }

  function matching(url) {
    let u
    try {
      u = new URL(url)
    } catch {
      return []
    }
    const host = u.hostname.toLowerCase()
    const p = u.pathname || "/"
    const https = u.protocol === "https:"
    const t = now()
    const out = []
    for (const c of cookies.values()) {
      if (c.expires !== Infinity && c.expires <= t) continue
      if (c.secure && !https) continue
      if (!domainMatch(host, c)) continue
      if (!pathMatch(p, c.path)) continue
      out.push(c)
    }
    out.sort((a, b) => b.path.length - a.path.length || a.created - b.created)
    return out
  }

  /** 发给服务端的 Cookie 头；没有则返回 "" */
  function header(url) {
    const list = matching(url)
    if (!list.length) return ""
    return list.map((c) => `${c.name}=${c.value}`).join("; ")
  }

  function all() {
    purgeExpired()
    return [...cookies.values()]
  }

  /** 浏览器端（Edge）回传的 Cookie：只补新增/更新的，不覆盖我们自己的 */
  function mergeBrowser(list, url) {
    if (!Array.isArray(list)) return 0
    let n = 0
    for (const b of list) {
      if (!b || !b.name) continue
      const c = {
        name: b.name,
        value: b.value ?? "",
        domain: String(b.domain || "").replace(/^\./, "").toLowerCase(),
        path: b.path || "/",
        expires: b.session ? Infinity : Math.round((b.expires || 0) * 1000) || Infinity,
        secure: !!b.secure,
        httpOnly: !!b.httpOnly,
        sameSite: (b.sameSite || "").toLowerCase(),
        hostOnly: !String(b.domain || "").startsWith("."),
        created: now(),
      }
      if (!c.domain) {
        try {
          c.domain = new URL(url).hostname.toLowerCase()
        } catch {
          continue
        }
      }
      set(c)
      n++
    }
    return n
  }

  /** 给 Edge 用的 CDP Network.setCookies 载荷（不带我们的 created/hostOnly） */
  function toBrowserCookies(url) {
    return matching(url).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.hostOnly ? c.domain : "." + c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite === "strict" ? "Strict" : c.sameSite === "lax" ? "Lax" : c.sameSite === "none" ? "None" : undefined,
      expires: c.expires === Infinity ? -1 : Math.floor(c.expires / 1000),
    }))
  }

  function clear() {
    cookies.clear()
    dirty = true
    scheduleSave()
  }

  function save() {
    if (!storeFile || !dirty) return false
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    dirty = false
    try {
      fs.mkdirSync(path.dirname(storeFile), { recursive: true })
      const list = all().map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires === Infinity ? 0 : c.expires,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        hostOnly: c.hostOnly,
        created: c.created,
      }))
      const tmp = storeFile + ".tmp"
      fs.writeFileSync(tmp, JSON.stringify(list), { encoding: "utf8", mode: 0o600 })
      fs.renameSync(tmp, storeFile)
      return true
    } catch {
      return false
    }
  }

  function load() {
    if (!storeFile) return 0
    try {
      const raw = JSON.parse(fs.readFileSync(storeFile, "utf8"))
      if (!Array.isArray(raw)) return 0
      const t = now()
      let n = 0
      for (const c of raw) {
        if (!c || !c.name || !c.domain) continue
        if (c.expires && c.expires <= t) continue
        cookies.set(keyOf(c), {
          ...c,
          path: c.path || "/",
          expires: c.expires || Infinity,
          created: c.created || t,
        })
        n++
      }
      return n
    } catch {
      return 0
    }
  }

  return { set, setFromResponse, header, matching, all, mergeBrowser, toBrowserCookies, clear, save, load, get size() { return cookies.size } }
}
