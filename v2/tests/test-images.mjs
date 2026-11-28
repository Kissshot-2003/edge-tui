// 端到端：:images 打开 → 下载/解码 → 字符画；二维码走 1:1 通路
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { makePng, makeQrMatrix, qrToPng } from "./png-fixture.mjs"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

// 40×20：左半红、右半蓝
const photo = (() => {
  const w = 40
  const h = 20
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const red = x < w / 2
      data[o] = red ? 220 : 30
      data[o + 1] = 40
      data[o + 2] = red ? 40 : 220
      data[o + 3] = 255
    }
  }
  return makePng(w, h, data)
})()

const qrImg = (() => {
  const q = qrToPng(makeQrMatrix(), 4, 4)
  return makePng(q.width, q.height, q.data)
})()

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>图片页</title></head>
<body>
<h1>图片测试</h1>
<p>这一页包含一张普通图片和一个二维码。</p>
<p><img src="/photo.png" alt="色块图"></p>
<p><img src="/qr.png" alt="二维码"></p>
<p>结尾文字，确保正文不为空。</p>
</body></html>`

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x")
  if (u.pathname === "/photo.png") {
    res.writeHead(200, { "content-type": "image/png", "content-length": photo.length })
    res.end(photo)
    return
  }
  if (u.pathname === "/qr.png") {
    res.writeHead(200, { "content-type": "image/png", "content-length": qrImg.length })
    res.end(qrImg)
    return
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(PAGE)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}/`

const run = path.resolve(import.meta.dirname, "..", "run.mjs")
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-img-"))
const child = spawn(process.execPath, [run, "--tty", base], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, EDGE_TUI_DATA_DIR: dataDir },
})

let out = ""
let err = ""
let cursor = 0
child.stdout.setEncoding("utf8")
child.stderr.setEncoding("utf8")
child.stdout.on("data", (d) => (out += d))
child.stderr.on("data", (d) => (err += d))

function waitFor(re, label, ms = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = () => {
      const tail = out.slice(cursor)
      if (re.test(tail)) {
        cursor = out.length
        resolve()
        return
      }
      if (Date.now() - t0 > ms) {
        reject(new Error(`等待「${label}」超时。尾部：${JSON.stringify(out.slice(-800))}\nstderr: ${err.slice(-500)}`))
        return
      }
      setTimeout(tick, 40)
    }
    tick()
  })
}

const send = (s) => child.stdin.write(s)

await waitFor(/\[图: 色块图\]/, "默认占位符")
ok(!/▀/.test(out), "默认不绘制字符画")

const markOn = out.length
send(":images\r")
await waitFor(/张图已就绪/, "图片加载完成")
await new Promise((r) => setTimeout(r, 250))
const after = out.slice(markOn)
ok(/▀/.test(after), "普通图片渲染成半格字符画")
ok(/█/.test(after), "二维码渲染成 1:1 模块块")
ok(after.indexOf("▀") >= 0 && after.indexOf("▀") < after.indexOf("[图: 色块图]"), "字符画替换了占位行（图注在下方）")

// 关掉 → 回到占位符
const markOff = out.length
send(":images\r")
await waitFor(/图片已关闭/, "关闭图片")
await new Promise((r) => setTimeout(r, 250))
ok(/\[图: 色块图\]/.test(out.slice(markOff)), "占位符恢复")

// 再打开一次，让偏好落盘（下次启动应自动开图）
send(":images\r")
await waitFor(/张图已就绪/, "再次打开图片")
send("q")
const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    child.kill()
    reject(new Error("超时未退出"))
  }, 15000)
  child.on("exit", (c) => {
    clearTimeout(timer)
    resolve(c)
  })
})

ok(code === 0, "退出码 0")
ok(err.trim() === "", "stderr 无噪声：" + err.slice(0, 300))

// 偏好持久化：同一数据目录再启动一次，不用 :images 就应该直接出字符画
{
  const prefsFile = path.join(dataDir, "prefs.json")
  ok(fs.existsSync(prefsFile), "prefs.json 已写入")
  const prefs = JSON.parse(fs.readFileSync(prefsFile, "utf8"))
  ok(prefs.imagesOn === true, "图片偏好被记住")

  const child2 = spawn(process.execPath, [run, "--tty", base], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, EDGE_TUI_DATA_DIR: dataDir },
  })
  let out2 = ""
  child2.stdout.setEncoding("utf8")
  child2.stdout.on("data", (d) => (out2 += d))
  await new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = () => {
      if (/张图已就绪/.test(out2)) return resolve()
      if (Date.now() - t0 > 20000) return reject(new Error("第二次启动没有自动渲染图片：" + JSON.stringify(out2.slice(-400))))
      setTimeout(tick, 50)
    }
    tick()
  })
  ok(/▀/.test(out2), "第二次启动自动开图（无需 :images）")
  child2.stdin.write("q")
  await new Promise((r) => {
    const t = setTimeout(() => {
      child2.kill()
      r()
    }, 10000)
    child2.on("exit", () => {
      clearTimeout(t)
      r()
    })
  })
}

server.close()
fs.rmSync(dataDir, { recursive: true, force: true })

console.log(`test-images: ${n} 条通过`)
