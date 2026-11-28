# edge-tui v2

> 接手开发 / 排障 / 继续迭代，先读 [`HANDOVER.md`](HANDOVER.md)。

Edge 内核驱动的终端浏览器——**但默认不启动 Edge**。

v1 的路线是：先起一只 headless Chromium，再把 DOM 里的文字抠出来排版。
文字确实清晰了，可代价是**读一篇维基要付一整只浏览器的钱**。

v2 的路线是：直接 HTTP 拿 HTML，自己解析、语义重排、终端字符渲染。
浏览器从「必需项」降级为「可选升级项」——需要执行 JS 的站点会明确告诉你，
而不是给你一个空页，也不是偷偷吃掉 1GB 内存。

```
v1  一个页面 = 一只 Chromium（16 个进程）     ≈ 1.1GB   8.2s
v2  一个页面 = 一次 HTTP + 一次重排          ≈ 70MB    0.8s
```

> 为什么不把界面「全部 ASCII 化」：字符网格装不下正文。字节数不会骗人——
> 一篇 6000 字的文章在 100×36 的网格里最多显示 3600 字符，降采样必然丢字。
> 正确的做法是**语义重排**（w3m / lynx 走了 25 年）：文字用终端原生字符 100% 清晰，
> 视觉元素（图片 / 图表）只做占位。ASCII 用在装饰上是加分，用在正文上是灾难。

## 实测（同一台机器、同一批站点）

| 站点 | v1 墙钟 | v1 进程树峰值 | v2 墙钟 | v2 RSS | v2 行数 / 链接 |
|---|---|---|---|---|---|
| example.com | 8.7s | 1070MB | 1.26s | 63MB | 2 / 0 |
| MDN《HTTP 概述》 | 8.2s | 1126MB | 0.68s | 70MB | 226 / 53 |
| GitHub 仓库页 | 11.2s | 1199MB | 1.05s | 74MB | 998 / 97 |
| Solidot 首页 | 8.2s | 1096MB | 0.68s | 69MB | 419 / 114（裁副栏） |
| nodejs.org/zh-cn | 8.6s | 1189MB | 1.72s | 67MB | 97 / 13 |

（v2 的墙钟含网络；同一站点在弱网下能差到 5s，所以只看量级。v1 的 8–11s 基本是
Chromium 冷启动的固定成本。）

v2 的 62–73MB 里，有 **46MB 是 Node 运行时本身**（空进程实测 46.5MB），
再用 8MB 装 HTTP/TLS 栈，页面数据只占 10–20MB。也就是说：
**继续压内存的空间在 Node 之外已经很小了**，真正还能砍的是"要不要有 JS"。

复现：`npm run bench`（`tests/live-bench.mjs`）
分段内存：`npm run mem`（`tests/mem-profile.mjs`）

## 架构

```
run.mjs          主程序：事件循环、屏幕装配、标签页、导航/查找/历史、--dump
src/net.js       node:https + gzip/br + GBK 嗅探 + ETag/304 + 8MB 内存缓存
src/html.js      容错 HTML tokenizer + 栈式树构建（隐式闭合 / 实体 / raw text）
src/box.js       DOM 树 → 语义块（标题/正文/链接/列表/表格/表单/预格式）
src/flow.js      语义块 → 终端行（CJK 折行 / 悬挂缩进 / 表格对齐 / 标点禁则）
src/form.js      表单提交：GET query 拼装 / POST 编码（纯函数，可测）
src/edit.js      行内编辑：按码点移动光标 / 插入 / 退格 / 删除（不切坏 emoji）
src/suggest.js   地址栏补全：历史 + 书签的包含匹配（纯函数，可测）
src/cookies.js   Cookie jar：域/路径/Secure/过期匹配 + 落盘 + 浏览器回灌
src/png.js       最小 PNG 解码（8-bit / 调色板 / 非隔行；16-bit 取高位）
src/image.js     降采样 + 半格字符画（1 字符 = 1 列 × 2 像素）
src/qr.js        二维码 1 模块 = 1 字符（移植自 v1，改成直接吃 RGBA）
src/hydrate.js   图片水合：下载 → 解码 → 二维码/字符画（UI 无关）
src/browser.js   Edge 后端：跑 JS → 取 DOM（只做「预渲染」，不做渲染/截图）
src/store.js     书签与历史：防抖落盘 + 历史上限 500（可 env 覆盖目录）
src/url.js       锚点解析：百分号解码 / 同文档判断
src/term.js      ANSI 渲染 + 行级 diff
src/keys.js      终端输入解码（方向键 / 修饰键 / 括号粘贴 / SGR 鼠标）
src/mouse.js     SGR 鼠标解析 + 渲染格命中判定
```

