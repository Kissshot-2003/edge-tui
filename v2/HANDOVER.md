# edge-tui v2 · 交接文档

> 写给下一位接手的人（或下一个 AI 会话）。读完这一篇，你应该能在 10 分钟内跑起来，
> 30 分钟内知道每块代码为什么长这样，并且**不会重踩我们已经踩过的坑**。

---

## 0. 一句话现状

`C:\通用工程\edge-tui` 仓库的 **`v2` 分支**上，`v2/` 目录是一套**零运行时依赖**的无浏览器终端浏览器：
HTTP 取 HTML → 自研解析 → 语义重排 → ANSI 渲染；Edge 只在需要执行 JS 时按需启用。

- 代码在工作区，**未提交**（`git status`：`M README.md`、`M package-lock.json`、`?? v2/`、`?? .github/workflows/v2.yml`）
- 测试：**19 个套件 / 405 条断言**，本机全绿；其中 2 个套件需要 Edge，缺失时自动跳过
- 版本：`v2/package.json` → `2.0.0-alpha.8`
- 已跑通五个真实站点 + 真站点冒烟 + CI 冒烟（241 行 / 61.7MB）

```bash
cd C:\通用工程\edge-tui
node v2/run.mjs                      # 默认打开 news.ycombinator.com
node v2/run.mjs example.com          # 或直接给网址
node v2/run.mjs "搜索关键词"          # 无点号/含空格 → 走必应
node v2/tests/run-all.mjs            # 全量测试
```

---

## 1. 为什么会有 v2（先理解取舍，再看代码）

v1 的路线：**启动一只 headless Chromium**，用 CDP 把 DOM 里的文字抠出来再排版。
文字确实清晰了，但代价是读一篇维基要付一整只浏览器：

| | v1 | v2（HTTP 模式） |
|---|---|---|
| 单页耗时 | 8–11s（Chromium 冷启动） | 0.7–1.3s |
| 进程树峰值 | 1.1GB（16–17 个进程） | 63–75MB（单个 Node 进程） |
| 依赖 | Edge 必须存在 | 零运行时依赖 |

v2 的核心判断：**99% 的页面不需要执行 JS**，浏览器应该从「必需项」降级为「按需付费的升级项」。

被明确否定过的方案（不要再提第二次）：

1. **把界面全部 ASCII 化（字符网格降采样）**：网格装不下正文。6000 字的文章在 100×36
   的网格里最多显示 3600 字符，必然丢字。ASCII 只能用于装饰，不能用于正文。
2. **用内置 `fetch`（undici）抓页**：实测抓一个 243KB 页面，RSS 从 46.5MB 抬到 67MB
   （+20MB）；换成 `node:https` 只涨 7MB。为 13MB 不值得用语法糖。
3. **手写 JPEG 解码器**：600+ 行，容易出错色且难测；宁可让 JPEG 保持占位符。
4. **让 Edge 负责渲染/截图/输入**（v1 路线）：这就是我们要摆脱的东西。

---

## 2. 快速上手（按顺序做这三件事）

**① 跑一次全量测试**（不要先读代码，先确认环境是好的）：

```bash
node v2/tests/run-all.mjs
```

预期：`全部 19 个套件通过`。没装 Edge 时会看到两行「跳过（没找到 Edge/Chrome）」，属于正常。

**② 看一页的真实输出**（不需要 TTY）：

```bash
node v2/run.mjs --dump --stats --out=C:\Temp\a.txt https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Overview
```

然后看 `C:\Temp\a.txt.stats`（耗时/行数/链接/RSS）和 `a.txt`（纯文本）。
> 为什么用 `--out` 而不是 `>` 重定向：PowerShell 会把子进程的 UTF-8 字节按 GBK 解码再用
> UTF-8 重写，中文全变乱码。这是本项目**第一个环境级坑**，见 §8.4。

**③ 用 TUI 走一遍主路径**：

```bash
node v2/run.mjs https://www.solidot.org
```

按键：`j/k` 滚动 → `Tab` 选中 → `Enter` 打开 → `i` 输入（表单）→ `/` 查找 → `?` 帮助。
开图片：`:images`；跑 JS：`Ctrl+E`；书签 `B`，列表 `:b`。

---

## 3. 目录与模块职责

