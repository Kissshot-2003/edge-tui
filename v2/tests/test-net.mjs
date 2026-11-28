import assert from "node:assert/strict"
import http from "node:http"
import zlib from "node:zlib"
import { fetchPage, normalizeUrl, sniffCharset, decodeBody } from "../src/net.js"
import { createJar } from "../src/cookies.js"
import { fetchBinary } from "../src/net.js"
import { makePng } from "./png-fixture.mjs"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const PAGE = "<!doctype html><html><head><title>缓存页</title></head><body><h1>缓存页</h1></body></html>"
// "中文" 的 GBK 字节
const GBK_ZH = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://local.test")
  if (u.pathname === "/etag") {
    if (req.headers["if-none-match"] === '"v1"') {
      res.writeHead(304, { etag: '"v1"' })
      res.end()
      return
    }
    const body = zlib.gzipSync(Buffer.from(PAGE))
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-encoding": "gzip",
      etag: '"v1"',
      "last-modified": "Wed, 21 Oct 2026 07:28:00 GMT",
    })
    res.end(body)
    return
  }
  if (u.pathname === "/gbk") {
    const head = Buffer.from('<html><head><meta charset="gbk"><title>张</title></head><body><p>')
    const tail = Buffer.from("</p></body></html>")
    res.writeHead(200, { "content-type": "text/html" })
    res.end(Buffer.concat([head, GBK_ZH, tail]))
    return
  }
  if (u.pathname === "/redirect") {
    res.writeHead(302, { location: "/etag" })
    res.end()
    return
  }
  if (u.pathname === "/binary") {
    res.writeHead(200, { "content-type": "image/png" })
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    return
  }
  if (u.pathname === "/pic.png") {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 0, 255])
    const png = makePng(2, 2, rgba)
    res.writeHead(200, { "content-type": "image/png", "content-length": png.length })
    res.end(png)
    return
  }
  if (u.pathname === "/login") {
    res.writeHead(302, { location: "/whoami", "set-cookie": ["sid=abc123; Path=/; HttpOnly"] })
    res.end()
    return
  }
  if (u.pathname === "/whoami") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<html><body><p>cookie=${req.headers.cookie || "none"}</p></body></html>`)
    return
  }
  if (u.pathname === "/set-twice") {
    if (req.headers.cookie && req.headers.cookie.includes("sid=abc123")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end("<html><body><p>第二次带上了 cookie</p></body></html>")
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": ["sid=abc123; Path=/"] })
    res.end("<html><body><p>第一次</p></body></html>")
    return
  }
  res.writeHead(404)
  res.end("nope")
})

await new Promise((r) => server.listen(0, "127.0.0.1", r))
const base = `http://127.0.0.1:${server.address().port}`

// 1. gzip 解压 + 首次抓取
const first = await fetchPage(base + "/etag")
eq(first.status, 200)
ok(first.html.includes("缓存页"), "gzip 解压后正文正确")
eq(first.bytes, Buffer.byteLength(PAGE), "字节数按解压后算")
eq(first.revalidated, false)

// 2. 条件请求 → 304 且复用正文（零正文下载）
const second = await fetchPage(base + "/etag")
eq(second.status, 304)
eq(second.revalidated, true)
eq(second.html, first.html, "304 复用缓存正文")

// 3. GBK 站点按 meta charset 正确解码
const gbk = await fetchPage(base + "/gbk")
ok(gbk.html.includes("中文"), "GBK 解码: " + gbk.html.slice(0, 60))
eq(sniffCharset(Buffer.concat([Buffer.from('<meta charset="gbk">'), GBK_ZH]), "text/html"), "gb18030")
eq(decodeBody(GBK_ZH, "text/html; charset=gb2312"), "中文")
eq(decodeBody(Buffer.from("中文"), "text/html; charset=bogus"), "中文", "未知编码回退 UTF-8")

// 4. 相对重定向
const redir = await fetchPage(base + "/redirect")
ok(redir.url.endsWith("/etag"), "重定向后地址: " + redir.url)
ok(redir.html.includes("缓存页"))

// 5. 非网页类型拒绝
let threw = null
try {
  await fetchPage(base + "/binary")
} catch (e) {
  threw = e
}
ok(threw && /不是网页/.test(threw.message), "拒绝非网页: " + (threw && threw.message))

// 6. HTTP 错误码
let threw2 = null
try {
  await fetchPage(base + "/missing")
} catch (e) {
  threw2 = e
}
ok(threw2 && threw2.status === 404, "404 上报")

// 7. URL 归一
eq(normalizeUrl("example.com"), "https://example.com")
eq(normalizeUrl("https://a.test/x"), "https://a.test/x")
eq(normalizeUrl("/y", "https://a.test/x"), "https://a.test/y")
ok(normalizeUrl("中文 搜索").startsWith("https://cn.bing.com/search?q="), "搜索词走必应")

// 8. Cookie：重定向链每一跳都要带上并保存
{
  const jar = createJar({ file: null })
  const login = await fetchPage(base + "/login", { jar })
  ok(/cookie=sid=abc123/.test(login.html), "重定向后带着刚种的 Cookie 请求: " + login.html)
  eq(jar.size, 1, "Cookie 被保存")
  ok(login.url.endsWith("/whoami"), "最终地址")
}

// 9. 第二次请求自动带上 Cookie
{
  const jar = createJar({ file: null })
  const first = await fetchPage(base + "/set-twice", { jar, force: true })
  ok(first.html.includes("第一次"), "首次无 Cookie")
  const second = await fetchPage(base + "/set-twice", { jar, force: true })
  ok(second.html.includes("第二次带上了"), "第二次带上 Cookie")
}

// 10. 二进制抓取（图片）
{
  const r = await fetchBinary(base + "/pic.png")
  ok(r.buf.length > 50, "拿到 PNG 字节: " + r.buf.length)
  ok(/image\/png/.test(r.contentType), "内容类型: " + r.contentType)
  ok(r.buf[0] === 0x89 && r.buf[1] === 0x50, "PNG 签名")
  let e = null
  try {
    await fetchBinary(base + "/missing")
  } catch (err) {
    e = err
  }
  ok(e && e.status === 404, "图片 404 上报")
  let e2 = null
  try {
    await fetchBinary(base + "/pic.png", { maxBytes: 10 })
  } catch (err) {
    e2 = err
  }
  ok(e2 && e2.code === "TOO_BIG", "体积上限生效")
}

server.close()
console.log(`test-net: ${n} 条通过`)
