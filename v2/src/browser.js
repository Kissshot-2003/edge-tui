// Edge 后端：只借它**执行 JavaScript** 的能力
//
// v1 让 Chromium 负责渲染、截图、点击、输入 —— 于是每个页面都要付一整只浏览器的钱。
// v2 只在一种情况下需要它：页面是 JS 空壳（不跑脚本就没有正文）。
// 这时让 Edge 把 DOM 跑成最终形态，取回 outerHTML，**后续解析/排版/渲染仍走 v2 自己
// 的管线**。对上游来说，它就是一个「会把 JS 跑完的 HTML 抓取器」。
//
// 因此这里只实现四件事：启动、开一个页面、等稳定、取 HTML + Cookie。
// 没有截图、没有输入注入、没有多标签 —— 那些 v2 自己做得更好。

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"

const LAUNCH_TIMEOUT = 20000
const RENDER_TIMEOUT = 20000
const IDLE_MS = 30000

export function findEdge() {
  if (process.env.EDGE_TUI_EDGE_PATH) {
    return fs.existsSync(process.env.EDGE_TUI_EDGE_PATH) ? process.env.EDGE_TUI_EDGE_PATH : null
  }
  const pf = process.env.ProgramFiles || "C:\\Program Files"
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"
  const local = process.env.LOCALAPPDATA || ""
  const candidates =
    process.platform === "win32"
      ? [
          path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
          local && path.join(local, "Microsoft", "Edge", "Application", "msedge.exe"),
        ].filter(Boolean)
      : [
          "/usr/bin/microsoft-edge",
          "/usr/bin/microsoft-edge-stable",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return null
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

class CDP {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.closed = false
    ws.addEventListener("message", (ev) => {
      let msg
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data))
      } catch {
        return
      }
      if (msg.id === undefined) return // 事件一律忽略：我们只轮询状态
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`${msg.error.message}${msg.error.data ? " · " + msg.error.data : ""}`))
      else p.resolve(msg.result)
    })
    ws.addEventListener("close", () => {
      this.closed = true
      for (const p of this.pending.values()) p.reject(new Error("CDP 连接已关闭"))
      this.pending.clear()
    })
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error("CDP 连接已关闭"))
    const id = ++this.seq
    const msg = { id, method, params }
    if (sessionId) msg.sessionId = sessionId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.ws.send(JSON.stringify(msg))
      } catch (e) {
        this.pending.delete(id)
        reject(e)
      }
    })
  }

  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

async function connect(url, timeout = 8000) {
  if (typeof WebSocket !== "function") throw new Error("当前 Node 没有全局 WebSocket（需要 Node ≥ 22）")
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("连接 CDP 超时")), timeout)
    ws.addEventListener("open", () => {
      clearTimeout(timer)
      resolve()
    })
    ws.addEventListener("error", (e) => {
      clearTimeout(timer)
      reject(new Error("连接 CDP 失败: " + (e?.message || "WebSocket error")))
    })
  })
  return new CDP(ws)
}

async function waitDevToolsPort(profileDir, proc, timeout = LAUNCH_TIMEOUT) {
  const file = path.join(profileDir, "DevToolsActivePort")
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (proc.exitCode !== null) throw new Error("Edge 启动后立即退出（可能被组策略禁用）")
    try {
      const txt = fs.readFileSync(file, "utf8").split("\n")
      const port = Number(txt[0])
      const wsPath = (txt[1] || "").trim()
      if (port && wsPath) return { port, wsPath }
    } catch {}
    await sleep(60)
  }
  throw new Error("等待 Edge 调试端口超时")
}

class Browser {
  constructor(edgePath) {
    this.edgePath = edgePath
    this.proc = null
    this.cdp = null
    this.profileDir = ""
    this.idleTimer = null
    this.launching = null
  }

  get running() {
    return !!this.proc && this.proc.exitCode === null && !!this.cdp
  }

  async ensure() {
    if (this.running) return
    if (this.launching) return this.launching
    this.launching = this._launch().finally(() => {
      this.launching = null
    })
    return this.launching
  }

  async _launch() {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-tui-v2-edge-"))
    this.profileDir = profileDir
    const args = [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-features=Translate,MediaRouter,OptimizationHints",
      "--renderer-process-limit=1",
      "--disable-site-isolation-trials",
      "--js-flags=--max-old-space-size=192",
      "--disable-dev-shm-usage",
      "--window-size=1280,1600",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--mute-audio",
      `--user-agent=${UA}`,
      "about:blank",
    ]
    const proc = spawn(this.edgePath, args, { stdio: "ignore", windowsHide: true })
    proc.on("exit", () => {
      if (this.proc === proc) {
        this.proc = null
        this.cdp?.close()
        this.cdp = null
      }
    })
    this.proc = proc
    const { port, wsPath } = await waitDevToolsPort(profileDir, proc)
    this.cdp = await connect(`ws://127.0.0.1:${port}${wsPath}`)
  }

