// Edge 后端冒烟：确认「跑 JS → 取 DOM」这条链可用。
// 没装 Edge/Chrome 时直接跳过（CI 上不阻塞）。
import assert from "node:assert/strict"
import http from "node:http"
import { findEdge, renderWithBrowser, shutdownBrowser } from "../src/browser.js"
import { createJar } from "../src/cookies.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

if (!findEdge()) {
  console.log("test-browser: 跳过（没找到 Edge/Chrome）")
  process.exit(0)
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>JS 页</title></head>
<body><div id="app">加载中</div>
<script>
setTimeout(function(){
  document.getElementById('app').innerHTML = '<h1>JS 渲染成功</h1><p>这段正文只有执行脚本后才会出现。</p>';
  document.title = 'JS 页 · 完成';
}, 120);
</script></body></html>`

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x")
  if (u.pathname === "/login") {
    res.writeHead(302, { location: "/private", "set-cookie": "sid=edge123; Path=/" })
    res.end()
    return
  }
  if (u.pathname === "/private") {
    const has = String(req.headers.cookie || "").includes("sid=edge123")
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<html><body><p>${has ? "已登录" : "未登录"}</p><script>document.body.dataset.ok='1'</script></body></html>`)
    return
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(PAGE)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}`

try {
  // 1. JS 渲染
  const r1 = await renderWithBrowser(base + "/")
  ok(r1.html.includes("JS 渲染成功"), "执行了 setTimeout 里的脚本")
  ok(r1.html.includes("这段正文只有执行脚本后才会出现"), "脚本写入的正文在 DOM 里")
  ok(r1.url.endsWith("/"), "拿到最终地址")

  // 2. Cookie 注入：把 jar 里的 Cookie 交给浏览器，让它带着去请求
  const jar = createJar({ file: null })
  jar.setFromResponse("sid=edge123; Path=/", base + "/login")
  const b = await renderWithBrowser(base + "/private", { cookieList: jar.toBrowserCookies(base + "/private") })
  ok(/已登录/.test(b.html), "Edge 请求带上了我们 jar 里的 Cookie")

  // 3. 浏览器新种的 Cookie 能回灌进 jar
  const jar2 = createJar({ file: null })
  const r3 = await renderWithBrowser(base + "/login", { cookieList: [] })
  const merged = jar2.mergeBrowser(r3.cookies, r3.url)
  ok(r3.html.includes("已登录"), "重定向跟到了 /private")
  ok(merged >= 1 && jar2.header(base + "/") .includes("sid=edge123"), "浏览器 Cookie 回灌成功")

  // 4. 复用同一实例（第二次应显著更快）
  const t0 = Date.now()
  await renderWithBrowser(base + "/")
  ok(Date.now() - t0 < 15000, "复用实例渲染完成")
} finally {
  shutdownBrowser()
  server.close()
}

console.log(`test-browser: ${n} 条通过`)
