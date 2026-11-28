// 端到端：JS 空壳页 → 自动升级到 Edge → 正文出现
// 没有 Edge/Chrome 时跳过（CI 上不阻塞）
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { findEdge } from "../src/browser.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

if (!findEdge()) {
  console.log("test-upgrade: 跳过（没找到 Edge/Chrome）")
  process.exit(0)
}

const JS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>JS 空壳</title></head>
<body><div id="app"></div><script>
setTimeout(function(){
  document.getElementById('app').innerHTML =
    '<h1>脚本渲染的标题</h1><p>这一段只有执行 JavaScript 才会出现，HTTP 抓取时页面是空的。</p>';
}, 150);
</script></body></html>`

const PLAIN = `<!doctype html><html><head><meta charset="utf-8"><title>静态页</title></head><body><p>静态正文无需 Edge</p></body></html>`

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x")
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(u.pathname === "/plain" ? PLAIN : JS_PAGE)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}`

const run = path.resolve(import.meta.dirname, "..", "run.mjs")
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-up-"))

async function session(url, extraArgs = []) {
  const child = spawn(process.execPath, [run, "--tty", "--auto-browser", ...extraArgs, url], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, EDGE_TUI_DATA_DIR: dataDir },
  })
  let out = ""
  let err = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (d) => (out += d))
  child.stderr.on("data", (d) => (err += d))
  const waitFor = (re, ms = 25000) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now()
      const tick = () => {
        if (re.test(out)) return resolve()
        if (Date.now() - t0 > ms) return reject(new Error("超时：" + JSON.stringify(out.slice(-400)) + " / stderr: " + err.slice(0, 300)))
        setTimeout(tick, 60)
      }
      tick()
    })
  return { child, waitFor, get out() { return out }, get err() { return err } }
}

try {
  // 1. JS 空壳页：应自动升级，正文来自脚本
  const s = await session(base + "/js")
  await s.waitFor(/脚本渲染的标题/)
  ok(/这一段只有执行 JavaScript 才会出现/.test(s.out), "Edge 渲染出的正文被排版出来")
  ok(/Edge \d+KB/.test(s.out), "状态栏标记 Edge 渲染")
  ok(/⚡/.test(s.out), "标题栏出现 Edge 标记")

  // 2. 静态页：不应启动 Edge（没有 Edge 标记）
  const s2 = await session(base + "/plain")
  await s2.waitFor(/静态正文无需 Edge/)
  await new Promise((r) => setTimeout(r, 600))
  ok(!/⚡/.test(s2.out), "静态页没有被升级到 Edge")
  ok(!/Edge \d+KB/.test(s2.out), "状态栏没有 Edge 标记")

  for (const x of [s, s2]) x.child.stdin.write("q")
  const codes = await Promise.all([s, s2].map((x) => new Promise((res) => x.child.on("exit", res))))
  ok(codes.every((c) => c === 0), "两个会话都干净退出：" + JSON.stringify(codes))
  ok(!s.err.trim() && !s2.err.trim(), "stderr 无噪声")
} finally {
  server.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
}

console.log(`test-upgrade: ${n} 条通过`)