```
v2/
├── run.mjs             1547  主程序：参数、事件循环、屏幕装配、状态机、标签页、命令
├── package.json          24  scripts / bin（无 dependencies）
├── README.md            171  用户文档（用法、键位、实测、限制、路线）
├── HANDOVER.md                ← 本文件
├── src/
│   ├── html.js          349  容错 HTML tokenizer + 栈式树构建（隐式闭合/实体/raw text）
│   ├── box.js           955  DOM 树 → 语义块；含正文抽取（Readability-lite）与表单/表格
│   ├── flow.js          329  语义块 → 终端行（CJK 折行、悬挂缩进、表格、图片位）
│   ├── term.js          171  ANSI 渲染 + 行级 diff（24-bit 色 + 粗/斜/下划线）
│   ├── keys.js          309  终端输入解码（方向键/修饰键/括号粘贴/SGR 鼠标）
│   ├── mouse.js         172  SGR 鼠标解析 + 渲染格命中判定
│   ├── net.js           254  node:https + gzip/br/deflate + GB18030 嗅探 + ETag + 二进制抓取
│   ├── cookies.js       267  Cookie jar（域/路径/Secure/过期）+ 落盘 + 浏览器回灌
│   ├── store.js         206  书签/历史（state.json）、会话（session.json）、偏好（prefs.json）
│   ├── form.js           33  GET query 拼装 / POST 编码（纯函数）
│   ├── edit.js           49  行内编辑：按码点移动/插入/删除
│   ├── suggest.js        36  地址栏补全（包含匹配、去重）
│   ├── url.js            29  锚点解析（百分号解码 / 同文档判断）
│   ├── png.js           134  最小 PNG 解码（8-bit / 调色板 / 非隔行）
│   ├── image.js         120  降采样 + 半格字符画（1 字符 = 1 列 × 2 像素）
│   ├── qr.js            151  二维码 1 模块 = 1 字符（移植自 v1，改为直接吃 RGBA）
│   ├── hydrate.js        75  图片水合：下载 → 解码 → 二维码/字符画
│   └── browser.js       315  Edge 后端：跑 JS → 取 outerHTML（不做渲染/截图）
└── tests/                    19 个回归套件 + 9 个辅助脚本，见 §9
```

分层原则：

- **纯函数进 `src/`**（`form/edit/suggest/url/png/image/qr`），可以直接单测，不碰终端也不碰网络。
- **网络与磁盘各有一层**（`net/cookies/store`），UI 不直接碰 `fs`/`https`。
- **`run.mjs` 只做编排**：事件 → 状态 → 渲染。它现在偏大（见 §12），但边界是清楚的。

---

## 4. 两条数据管线

### 4.1 HTTP 模式（默认）

```
fetchPage (net.js, 带 Cookie/304)
   → decodeBody（UTF-8 / GB18030）
   → parseHTML（html.js）
   → analyzeContent + extractBlocks（box.js，含正文抽取）
   → layoutDetailed（flow.js，含 fieldText / imageFor 回调）
   → createTerm().render（term.js，行级 diff）
```

关键点：

- `parseHTML` 只保留 30 来个会影响阅读的属性（`href/src/alt/class/style/hidden/colspan…`），
  其余当场丢弃 —— 大页面上这能省掉一半节点内存。
- `extractBlocks` 按**文档顺序**出块，不做 CSS 盒模型（终端里 `x/y/w/h` 没有意义）。
- `layoutDetailed` 返回 `{ lines, blockStart }`，后者用于锚点跳转。
- `term.render` 只重绘变化的行（行级 diff），滚动/查找不产生整屏写入。

### 4.2 Edge 模式（按需）

```
Ctrl+E / --auto-browser / --browser
   → browser.js: 启动 headless Edge（临时 profile）→ Target.createTarget
   → Network.setCookies（把 jar 灌进去）→ 等正文稳定
   → Runtime.evaluate("document.documentElement.outerHTML")
   → Network.getCookies（把浏览器新种的 Cookie 收回 jar）
   → 回到 4.1 的 parse/extract/layout/render
```

Edge 在这里**只是一个「会跑 JS 的 HTML 抓取器」**，不负责渲染、不负责截图、不负责输入。

判据（`loadPage` 里）：文字 < 60 且（有 `<script>` 或 HTML > 8KB），或文字 < 200 且脚本 ≥5 且 HTML > 40KB。
`--auto-browser` 才自动升级；默认只提示「按 Ctrl+E」。

### 4.3 图片（默认关闭，`:images` 开启）