管线：

```
HTTP ──▶ 解码（UTF-8 / GB18030）──▶ parseHTML ──▶ 正文抽取 ──▶ extractBlocks ──▶ layout ──▶ ANSI diff
         │                          │              │              │                 │
      ETag 304 零正文           丢弃 data-*     打分选主内容根   跳过 nav/header/    折行 + 项目符号
      8MB LRU 缓存              只留 30 个属性  （可 :full 关）  footer/aside +      + 表格列对齐
                                                               样板 class +         + 中文字段占位
                                                               隐藏元素
```

四条关键设计：

1. **不做 CSS 盒模型**。`x/y/w/h` 对终端没有意义。按标签 + ARIA 定级，
   按文档顺序出块。代价是丢多栏/绝对定位，换来零浏览器依赖。
2. **站点外壳先扔掉**。`nav` / `header` / `footer` / `aside` / `role=navigation` /
   样板 class（`ad`、`newsletter`、`cookie`、`sidebar`…）在一屏里能占掉 80%，
   正文几乎不会放在那里。这是「打开就像网站导航」的头号原因。
3. **正文不够语义化时，用统计量补刀**。分不清正文和副栏的页面（一堆 div），
   按「文字多、段落多、标点密、链接少」打分选主内容根，只渲染它。
   随时 `:full` 关掉。
4. **浏览器只按需付费**。默认不启动 Edge；页面是 JS 空壳时提示按 `Ctrl+E`
   （或 `--auto-browser` 自动升级），此时才让 Edge 把 JS 跑完、取回 DOM，
   **解析/排版/渲染仍走 v2 自己的管线**。Edge 对它来说只是一个「会跑脚本的抓取器」。

## 正文抽取（副栏自动裁剪）

现代站点大多有 `<main>` / `<article>`，这些页面不需要额外处理。但大量中文站点是
「一堆 div + class」，语义标签完全帮不上忙。抽取向 Readability 借了个思路：

1. 后序遍历一次，给每个容器算出四个数：文字量、链接文字量、段落数、标点数；
2. 打分 `文字×0.22 + 段落×45 + 标点×3 + 标签加分 − 链接密度×文字`；
   `class/id` 命中 `comment/sidebar/nav/promo…` 扣 320，命中 `article/content/post…` 加 80；
3. 下钻：外层 wrapper 常把正文和副栏一起包着，只要子候选承载父级 ≥55% 文字就继续往里走；
4. 只在这些条件**同时**成立时才裁：候选 ≥200 字、链接密度 ≤50%、占整页 ≥20%、
   可丢的副栏 ≥15%（`max(150, body×0.15)`）。

不满足就整页输出 —— 列表页、短页、论坛帖都不会被剪坏。

| 站点 | 行数（自动 / 全文） | 保留 |
|---|---|---|
| Solidot 首页 | 419 / 515 | 83% |
| 开源中国资讯 | 228 / 242 | 71% |
| MDN / GitHub / nodejs.org / 政府网 | 完全一致 | 100%（本来就没多少副栏） |

觉得切多了就 `:full`（或 `--full`）切回全文模式 —— 它会重新抓页（命中 ETag，很快）。


## 表单与搜索

页面里的输入框会渲染成 `[ 输入 ]` / `[搜索]` 这样的占位符，可以直接用：

| 操作 | 效果 |
|---|---|
| `Tab` | 在链接与输入框之间循环（整块铺金底，自动滚到可见） |
| `i` | 直接跳到本页第一个输入框，立刻开始打字 |
| 输入中 `Enter` | 提交所属表单：GET 拼 query、POST 发 `application/x-www-form-urlencoded` |
| 输入中 `←` `→` | 移动光标（按码点，中文/emoji 不会被切坏） |
| 输入中 `Home` / `End` | 行首 / 行尾 |
| 输入中 `Delete` | 删光标后一个字 |
| 输入中 `Ctrl+A` / `Ctrl+E` | 行首 / 行尾（readline 习惯） |
| 输入中 `Esc` | 结束输入，保留已输入的值 |
| 输入中 `Tab` | 存下当前值并跳到下一个控件 |
| 输入中 `Ctrl+U` | 清空该字段 |
| 点「提交」按钮 | `Enter` 或鼠标点击都可以 |

