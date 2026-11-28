import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createJar, parseSetCookie } from "../src/cookies.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const U = "https://site.test/dir/page"

// 基本解析
{
  const c = parseSetCookie("sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax", U)
  eq(c.name, "sid")
  eq(c.value, "abc")
  eq(c.domain, "site.test")
  eq(c.hostOnly, true)
  eq(c.path, "/")
  ok(c.httpOnly && c.secure)
  eq(c.sameSite, "lax")
}

// 默认 Path 取目录
{
  const c = parseSetCookie("a=1", "https://site.test/dir/sub/page")
  eq(c.path, "/dir/sub")
}

// Domain：父域接受、无关域拒绝
{
  ok(parseSetCookie("a=1; Domain=site.test", "https://www.site.test/x"), "父域可设")
  eq(parseSetCookie("a=1; Domain=evil.test", U), null, "无关域拒绝")
  // 防伪造：xxsite.test 不是 site.test 的子域
  eq(parseSetCookie("a=1; Domain=site.test", "https://xxsite.test/x"), null, "后缀伪装拒绝")
}

// Max-Age = 0 删除
{
  const jar = createJar({ file: null })
  jar.setFromResponse("a=1", U)
  eq(jar.header(U), "a=1")
  jar.setFromResponse("a=; Max-Age=0", U)
  eq(jar.header(U), "", "Max-Age=0 删掉")
}

// 作用域：host-only 不下发子域；domain cookie 下发子域
{
  const jar = createJar({ file: null })
  jar.setFromResponse("h=1", U)
  eq(jar.header("https://site.test/dir/other"), "h=1")
  eq(jar.header("https://api.site.test/dir/x"), "", "host-only 不发子域")
  jar.setFromResponse("d=2; Domain=site.test; Path=/", U)
  eq(jar.header("https://api.site.test/"), "d=2", "domain cookie 发子域")
}

// Path 前缀
{
  const jar = createJar({ file: null })
  jar.setFromResponse("p=1; Path=/dir", U)
  eq(jar.header("https://site.test/dir/x"), "p=1")
  eq(jar.header("https://site.test/director/x"), "", "路径边界要对齐")
}

// Secure 只在 https 下发
{
  const jar = createJar({ file: null })
  jar.setFromResponse("s=1; Secure", U)
  eq(jar.header("http://site.test/dir/"), "", "http 不发 Secure")
  eq(jar.header("https://site.test/dir/"), "s=1")
}

// 多条 Cookie 的顺序：路径长的在前
{
  const jar = createJar({ file: null })
  jar.setFromResponse("a=1; Path=/", U)
  jar.setFromResponse("b=2; Path=/dir", U)
  eq(jar.header(U), "b=2; a=1")
}

// 过期的不下发
{
  const jar = createJar({ file: null })
  jar.setFromResponse("t=1; Max-Age=1", U)
  eq(jar.header(U), "t=1")
  const c = jar.all()[0]
  c.expires = Date.now() - 1000
  eq(jar.header(U), "", "过期即失效")
}

// 落盘 / 重读
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-cookie-"))
  const file = path.join(dir, "cookies.json")
  const a = createJar({ file })
  a.setFromResponse("persist=1; Path=/; Max-Age=3600", U)
  ok(a.save(), "save 返回 true")
  const b = createJar({ file })
  eq(b.load(), 1, "重读 1 条")
  eq(b.header(U), "persist=1")
  fs.rmSync(dir, { recursive: true, force: true })
}

// 浏览器 Cookie 回灌（CDP 形状）
{
  const jar = createJar({ file: null })
  const n2 = jar.mergeBrowser(
    [
      { name: "b1", value: "1", domain: ".site.test", path: "/", session: true },
      { name: "b2", value: "2", domain: "site.test", path: "/", expires: Math.floor(Date.now() / 1000) + 60 },
    ],
    U
  )
  eq(n2, 2)
  eq(jar.header("https://api.site.test/"), "b1=1", "回灌的域 Cookie 能用")
  eq(jar.header(U), "b1=1; b2=2")
  const payload = jar.toBrowserCookies(U)
  ok(payload.every((c) => typeof c.name === "string" && typeof c.value === "string"))
  ok(payload.some((c) => c.domain === ".site.test"), "交给 CDP 时补前导点")
}

// 上限
{
  const jar = createJar({ file: null })
  for (let i = 0; i < 3100; i++) jar.setFromResponse(`k${i}=v`, U)
  ok(jar.size <= 3000, "Cookie 数量有上限: " + jar.size)
}

console.log(`test-cookies: ${n} 条通过`)