```
extractBlocks 阶段：图片 → 单张图独占块时标记 block.media = {src, alt, w, h}
:images        → hydrateMedia（并发 4）→ decodePng → qrFromRgba? → qrToCells : renderArt
               → relayout（layout 的 imageFor 回调命中时输出字符画 + 图注）
```

限额：单张 2MB、每页 12 张、4MP 解码、缓存 24 张、最多 72 列 × 22 行。

---

## 5. 运行时状态与持久化

`run.mjs` 里只有一个 `state` 对象（约 25 个字段）；`state.tabs[]` 是**快照数组**，
当前标签就是 `state` 本身（切换 = `saveTab()` + `Object.assign` + `restoreTab()`）。

需要特别记住的字段：

| 字段 | 含义 |
|---|---|
| `focus` | `{kind:"link"|"field", id}`，Tab 在链接与输入框之间循环 |
| `focusOrder` | 由 `indexLines()` 从渲染行反推出来的文档顺序 |
| `anchorLine` | 标题 id → 行号（`:full` / 重排后重建） |
| `imagesOn` / `fullPage` | 全局偏好，来自 `prefs.json` |
| `renderMode` | `"http"` / `"edge"`（标题栏 `⚡` 标记） |
| `tab.page` | 页面数据；`null` + `url` 有值 = 会话恢复出来的懒标签 |

数据文件（`EDGE_TUI_DATA_DIR` 可覆盖默认目录）：

```
%LOCALAPPDATA%\edge-tui-v2\
├── state.json     {version, bookmarks[], history[]}   写：800ms 防抖 + 退出 flush
├── session.json   {tabs[{url,title,scroll}], active}  写：退出 / 切标签 / 开关标签
├── prefs.json     {imagesOn, fullPage}                写：开关时立即
└── cookies.json   Cookie 数组（mode 0600）            写：800ms 防抖 + 退出 flush
```

四个文件互相独立，坏任何一个都有兜底（`load` 里 try/catch 回默认值，`test-store` 覆盖了坏 JSON）。

---

## 6. 关键设计与取舍（改代码前先读这段）

1. **不做 CSS 盒模型**。按标签 + ARIA 定级、按文档顺序出块。代价是丢多栏/绝对定位，
   换来零浏览器依赖。任何「加一点 CSS 支持」的冲动都要先问：收益配得上复杂度吗？
2. **站点外壳先扔掉**。`nav/header/footer/aside`、`role=navigation`、样板 class
   （`ad/newsletter/cookie/sidebar…`）、无障碍工具类（`sr-only/visually-hidden`）。
   这是「打开像导航」的头号原因。
3. **正文抽取是统计启发式**（Readability-lite）：文字×0.22 + 段落×45 + 标点×3 + 标签加分
   − 链接密度×文字；再**下钻**（子候选承载 ≥55% 文字就继续往里走）；只在「副栏 ≥15%」
   且候选 ≥200 字/≥20% 占比/链接密度 ≤50% 时才裁。`:full` 是逃生口。
4. **浏览器按需付费**。默认不启动；空壳页给提示。Edge 的实测代价是 **1.1–1.3GB / 8–10s**，
   复用后 1–3s，空闲 30s 自动释放。这个数字要写进任何宣传里，别美化。
5. **输入按码点**（`Array.from`）而不是 UTF-16 码元。否则在 emoji 上退格会删半个代理对，
   屏幕上出现 `�`，请求照发。
6. **二维码 1:1**，绝不降采样。识别失败就退化成字符画；照片/图标用三个定位角做硬校验。
7. **字段 = 表单里的控件**。不在 `<form>` 里的 React 按钮/搜索框只渲染成暗色文字，
   不进 Tab 顺序 —— 否则满页「死按钮」。
8. **同文档导航不重新抓页**（锚点、回到同一 URL）：只挪滚动、写一条历史。
   注意：`restoreLastSession` / 懒标签加载前必须把 `state.url` 清空，否则会被这条快路径吞掉。

---

## 7. 里程碑与当前能力

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M0 | HTTP + 解析 + 语义重排 + 滚动/链接/查找/历史 | ✅ |
| M1 | 表单（GET/POST 搜索）、多标签、书签历史落盘、命令模式 | ✅ |
| M2 | 正文抽取（Readability-lite）+ `:full` | ✅ |
| M3 | Edge 按需后端 + Cookie 双向同步 | ✅ |
| M4 | Cookie jar（登录态）+ 页内锚点 | ✅ |
| M5 | 光标编辑、表格 colspan/rowspan、锚点历史、地址补全 | ✅ |
| M6 | PNG 字符画 + 二维码 1:1 | ✅ |
| M7（未做） | 见 §13 | — |