字段值改动只触发**重排**（3–15ms），不重新抓页。真正的请求只发生在提交时。

不在 `<form>` 里的控件（React 的 Go to file / Code 按钮之类）**不会**变成可聚焦字段，
只渲染成暗色占位文字 —— 否则 Tab 会一路经过一堆「点了没反应」的死按钮。

## 登录态（Cookie）

自带一个 RFC 6265 子集的 Cookie jar：Domain/Path/Secure/过期/Max-Age 都按规范来，
**连 HttpOnly 的会话 Cookie 也照收照发** —— 我们不是浏览器，不需要那条安全边界。

- 登录：找到登录表单 → `i` → 输账号 → `Tab` → 输密码 → `Enter`。之后所有请求都带着 Cookie。
- `:cookies` 看条数，`:cookies clear` 一键退出登录。
- 落盘在 `%LOCALAPPDATA%\edge-tui-v2\cookies.json`（`EDGE_TUI_DATA_DIR` 可覆盖），
  文件权限 0600，最多 3000 条。
- ⚠ 会话 Cookie 是**明文**存在本地的（和 curl 的 cookie jar 一个性质），共享机器上要注意。

## Edge 后端（只在需要时出现）

```bash
Ctrl+E              用 Edge 渲染当前页（首次启动约 8–10s）
node run.mjs --auto-browser URL   正文为空时自动升级
node run.mjs --browser URL        直接用 Edge 启动（调试用）
```

- 只做一件事：`Target.createTarget` → 导航 → 等正文稳定 → 取 `outerHTML` → 关页面。
- 等稳定不是「等 load」，而是等 `document.body.innerText.length` **连续两次不变且非 0**，
  最少 900ms、最多 20s。不做这一条会拿到 SPA 的首帧空壳（掘金就是这么踩到的）。
- Cookie 双向同步：先 `Network.setCookies` 把我们 jar 里的 Cookie 灌进去，
  渲染完再用 `Network.getCookies` 把浏览器新种的会话**收回 jar**。
- 单实例复用，空闲 30s 自动杀；退出时一起清理临时 profile。

**代价（实测，同一台机器）**：

| | 冷启动 | 之后每次渲染 | 进程树峰值 |
|---|---|---|---|
| Edge 模式 | 8–10s | 1–3s | **1.1–1.3GB**（16–17 个进程） |

`--headless=new` 加上 `--renderer-process-limit=1`、`--js-flags=--max-old-space-size=192`
已经是能压到的下限（`--single-process` 会直接让 CDP 连不上）。

这就是 v2 的定价表：**阅读 99% 的页面付 70MB，只有真的需要跑 JS 时才付 1.2GB**。
v1 的问题是它把 1.2GB 定成了起步价。



## 图片与二维码（默认关闭）

图片默认只显示 `[图: 说明]` 占位符 —— 这是「省资源」的一部分：不打开就不下载。

```
:images       开/关当前会话的图片渲染（Tab 不补全，命令模式下输入）
--images      dump 时也渲染图片（调试用）
```

打开后（开关本身会记进 `prefs.json`，下次启动沿用）：

- 只支持 **PNG**（灰/真彩/调色板/RGBA、8-bit，16-bit 取高位，非隔行）。
  JPEG/WebP/GIF 解码失败 → 保持占位符，不会显示错色。
- 普通图：盒平均降采样 → `▀` 半格（前景=上像素、背景=下像素），最多 72 列 × 22 行。
- 二维码：先在**原始分辨率**上识别模块矩阵（21–177），成功就按 **1 模块 = 1 字符**
  画出来（黑前景/白背景，扫码器认这个方向）——降采样会把码扫坏，所以走另一条路。
- 上限：单张 2MB、每页 12 张、4MP 解码、4 路并发、缓存 24 张。
- 图注仍会显示在字符画下面（`[图: 说明]`），方便知道自己在看什么。

## 书签 / 历史 / 标签页

- `B` 收藏当前页（按 URL 去重，再按一次取消）
- `:` → `b` / `h` 打开书签 / 历史列表；`Tab` 选中一条，`d` 删除
- `o` / `Ctrl+L` 里按 `Tab` 从**历史 + 书签**补全（包含匹配，最近优先）
- `:` 进命令模式：`b` 书签列表 · `h` 历史列表 · `o <网址>` 打开 · `q` 退出
- `t` 新建标签页，`w` 关闭，`[` `]` 切换，`1`–`9` 直达
- 每个标签是一个真实的独立页面状态（URL / 滚动位置 / 链接焦点 / 查找结果 / 表单值），
  切换是**纯内存**操作，不重新抓页；最多 12 个
