// 真实站点冒烟：起 TUI、等渲染、滚动/查找、退出，检查 stderr 与退出码
import { spawn } from "node:child_process"
import path from "node:path"
import os from "node:os"
import fs from "node:fs"

const url = process.argv[2] || "https://cn.bing.com/search?q=terminal+browser"
const run = path.resolve(import.meta.dirname, "..", "run.mjs")
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-real-"))

const child = spawn(process.execPath, [run, "--tty", url], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, EDGE_TUI_DATA_DIR: dataDir },
})
let out = ""
let err = ""
child.stdout.setEncoding("utf8")
child.stderr.setEncoding("utf8")
child.stdout.on("data", (d) => (out += d))
child.stderr.on("data", (d) => (err += d))

const steps = [
  [1200, "j"],
  [1500, "G"],
  [1800, "/"],
  [1900, "browser"],
  [2100, "\r"],
  [2500, "n"],
  [3200, "q"],
]
for (const [ms, key] of steps) setTimeout(() => child.stdin.write(key), ms)

const code = await new Promise((res) => child.on("exit", res))
fs.rmSync(dataDir, { recursive: true, force: true })
console.log("exit:", code, "stdout:", out.length, "bytes, stderr:", JSON.stringify(err.slice(0, 300)))
console.log("rendered frames:", (out.match(/\x1b\[1;1H/g) || []).length)
process.exit(code === 0 && !err.trim() ? 0 : 1)