能力边界（写文案时别越界）：不执行 JS（除非升级）、不支持登录态以外的浏览器特性、
JPEG/WebP/GIF 不渲染、单图块才画图、无选区/无撤销、无扩展。

---

## 8. 血泪坑清单（**最重要的一节**）

每条都真的发生过，格式：现象 → 根因 → 修法。

### 8.1 所有行一起变长

**现象**：列表第二行开始，每一行都重复整段文本，且 `w` 暴涨到数百。
**根因**：`wrapInto` 的续行缩进 run 是**同一个对象**，`push()` 会把同款式 run 就地合并
（`last.t += run.t`），于是缩进对象被第一行写脏，后面所有行共享它。
**修法**：每行用 `mkLead()` 新建 run 对象。**任何返回行/块的函数都不能共享可变 run。**

### 8.2 表格塌成兄弟节点

**现象**：`<tr><td>a<td>b<tr>...` 解析出 4 个兄弟 tr，表格渲染为空。
**根因**：隐式闭合表里 `td` 被写成会关闭 `tr`。
**修法**：`CLOSES.tr = ["tr","td","th"]`，`CLOSES.td = ["td","th"]`（td 不关 tr）。

### 8.3 `node --check` 报 shebang 错

**现象**：`node run.mjs` 能跑，`node --check run.mjs` 报 `SyntaxError: #!/usr/bin/env node`。
**根因**：PowerShell 的 `Set-Content -Encoding UTF8` 会写 BOM；BOM + shebang 让检查器不认。
**修法**：`tests` 外有个一次性脚本思路：读字节，前缀 `EF BB BF` 就去掉。
**新文件请用 Write 工具写，避免 PowerShell 重写。**

### 8.4 中文全变乱码

**现象**：`node run.mjs --dump x > out.txt` 后打开是 `锟斤拷`。
**根因**：PowerShell 管道用控制台代码页（GBK）解码子进程输出，再用 UTF-8 重写 → 双重编码。
**修法**：**始终用 `--out=<file>` 让 Node 自己写**；或 `[Console]::OutputEncoding = [Text.Encoding]::UTF8`。
TUI 本身不受影响（Node 在 TTY 上用 WriteConsoleW）。

### 8.5 PowerShell 把 `node -e "..."` 的引号吃掉

**现象**：`node -e "import x from './a.js'"` 变成 `import x from ./a.js`，语法错。
**根因**：PowerShell 5.1 向原生程序传参时会剥离内层双引号。
**修法**：把脚本落到 `.mjs` 文件再跑；或用 here-string + 单引号。本项目所有临时脚本都这么做。

### 8.6 会话恢复/懒标签得到空页

**现象**：带 `session.json` 启动，页面空白，footer 显示「0链接」。
**根因**：还原时先恢复了 `state.url`，随后 `load(url)` 命中「同文档导航」快路径 → 不抓页。
**修法**：加载前 `state.url = ""`（并清 history/hidx），再用 `scrollTo` 传回位置。

### 8.7 CI 冒烟本地必超时

**现象**：`ci-smoke` 起本地 HTTP 服务 + `execFileSync` 调 dump，子进程 15s 超时。
**根因**：`execFileSync` **阻塞本进程事件循环**，同进程里的 HTTP 服务没法应答。
**修法**：改 `spawn` + Promise。**任何「进程内起服务 + 调子进程」的组合都不能用同步执行。**

### 8.8 SPA 只渲染出 6 行（掘金）

**现象**：Edge 模式拿到首帧空壳。
**根因**：等稳定判据是「`innerText.length` 连续两次不变」，而首帧本来就是 0，稳定即返回。
**修法**：`len > 0` 才算稳定，最少等 900ms；6s 仍为 0 才放弃。现在掘金 257 行。

### 8.9 `--full` 对 dump 无效

**现象**：`--dump --full` 和 `--dump` 行数一样。
**根因**：`runDump` 和 TUI 是两处调用 `loadPage`，只给 TUI 传了 `full`。
**修法**：两处都传。**新增 CLI flag 时 grep 一遍所有 `loadPage(`。**

