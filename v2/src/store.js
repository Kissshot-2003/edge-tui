// 本地状态：书签 + 历史
//
// 只存两个东西，所以不引入数据库、也不做迁移框架：
//   书签：{url, title, at}
//   历史：{url, title, at}，按 URL 去重、上限 500
//
// 写入走 800ms 防抖 + 退出时 flush —— 每按一次导航就落盘是最容易
// 把 SSD 写坏的细节，而这种项目一天可能导航上千次。

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const HISTORY_MAX = 500
const SAVE_DEBOUNCE = 800

export function dataDir() {
  const override = process.env.EDGE_TUI_DATA_DIR
  if (override) return override
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "edge-tui-v2")
  }
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  return path.join(base, "edge-tui-v2")
}

function storePath() {
  return path.join(dataDir(), "state.json")
}

let store = null
let timer = null
let dirty = false

function blank() {
  return { version: 1, bookmarks: [], history: [] }
}

export function load() {
  if (store) return store
  try {
    const raw = fs.readFileSync(storePath(), "utf8")
    const s = JSON.parse(raw)
    store = {
      version: 1,
      bookmarks: Array.isArray(s.bookmarks) ? s.bookmarks.filter((b) => b && b.url) : [],
      history: Array.isArray(s.history) ? s.history.filter((b) => b && b.url) : [],
    }
  } catch {
    store = blank()
  }
  return store
}

function scheduleSave() {
  dirty = true
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    flush()
  }, SAVE_DEBOUNCE)
  timer.unref?.()
}

export function flush() {
  if (!dirty) return false
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  dirty = false
  try {
    fs.mkdirSync(dataDir(), { recursive: true })
    const tmp = storePath() + ".tmp"
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8")
    fs.renameSync(tmp, storePath())
    return true
  } catch {
    return false
  }
}

export function recordHistory(url, title) {
  if (!url || url.startsWith("edge-tui://")) return
  const s = load()
  const prev = s.history[0]
  if (prev && prev.url === url && prev.title === title) return
  s.history = s.history.filter((h) => h.url !== url)
  s.history.unshift({ url, title: title || url, at: Date.now() })
  if (s.history.length > HISTORY_MAX) s.history.length = HISTORY_MAX
  scheduleSave()
}

export function listHistory(limit = 100) {
  return load().history.slice(0, limit)
}

export function isBookmarked(url) {
  return load().bookmarks.some((b) => b.url === url)
}

export function addBookmark(url, title) {
  if (!url || url.startsWith("edge-tui://")) return false
  const s = load()
  if (s.bookmarks.some((b) => b.url === url)) return false
  s.bookmarks.unshift({ url, title: title || url, at: Date.now() })
  scheduleSave()
  return true
}

export function removeBookmark(url) {
  const s = load()
  const before = s.bookmarks.length
  s.bookmarks = s.bookmarks.filter((b) => b.url !== url)
  if (s.bookmarks.length !== before) {
    scheduleSave()
    return true
  }
  return false
}

export function removeHistory(url) {
  const s = load()
  const before = s.history.length
  s.history = s.history.filter((h) => h.url !== url)
  if (s.history.length !== before) {
    scheduleSave()
    return true
  }
  return false
}

export function toggleBookmark(url, title) {
  return isBookmarked(url) ? (removeBookmark(url), false) : (addBookmark(url, title), true)
}

export function listBookmarks() {
  return load().bookmarks.slice()
}

/** 只给测试用：丢掉内存状态，强制下次重新读盘 */
export function _reset() {
  if (timer) clearTimeout(timer)
  timer = null
  dirty = false
  store = null
}

// ── 会话（标签页）持久化 ─────────────────────────────────────
//
// 单独一个文件，故意**不走防抖**：只有在退出/切标签时写一次，
// 而且内容很小（最多 12 条 URL）。写坏了也不该影响书签历史。

function sessionPath() {
  return path.join(dataDir(), "session.json")
}

export function saveSession(session) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true })
    const tmp = sessionPath() + ".tmp"
    fs.writeFileSync(tmp, JSON.stringify(session), "utf8")
    fs.renameSync(tmp, sessionPath())
    return true
  } catch {
    return false
  }
}

export function loadSession() {
  try {
    const s = JSON.parse(fs.readFileSync(sessionPath(), "utf8"))
    if (!s || !Array.isArray(s.tabs)) return null
    const tabs = s.tabs
      .filter((t) => t && typeof t.url === "string" && t.url)
      .slice(0, 12)
      .map((t) => ({ url: t.url, title: String(t.title || t.url).slice(0, 120), scroll: Math.max(0, Number(t.scroll) || 0) }))
    if (!tabs.length) return null
    return {
      tabs,
      active: Math.min(Math.max(0, Number(s.active) || 0), tabs.length - 1),
      imagesOn: !!s.imagesOn,
      fullPage: !!s.fullPage,
    }
  } catch {
    return null
  }
}

export function clearSession() {
  try {
    fs.rmSync(sessionPath(), { force: true })
    return true
  } catch {
    return false
  }
}

// ── 全局偏好 ────────────────────────────────────────────────
//
// 目前只有两个开关，但它们是「跨进程」的：下次启动还得记得你上次开了图片。
// 和 session 分开存，坏掉一个不影响另一个。

const PREFS_DEFAULT = { imagesOn: false, fullPage: false }

function prefsPath() {
  return path.join(dataDir(), "prefs.json")
}

export function loadPrefs() {
  try {
    const p = JSON.parse(fs.readFileSync(prefsPath(), "utf8"))
    return {
      imagesOn: !!(p && p.imagesOn),
      fullPage: !!(p && p.fullPage),
    }
  } catch {
    return { ...PREFS_DEFAULT }
  }
}

export function savePrefs(prefs) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true })
    const p = {
      imagesOn: !!(prefs && prefs.imagesOn),
      fullPage: !!(prefs && prefs.fullPage),
    }
    const tmp = prefsPath() + ".tmp"
    fs.writeFileSync(tmp, JSON.stringify(p), "utf8")
    fs.renameSync(tmp, prefsPath())
    return true
  } catch {
    return false
  }
}