  /** 打开一个临时页面把 JS 跑完，取回 DOM；随后关闭页面 */
  async render(url, { cookieList = [], timeout = RENDER_TIMEOUT } = {}) {
    await this.ensure()
    const cdp = this.cdp
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" })
    let sessionId
    try {
      const att = await cdp.send("Target.attachToTarget", { targetId, flatten: true })
      sessionId = att.sessionId
      await cdp.send("Page.enable", {}, sessionId)
      await cdp.send("Runtime.enable", {}, sessionId)
      await cdp.send("Network.enable", {}, sessionId)
      if (cookieList && cookieList.length) {
        await cdp.send("Network.setCookies", { cookies: cookieList }, sessionId)
      }
      const nav = await cdp.send("Page.navigate", { url }, sessionId)
      if (nav?.errorText) throw new Error(`Edge 导航失败：${nav.errorText}`)

      await this._waitStable(sessionId, timeout)

      const res = await cdp.send(
        "Runtime.evaluate",
        { expression: "document.documentElement.outerHTML", returnByValue: true, timeout },
        sessionId
      )
      const html = res?.result?.value || ""
      let finalUrl = url
      try {
        const l = await cdp.send("Runtime.evaluate", { expression: "location.href", returnByValue: true }, sessionId)
        if (l?.result?.value) finalUrl = l.result.value
      } catch {}
      let cookies = []
      try {
        const c = await cdp.send("Network.getCookies", { urls: [finalUrl] }, sessionId)
        cookies = c?.cookies || []
      } catch {}
      return { html, url: finalUrl, cookies }
    } finally {
      try {
        await cdp.send("Target.closeTarget", { targetId })
      } catch {}
      this._scheduleIdle()
    }
  }

  async _waitStable(sessionId, timeout) {
    const t0 = Date.now()
    const MIN_WAIT = 900
    let last = -1
    let stable = 0
    while (Date.now() - t0 < timeout) {
      const elapsed = Date.now() - t0
      let state
      try {
        const r = await this.cdp.send(
          "Runtime.evaluate",
          {
            expression:
              "({ready:document.readyState, len:(document.body?document.body.innerText.length:0), nodes:document.getElementsByTagName('*').length})",
            returnByValue: true,
          },
          sessionId
        )
        state = r?.result?.value
      } catch {
        state = null
      }
      if (state && state.ready === "complete" && elapsed >= MIN_WAIT) {
        // len 为 0 时不算「稳定」：SPA 的首帧本来就是空的，
        // 这时候提前返回会拿到一个空壳（juejin 就是这么被坑到的）。
        if (state.len > 0) {
          if (state.len === last) stable++
          else {
            stable = 0
            last = state.len
          }
          if (stable >= 2) return
        } else {
          stable = 0
          last = 0
          if (elapsed > 6000) return // 6 秒还是空的，别硬等
        }
      }
      await sleep(220)
    }
  }

  _scheduleIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.kill(), IDLE_MS)
    this.idleTimer.unref?.()
  }

  kill() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.cdp?.close()
    this.cdp = null
    const proc = this.proc
    this.proc = null
    if (proc && proc.exitCode === null) {
      try {
        proc.kill()
      } catch {}
    }
    const dir = this.profileDir
    if (dir) {
      this.profileDir = ""
      const rm = () => fs.rm(dir, { recursive: true, force: true }, () => {})
      setTimeout(rm, 2000).unref?.()
    }
  }
}

let singleton = null

export function getBrowser() {
  if (!singleton) {
    const p = findEdge()
    if (!p) return null
    singleton = new Browser(p)
  }
  return singleton
}

export function shutdownBrowser() {
  if (singleton) {
    singleton.kill()
    singleton = null
  }
}

/** 便捷函数：跑一次 JS 渲染，返回最终 HTML */
export async function renderWithBrowser(url, opts = {}) {
  const b = getBrowser()
  if (!b) {
    const e = new Error("没找到 Edge / Chrome（可用 EDGE_TUI_EDGE_PATH 指定）")
    e.code = "NO_BROWSER"
    throw e
  }
  return b.render(url, opts)
}