### 8.10 字段显示成 `[ ]`

**现象**：空搜索框只渲染一个空格宽的 `[ ]`。
**根因**：字段占位文本被排版层当普通文本，按 `/\s+/` 拆词后空格折叠。
**修法**：字段 run 标 `raw: true`，空格算内容；空值显式渲染 `[ 输入 ]`。

### 8.11 GitHub 有 7 个「点了没反应」的焦点

**现象**：Tab 一路经过 Go to file / Code / View all files，全无反应。
**根因**：React 把按钮做成 `<button>` 但不在 `<form>` 里，被当成可提交字段。
**修法**：`inForm` 判断；无表单控件只渲染成暗色文字（字段数 7 → 0）。

### 8.12 提示永远看不到

**现象**：`:images` 的「Tab 补全」被右下角的 `73KB 20ms` 盖住。
**根因**：`if (state.status) right = state.status` 无条件覆盖。
**修法**：状态只在 `mode === "page"` 时覆盖。

### 8.13 example.com 被误判成 JS 空壳

**现象**：短页面弹出「可能依赖 JavaScript」。
**根因**：起初用「文字 < 80 字」判空壳。
**修法**：改成「低文字 + 有 script / HTML 很大」；静态短页（example.com）不再触发。

### 8.14 正文抽取永远不生效

**现象**：`analyzeContent` 总是返回「不裁剪」。
**根因**：外层 wrapper 文字最多，按分数永远赢；而且 `nav/footer` 在统计阶段已被跳过，
剩下可扔的副栏 <15%。
**修法**：加**下钻**（子候选 ≥55% 父级文字就继续往里走）。修完 Solidot 83%、开源中国 71%。

### 8.15 Edge `--single-process` 让 CDP 连不上

**试过**：想省内存加 `--single-process` + `--no-zygote` → `连接 CDP 失败: WebSocket error`。
**结论**：回滚。最终组合是 `--headless=new` + `--renderer-process-limit=1`
+ `--js-flags=--max-old-space-size=192`，实测 1.1–1.3GB 已是下限。

### 8.16 字符画的 run 数爆炸

**现象**：一张 72×22 的图产生上千个 run，绘制变慢。
**根因**：每个像素一个新数组，按**引用**比较颜色永远不相等。
**修法**：`sameColor()` 按 RGB 值比较后合并；`bg` 比较前归一化 `null/undefined`。

### 8.17 测试里的「同帧文本等不到」

**现象**：`waitFor(/图片测试/)` 成功后再 `waitFor(/\[图: 色块图\]/)` 超时，但内容明明在输出里。
**根因**：`waitFor` 命中后把 `cursor` 推到 `out.length`，把同一帧里**后面的文本**一起吞掉了。
**修法**：等**较晚出现**的那个模式；或记录 `mark = out.length` 再切片断言。
（这是测试脚手架的语义，不是产品 bug。）

### 8.18 PowerShell 做多行替换时静默失败

**现象**：`Get-Content -Raw ... .Replace(多行)` 没生效，代码没变。
**根因**：行尾（CRLF/LF）或转义不匹配，`.Replace` 找不到就原样返回，不报错。
**修法**：多行改动**用 Edit 工具或重写整个文件**；PowerShell 只用来做单行确定替换。

---

## 9. 测试地图

