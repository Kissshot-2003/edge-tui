// CI 冒烟：整条 CLI 管线（HTTP → 解析 → 排版 → 输出）跑一遍，不依赖外网
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"

const body = "<h1>CI 冒烟</h1>" + Array.from({ length: 60 }, () => `<p>${"正文内容。".repeat(30)}</p>`).join("")
const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>CI</title></head><body>${body}</body></html>`)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const url = `http://127.0.0.1:${server.address().port}/`

const out = path.join(os.tmpdir(), `edge-v2-ci-${process.pid}.txt`)
const run = path.resolve(import.meta.dirname, "..", "run.mjs")
try {
  await new Promise((resolve, reject) => {
    // 必须异步 spawn：execFileSync 会阻塞本进程事件循环，内置的 HTTP 服务就没人应答了
    const c = spawn(process.execPath, [run, "--dump", "--stats", `--out=${out}`, url], { stdio: "inherit" })
    const t = setTimeout(() => {
      c.kill()
      reject(new Error("dump 超时"))
    }, 120000)
    c.on("exit", (code) => {
      clearTimeout(t)
      code === 0 ? resolve() : reject(new Error("dump 退出码 " + code))
    })
  })
  const text = fs.readFileSync(out, "utf8")
  const stats = fs.readFileSync(out + ".stats", "utf8")
  const rows = Number(/行数\s+(\d+)/.exec(stats)?.[1] || 0)
  const rss = Number(/RSS\s+([\d.]+)/.exec(stats)?.[1] || 0)
  if (!text.includes("CI 冒烟")) throw new Error("输出里没有标题")
  if (!text.includes("正文内容")) throw new Error("输出里没有正文")
  if (rows < 50) throw new Error("行数异常: " + rows)
  if (!(rss > 0 && rss < 200)) throw new Error("内存异常: " + rss + "MB")
  console.log(`ci-smoke OK: ${rows} 行, ${rss}MB`)
} finally {
  server.close()
  fs.rmSync(out, { force: true })
  fs.rmSync(out + ".stats", { force: true })
}
