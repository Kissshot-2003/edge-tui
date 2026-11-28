// TUI 端到端冒烟：真子进程 + 本地 HTTP 服务，验证
// 启动 → 渲染 → 输入 → 表单搜索 → 新标签 → 切标签 → 退出
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-tui-"))

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

const HOME = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>测试页 · TUI</title></head>
<body>
<h1>终端测试页</h1>
<p>这是第一段正文，用来确认文字真的被排版出来了。</p>
<form action="/search" method="get">
  <input name="q" placeholder="搜索">
  <button type="submit">搜索</button>
</form>
<p><a href="/next">去下一页</a> · <a href="#sec">跳到章节</a></p>
${Array.from({ length: 20 }, () => `<p>${"长段落内容。".repeat(200)}</p>`).join("")}
<h2 id="sec">章节标题</h2>
<p>章节正文：锚点跳转到这里。</p>
</body></html>`

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x")
  if (u.pathname === "/search") {
    const q = u.searchParams.get("q") || ""
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<html><head><meta charset="utf-8"><title>搜索结果</title></head><body><h1>搜索结果：${q}</h1><p>共 1 条</p></body></html>`)
    return
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(HOME)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}/`

const run = path.resolve(import.meta.dirname, "..", "run.mjs")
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

function waitFor(re, label, ms = 8000) {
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
        reject(new Error(`等待「${label}」超时。尾部输出：${JSON.stringify(out.slice(-1200))}\nstderr: ${err.slice(-800)}`))
        return
      }
      setTimeout(tick, 40)
    }
    tick()
  })
}

const send = (s) => child.stdin.write(s)

await waitFor(/终端测试页/, "首页渲染")
ok(/去下一页/.test(out), "正文与链接被渲染")

// 地址栏补全：输入片段 + Tab → 填入历史里的完整网址
send("o")
await waitFor(/: ▏/, "地址栏")
send("127.0.0.1")
send("\t")
await waitFor(/http:\/\/127\.0\.0\.1/, "Tab 补全填入历史网址")
ok(/Tab 补全/.test(out), "页脚显示补全提示")
send("\x1b")
await new Promise((r) => setTimeout(r, 200))

// 页内锚点：o #sec → 跳到章节；b 后退 → 回顶部且章节不在画面里
send("o")
await waitFor(/: ▏/, "地址栏")
send("#sec")
send("\r")
await waitFor(/章节标题/, "锚点跳转")
const beforeBack = out.length
send("b")
await waitFor(/终端测试页/, "后退回顶部")
const backFrame = out.slice(beforeBack)
ok(!/章节标题/.test(backFrame), "后退后章节标题不在画面里")

// 表单：i 进输入 → 打字 → 行内编辑 → Enter 提交
send("i")
await waitFor(/输入「/, "进入输入模式")
send("hello")
await waitFor(/hello/, "回显输入")
ok(/▏/.test(out), "编辑态显示光标")

// 光标编辑：Home → 插 X → End → 追加 ! → 左移两格 → 插 -
send("\x1b[H")
send("X")
await waitFor(/Xhello/, "Home 后插入")
send("\x1b[F")
send("!")
await waitFor(/Xhello!/, "End 后追加")
send("\x1b[D")
send("\x1b[D")
send("-")
await waitFor(/Xhell-o!/, "光标左移后插入")
send("\r")
await waitFor(/搜索结果：Xhell-o!/, "GET 表单搜索")
ok(/共 1 条/.test(out), "搜索结果页正文")

// 新标签页
send("t")
await waitFor(/新标签地址/, "新标签提示")
send(base)
send("\r")
await waitFor(/终端测试页/, "第二个标签加载")
await new Promise((r) => setTimeout(r, 400))
ok(/2:/.test(out), "标签栏出现两个标签")
ok(/1:/.test(out), "标签栏含第一个标签")

// 切回第一个标签（仍停在上次的搜索结果页）
send("[")
await waitFor(/搜索结果：Xhell-o!/, "切回标签保留页面")

// 页内查找
send("/")
send("共 1 条")
send("\r")
await waitFor(/命中 1\/1/, "页内查找命中")

// 收藏 + 命令模式书签列表
send("B")
await waitFor(/已收藏/, "收藏当前页")
send(":")
await waitFor(/命令|: /, "命令模式")
send("b")
send("\r")
await waitFor(/书签/, "书签列表")
ok(/搜索结果/.test(out.slice(cursor - 2000)), "书签列表含刚收藏的页面")
ok(fs.existsSync(path.join(dataDir, "state.json")), "书签落盘到临时数据目录")

// 在列表里删除当前项：Tab 聚焦 → d 删除 → 列表变空
send("\t")
await waitFor(/→/, "聚焦书签条目")
send("d")
await waitFor(/还没有书签/, "书签删除后列表为空")

send("q")

const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    child.kill()
    reject(new Error("超时：15s 内没有退出。输出尾部：" + JSON.stringify(out.slice(-300))))
  }, 15000)
  child.on("exit", (c) => {
    clearTimeout(timer)
    resolve(c)
  })
})

server.close()
fs.rmSync(dataDir, { recursive: true, force: true })

ok(code === 0, "退出码 0（实际 " + code + "）")
ok(out.includes("\x1b[?1049h"), "进入备用屏")
ok(out.includes("\x1b[?1049l"), "退出恢复主屏")
ok(out.includes("\x1b[?25l"), "隐藏光标")
ok(err.trim() === "", "stderr 无噪声：" + err.slice(0, 300))

console.log(`test-tui: ${n} 条通过`)
