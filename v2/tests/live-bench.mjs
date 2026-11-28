// 5 站点实测：冷启耗时、内存、行数、链接数
// 用法：node v2/tests/live-bench.mjs [输出目录]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const out = process.argv[2] || path.join(process.env.TEMP || "/tmp", "edge-v2-bench")
fs.mkdirSync(out, { recursive: true })

const SITES = [
  ["example", "https://example.com"],
  ["mdn", "https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Overview"],
  ["github", "https://github.com/Kissshot-2003/edge-tui"],
  ["solidot", "https://www.solidot.org"],
  ["nodejs", "https://nodejs.org/zh-cn"],
]

const root = path.resolve(import.meta.dirname, "..", "run.mjs")
const rows = []

for (const [name, url] of SITES) {
  const file = path.join(out, name + ".txt")
  const t0 = Date.now()
  let ok = true
  try {
    execFileSync(process.execPath, [root, "--dump", "--stats", `--out=${file}`, url], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 120000,
    })
  } catch {
    ok = false
  }
  const wall = Date.now() - t0
  let stats = ""
  try {
    stats = fs.readFileSync(file + ".stats", "utf8")
  } catch {}
  const get = (re) => {
    const m = re.exec(stats)
    return m ? m[1] : "?"
  }
  const body = ok ? fs.readFileSync(file, "utf8") : ""
  rows.push({
    name,
    ok: ok && body.trim().length > 0,
    wall,
    chars: body.length,
    lines: get(/行数\s+(\d+)/),
    links: get(/链接\s+(\d+)/),
    total: get(/合计\s+(\d+)ms/),
    rss: get(/RSS\s+([\d.]+MB)/),
    peak: get(/峰值\s+([\d.]+MB)/),
  })
}

const pad = (s, n) => String(s).padEnd(n)
console.log(pad("站点", 10) + pad("结果", 6) + pad("冷启墙钟", 10) + pad("管线", 8) + pad("字符", 9) + pad("行", 7) + pad("链接", 6) + pad("RSS", 10) + "峰值")
for (const r of rows) {
  console.log(
    pad(r.name, 10) + pad(r.ok ? "OK" : "FAIL", 6) + pad(r.wall + "ms", 10) +
      pad(r.total, 8) + pad(r.chars, 9) + pad(r.lines, 7) + pad(r.links, 6) + pad(r.rss, 10) + r.peak
  )
}
console.log("输出目录：" + out)