| 套件 | 断言 | 覆盖 |
|---|---|---|
| test-html | 27 | 隐式闭合 / 实体 / raw text / 游离结束标签 / 属性 |
| test-box | 50 | 外壳丢弃 / 链接绝对化 / 列表 / 表格 colspan·rowspan / 隐藏 / 表单 |
| test-extract | 18 | 副栏裁剪 / 全文模式 / 列表页与短页不误裁 / 下钻 |
| test-flow | 25 | 行宽不溢出 / CJK 折行 / 悬挂缩进 / 标点禁则 / 锚点起始行 |
| test-net | 29 | gzip / 304 / GB18030 / 重定向 / 非网页拒绝 / Cookie 往返 / 二进制抓取与上限 |
| test-form | 27 | 字段提取 / 占位 / 参数收集 / GET 拼装 / POST 编码 |
| test-store | 24 | 历史去重与上限 / 书签切换 / 落盘重读 / 偏好 / 坏文件兜底 |
| test-url | 13 | 百分号解码 / 同文档判断 / 非法编码兜底 |
| test-edit | 27 | 码点移动 / 插入删除 / emoji 不切坏 / 光标渲染 |
| test-suggest | 10 | 包含匹配 / 去重 / 顺序与上限 |
| test-cookies | 32 | 域/路径/Secure/过期匹配 / 落盘 / 浏览器回灌 / 上限 |
| test-png | 32 | 5 种滤镜 / 坏文件 / 隔行拒绝 / 尺寸上限 |
| test-image | 23 | 盒平均 / 半格拼接 / 透明处理 / 尺寸限制 |
| test-qr | 15 | 21×21 识别 / 定位角校验 / 照片不误判 / 单元格输出 |
| test-tui | 14 | 启动→锚点→补全→光标编辑→搜索→标签→查找→书签→退出 |
| test-images | 10 | `:images` 开关 / 字符画+二维码 / 偏好跨进程 |
| test-session | 15 | 标签+滚动恢复 / 懒加载 / 查找从当前位置 |
| test-browser | 7 | Edge 跑 JS / 注入 Cookie / 回收 Cookie / 实例复用（**需 Edge**） |
| test-upgrade | 7 | 自动升级 / 静态页不升级 / 干净退出（**需 Edge**） |

辅助脚本（不参与回归）：

```bash
node v2/tests/live-bench.mjs [outDir]    # 5 站点：墙钟/管线/行数/链接/RSS
node v2/tests/mem-profile.mjs <url>      # 分阶段 heap/rss（--expose-gc 更好）
node v2/tests/compare-trim.mjs <url...>  # 自动 vs 全文 行数对比
node v2/tests/check-anchors.mjs <url>    # 页内锚点命中率
node v2/tests/smoke-real.mjs <url>       # 真站点 TUI 冒烟
node v2/tests/ci-smoke.mjs               # CI 用整条 CLI 冒烟
node v2/tests/save-html.mjs <url> <file> # 抓原始 HTML（排障用）
```

写新测试的约定：

- 文件名 `test-*.mjs`，自带 `ok/eq` 计数，末尾打印 `<套件>: N 条通过`；
- **不依赖外网**：需要页面就 `http.createServer` 起本地服务；
- 需要 Edge 的套件必须在开头 `if (!findEdge()) { console.log("跳过…"); process.exit(0) }`。

CI：`.github/workflows/v2.yml`（Ubuntu + Windows），`EDGE_TUI_EDGE_PATH=/nonexistent/edge`
强制跳过 Edge 套件，再跑 `ci-smoke`。

---

## 10. 性能与资源（复现方法）

```bash
node v2/tests/live-bench.mjs C:\Temp\bench     # 需要外网，结果看量级不看小数
```

实测（同机、同日）：

| 站点 | v1 墙钟 / 峰值 | v2 墙钟 / RSS | 行数 |
|---|---|---|---|
| example.com | 8.7s / 1070MB | 1.3s / 63MB | 2 |
| MDN《HTTP 概述》 | 8.2s / 1126MB | 0.7s / 70MB | 226 |
| GitHub 仓库页 | 11.2s / 1199MB | 1.05s / 74MB | 998 |
| Solidot 首页 | 8.2s / 1096MB | 0.7s / 69MB | 419（`--full` 515） |
| nodejs.org/zh-cn | 8.6s / 1189MB | 1.7s / 66MB | 97 |

内存构成：**46MB 是 Node 空进程**，+8MB 是 HTTP/TLS 栈，页面数据 10–20MB。
所以「再压到 60MB 以下」的空间不在代码里。

Edge 模式：冷启 8–10s、进程树 1.1–1.3GB；实例复用后每次 1–3s；空闲 30s 自动杀。
图片模式：Solidot 11 张图，行数 419→751，RSS +6MB。

---

## 11. 安全与隐私

- **Cookie 明文落盘**（`cookies.json`，0600）。和 `curl` 的 cookie jar 同性质；
  文档里已明确提示，没有钥匙串集成。`:cookies clear` 可一键退出登录。
- Edge 用**临时 profile**（`%TEMP%\edge-tui-v2-edge-*`），退出/空闲时删除，不碰用户日常配置。
- 不执行 JS 时不加载任何脚本、不发子资源请求（图片仅在 `:images` 时按需抓）。
- UA 伪装成桌面 Edge 130（很多站点对无 UA 请求直接 403）。
- 没有遥测、没有外连（除你访问的站点和 `cn.bing.com` 搜索）。