- 书签和历史落在 `%LOCALAPPDATA%\edge-tui-v2\state.json`（可写
  `EDGE_TUI_DATA_DIR` 覆盖），写入走 800ms 防抖 + 退出 flush
- 同一个 URL 再回来时会**接着上次的滚动位置**读
- 目录里的 `#章节` 链接是**原地跳转**（16/16 命中 MDN 那篇），不重新抓页
- `y` 复制当前网址到系统剪贴板


## 会话恢复

退出时把**标签页列表**（URL + 标题）存到 `session.json`；下次启动：

- 带网址参数 → 忽略会话，按参数打开（`node run.mjs example.com`）
- 不带参数 → 还原上次的标签，但**只加载当前标签**；切到其它标签时才真正抓页

存标签 URL / 标题 / 滚动位置，最多 12 条。表单值、页内查找这些只在一个进程里有意义，不存。

`:images` 和 `:full` 是**全局偏好**（`prefs.json`），下次启动仍然生效。

## 用法

```bash
node run.mjs                      # 默认 https://news.ycombinator.com
node run.mjs example.com
node run.mjs "搜索关键词"          # 无点号/含空格 → 走必应
node run.mjs --dump example.com   # 纯文本输出（管道友好）
node run.mjs --links example.com  # 列出所有链接
node run.mjs --dump --stats URL   # 附带耗时/内存/行数
node run.mjs --dump --full URL    # 全文模式（不裁副栏）
node run.mjs --dump --images URL  # 渲染图片（PNG）/二维码
node run.mjs --dump --browser URL # 用 Edge 跑 JS 后导出（调试用）
node tests/run-all.mjs            # 测试
```

### 按键

| 键 | 作用 | 键 | 作用 |
|---|---|---|---|
| `j` `k` / `↑` `↓` | 滚动 | `Tab` `Shift+Tab` | 在链接与输入框间循环 |
| `d` `u` | 半页 | `Enter` | 打开链接 / 输入 / 提交 |
| `空格` | 整页 | `i` | 跳到第一个输入框 |
| `g` `G` | 页首/页尾 | `o` / `Ctrl+L` | 地址栏（网址或搜索词） |
| `/` | 页内查找 | `n` `N` | 下一个/上一个命中 |
| `b` `←` / `f` `→` | 后退 / 前进 | `r` / `R` | 重载（ETag）/ 强刷 |
| `B` | 收藏当前页 | `y` | 复制网址 |
| `:` | 命令模式（`b`/`h`/`o`/`full`/`images`/`cookies`/`browser`） | `t` `w` `[` `]` `1-9` | 标签页 |
| `Ctrl+E` | 用 Edge 跑 JS 重渲染 | `?` | 帮助 |
| `q` / `Ctrl+C` | 退出 | | |

按住 `Shift` 拖选可以用终端自己的选择复制（绕过鼠标上报）。

## 测试

```
test-html     27 条  容错解析：隐式闭合 / 实体 / raw text / 游离结束标签
test-box      50 条  语义提取：外壳丢弃 / 链接绝对化 / 列表 / 表格 colspan·rowspan / 表单
test-extract  18 条  正文抽取：副栏裁剪 / 全文模式 / 列表页与短页不误裁 / 下钻
test-flow     25 条  排版：行宽不溢出 / CJK 折行 / 悬挂缩进 / 标点禁则 / 锚点起始行
test-net      24 条  抓取：gzip / 304 / GB18030 / 重定向 / 非网页拒绝 / Cookie 往返
test-form     27 条  表单：字段提取 / 占位 / 参数收集 / GET 拼装 / POST 编码
test-store    24 条  状态：历史去重与上限 / 书签切换 / 落盘重读 / 偏好读写 / 坏文件兜底
test-url      13 条  锚点：百分号解码 / 同文档判断 / 非法编码兜底
test-edit     27 条  行内编辑：码点移动 / 插入删除 / emoji 不切坏 / 光标渲染
test-suggest  10 条  地址补全：包含匹配 / 去重 / 顺序与上限
test-cookies  32 条  Cookie：域/路径/Secure/过期匹配 / 落盘 / 浏览器回灌 / 上限
test-png      32 条  PNG：5 种滤镜 / 坏文件 / 隔行拒绝 / 尺寸上限
test-image    23 条  字符画：盒平均降采样 / 半格拼接 / 透明处理 / 尺寸限制
test-qr       15 条  二维码：21×21 识别 / 定位角校验 / 照片不误判 / 单元格输出
test-images   10 条  端到端：:images 开关 / 字符画 + 二维码 / 偏好跨进程生效
test-tui      14 条  端到端：启动→锚点→补全→光标编辑→表单搜索→新标签→切标签→查找→书签→退出
test-session  15 条  会话：标签 + 滚动位置 / 懒还原 / 查找从当前位置开始
test-browser   7 条  Edge 后端：跑 JS / 注入 Cookie / 回收 Cookie / 实例复用
test-upgrade   7 条  自动升级：JS 空壳页升级、静态页不升级、干净退出
```

