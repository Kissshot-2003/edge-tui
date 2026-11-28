// 会话恢复：标签 + 每个标签的滚动位置；不带 URL 启动时懒还原
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

const page = (title, marker) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body><h1>${title}</h1><p>${marker}</p>
${Array.from({ length: 20 }, () => `<p>${"段落内容。".repeat(60)}</p>`).join("")}
</body></html>`

const server = http.createServer((req, res) => {
  const two = String(req.url).includes("two")
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(two ? page("第二页", "第二页正文") : page("会话恢复测试", "第一页正文"))
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}/`
const baseTwo = base + "two"

const run = path.resolve(import.meta.dirname, "..", "run.mjs")
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-session-"))

function launch(args) {
  const child = spawn(process.execPath, [run, "--tty", ...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, EDGE_TUI_DATA_DIR: dataDir },
  })
  let out = ""
  let err = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (d) => (out += d))
  child.stderr.on("data", (d) => (err += d))
  const waitFor = (re, label, ms = 20000) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now()
      const tick = () => {
        if (re.test(out)) return resolve()
        if (Date.now() - t0 > ms) return reject(new Error(`等待「${label}」超时：${JSON.stringify(out.slice(-400))}\nstderr: ${err.slice(-400)}`))
        setTimeout(tick, 50)
      }
      tick()
    })
  const exit = () =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        child.kill()
        resolve(-1)
      }, 15000)
      child.on("exit", (c) => {
        clearTimeout(t)
        resolve(c)
      })
    })
  const send = (s) => child.stdin.write(s)
  const pause = (ms = 300) => new Promise((r) => setTimeout(r, ms))
  return { child, waitFor, exit, send, pause, get out() { return out }, get err() { return err } }
}

// 第一次：两个标签；在第一个标签里往下滚，然后退出
{
  const s = launch([base])
  await s.waitFor(/第一页正文/, "首次加载")
  s.send("t")
  await s.waitFor(/新标签地址/, "新标签提示")
  s.send(baseTwo)
  s.send("\r")
  await s.waitFor(/第二页正文/, "第二标签加载")

  s.send("1")
  await s.pause()
  s.send("d")
  s.send("d")
  await s.pause()
  s.send("q")
  ok((await s.exit()) === 0, "第一次退出码 0")

  const file = path.join(dataDir, "session.json")
  ok(fs.existsSync(file), "session.json 已写入")
  const saved = JSON.parse(fs.readFileSync(file, "utf8"))
  ok(saved.tabs.length === 2, "存了两个标签：" + saved.tabs.length)
  ok(saved.tabs[0].url === base, "第一个标签：" + saved.tabs[0].url)
  ok(saved.tabs[1].url === baseTwo, "第二个标签：" + saved.tabs[1].url)
  ok(saved.active === 0, "活动标签是第一个：" + saved.active)
  ok(saved.tabs[0].scroll > 0, "滚动位置被记住：" + saved.tabs[0].scroll)
}

// 第二次：不带 URL 启动 → 恢复活动标签（含滚动位置），另一个标签切过去才抓
{
  const s = launch([])
  await s.waitFor(/段落内容/, "恢复并加载活动标签")
  ok(!/第一页正文/.test(s.out), "滚动位置已恢复（顶部那句话不在画面里）")
  ok(s.out.includes(base.replace("http://", "")), "恢复的是本地地址")

  // 切到第二个标签：会话里它只有 URL，切过去才真正抓页
  s.send("2")
  await s.waitFor(/第二页正文/, "切标签触发懒加载")
  s.send("1")
  await s.pause()

  // 查找从当前位置开始：先到页尾，再查一个到处都有的词
  s.send("G")
  await s.pause()
  s.send("/")
  s.send("段落内容")
  s.send("\r")
  await s.waitFor(/命中 \d+\/\d+/, "页尾查找")
  const m = /命中 (\d+)\/(\d+)/.exec(s.out)
  ok(m, "有命中计数")
  if (m) {
    const idx = Number(m[1])
    const total = Number(m[2])
    ok(total >= 2, "多个命中：" + total)
    ok(idx > total / 2, "从页尾开始找 → 命中落在后半段（" + idx + "/" + total + "）")
  }

  // 回到页首再查：应该从第 1 个命中开始
  s.send("g")
  await s.pause()
  s.send("/")
  s.send("段落内容")
  s.send("\r")
  await s.waitFor(/命中 1\/\d+/, "页首查找")
  ok(/命中 1\/\d+/.test(s.out), "页首查找回到 1/N")

  s.send("q")
  ok((await s.exit()) === 0, "第二次退出码 0")
  ok(s.err.trim() === "", "stderr 无噪声：" + s.err.slice(0, 200))
}

server.close()
fs.rmSync(dataDir, { recursive: true, force: true })
console.log(`test-session: ${n} 条通过`)