---

## 12. 技术债与风险（按优先级）

1. **`run.mjs` 1547 行**，状态全在一个闭包里，改一处要读全文件。
   建议拆：`state.js`（store + 快照）、`screen.js`（header/footer/body/tabBar）、
   `keys.js`（mode 分派）、`tabs.js`（会话/懒加载）。**拆分前先确认测试全绿**，拆完再跑一遍。
2. **正文抽取是启发式**：靠统计量，偶尔多切/少切；`class` 哈希化的站点仍然吃力。
   可考虑：站点规则表（可选）、Readability 的兄弟节点合并。
3. **表格样式信息丢失**（对齐/宽度），超宽表格退化为折行。
4. **输入只有光标，没有选区**（Shift+方向键未实现），多行 textarea 仍是单行编辑。
5. **图片只支持 PNG**，JPEG/WebP 是占位。若要做，建议上 WASM 解码器（如 `jpeg-js` 的
   WASM 分支或引入一个 40KB 的纯 JS 解码器）并保持「按需加载」。
6. **会话恢复不存表单值/查找词**（有意为之，进程内的东西不持久化）。
7. **无撤销/无标签恢复栈**（`Ctrl+Shift+T` 未实现）。
8. **没有站点级禁用清单**（例如某些站点永远走 Edge）。

---

## 13. 路线图（M7+ 候选，按收益排序）

| 候选 | 价值 | 成本 |
|---|---|---|
| 拆 `run.mjs` + 补 CONTRIBUTING | 维护性 | 中（纯结构） |
| 提交 + 让 CI 真跑一次（含 Windows/Ubuntu） | 交付闭环 | 低 |
| `Ctrl+Shift+T` 重开关闭的标签 | 习惯 | 低 |
| 输入选区（Shift+方向键）与多行框 | 表单体验 | 中 |
| 站点规则表（哪些站永远 Edge / 哪些 class 忽略） | 正文质量 | 中 |
| JPEG/WASM 解码 | 图片覆盖 | 中高 |
| 打包（npm bin / scoop manifest） | 分发 | 低 |
| 性能：把 `find` 的逐行扫描改成预建索引 | 大页搜索 | 低 |

---

## 14. 交接检查清单

- [ ] `node v2/tests/run-all.mjs` 19 套件全绿（记录 Edge 是否可用）
- [ ] `node v2/run.mjs` 能打开默认页；`:images`、`Ctrl+E`、`:full` 各试一次
- [ ] 看一眼 `%LOCALAPPDATA%\edge-tui-v2\` 四个文件是否都能正常读写
- [ ] 确认没有遗留的 `msedge` 子进程（`Get-Process msedge` 里只应有你自己的浏览器）
- [ ] 决定提交策略：`v2/` + `.github/workflows/v2.yml` 一起提交，`README.md` 顶部 v1/v2 指引保持
- [ ] 若要发版：`v2/package.json` 的 `files` 已含 `run.mjs/src/README.md`；`bin` 指向 `run.mjs`

---

## 15. 附录：命令与环境变量速查

```bash
# TUI
node run.mjs [url|搜索词] [--full] [--auto-browser] [--tty]
# 非交互
node run.mjs --dump [--stats] [--out=file] [--width=N] [--full] [--images] [--browser] URL
node run.mjs --links URL
```

| 环境变量 | 作用 |
|---|---|
| `EDGE_TUI_DATA_DIR` | 覆盖数据目录（测试必须用） |
| `EDGE_TUI_EDGE_PATH` | 指定 Edge/Chrome；指向不存在路径可禁用 Edge 套件 |
| `EDGE_TUI_NO_MAIN` | 设为 1 时 import `run.mjs` 不会启动主程序（给诊断脚本用） |

```bash
# 测试与体检
node v2/tests/run-all.mjs
node v2/tests/test-tui.mjs          # 单个套件
node v2/tests/ci-smoke.mjs
```

写代码时请遵守：

- **零运行时依赖**（devDependencies 也不加；PNG/二维码都是自己解的）
- **中文注释解释「为什么」**，不写「是什么」
- 纯函数放 `src/`，可单测；UI/IO 编排放 `run.mjs`
- 新增 CLI flag：两处 `loadPage(` 都要传，`--help` 要加一行
- 新增数据字段：四份存储各自独立，默认值必须能兜住旧文件