共 **405 条断言 / 19 个套件**。前 17 个套件完全离线（自带本地 HTTP 服务）；
后 2 个需要本机 Edge/Chrome，**没装就自动跳过**。

CI 在 `.github/workflows/v2.yml`：Ubuntu + Windows 双平台跑全部离线套件，
并额外跑一次 CLI 冒烟（`tests/ci-smoke.mjs`：本地起页 → dump → 校验行数与内存）。
Edge 相关套件通过 `EDGE_TUI_EDGE_PATH=/nonexistent/edge` 显式跳过，结果才稳定。

另外五个按需运行的体检脚本（不参与回归）：

```bash
node v2/tests/check-anchors.mjs <url>   # 页内锚点链接命中率
node v2/tests/mem-profile.mjs <url>     # 分阶段内存
node v2/tests/compare-trim.mjs <url...> # 正文抽取前后行数对比
node v2/tests/smoke-real.mjs <url>      # 真站点 TUI 冒烟
node v2/tests/ci-smoke.mjs              # CI 用的整条 CLI 冒烟
```

## 已知限制

- **默认不执行 JavaScript**。SPA 需要 `Ctrl+E` / `--auto-browser` 升级到 Edge；
  无限滚动、懒加载只在首屏内容可读。
- **CSS 隐藏 / 样板识别 / 正文抽取都是启发式的**。只认 `display:none` /
  `visibility:hidden` / `hidden` / `aria-hidden` / 常见工具类 / 明确的样板 class；
  正文抽取靠统计量，偶尔会多切或少切 —— 用 `:full` 切回全文。
  用哈希类名的框架、移动端重复布局仍会混进正文（GitHub 文件表格多一列"Name"就是这类）。
- **表单只做最朴素的一层**：不执行校验、不跑提交前的 JS、不支持文件上传、
  单行编辑（没有多行框）。存在 CSRF token 的站点可能拒绝提交。
- **Cookie 是明文落盘的**（0600 权限），没有系统钥匙串集成。
- **双栏 / 绝对定位丢失**，按文档顺序单列输出。
- **图片只支持 PNG**，且默认关闭（`:images` 开）。JPEG/WebP/GIF 仍是 `[图: 说明]` 占位；
  只有「一个块里只有一张图」的图片会画字符画（同一行排两张时保持占位）。
- **超宽表格**退化为折行（列对齐只在总宽度放得下时启用）。
- **Edge 模式每次只渲染当前页**：不跟随 `target=_blank` 的弹窗，也不代为滚动懒加载。

## 路线

| 里程碑 | 内容 | 状态 |
|---|---|---|
| **M0** | HTTP + 解析 + 语义重排 + 滚动/链接/查找/历史 + 5 站点实测 | ✅ |
| **M1** | 表单输入（GET/POST 搜索）、多标签页、书签/历史落盘、命令模式 | ✅ |
| **M2** | 正文抽取（Readability 式主内容识别）+ `:full` 逃生口 | ✅ 本次 |
| **M3** | Edge 按需后端（Ctrl+E / --auto-browser）、Cookie 双向同步 | ✅ |
| **M4** | Cookie jar（登录态）、页内锚点原地跳转 | ✅ |
| **M5** | 输入行内编辑、表格 colspan/rowspan、锚点历史与前进后退、地址补全 | ✅ 本次 |
| **M6** | PNG 字符画（按需）+ 二维码 1:1 直读 | ✅ 本次 |

## 许可

MIT（同 v1）。
