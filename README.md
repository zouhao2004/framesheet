# 帧序拼图 FrameSheet

输入 X 平台视频链接，按设定频次逐帧截取画面，并按时间顺序排版成一张大尺寸合成图（联系表 / Contact Sheet）的网页应用。

当前版本：**v1.1.0（2026-12-30 发布）**。在 v1.0.0（真实 X 解析、预览、排版、导出、健壮性）基础上，新增**本地视频文件上传**（MP4/MOV/M4V/WebM，默认上限 500 MB、可在设置中调高）、**全局设置**（上传上限、默认截取/排版/导出参数）与**页面主题**（黑色 / 白色 / 自定义底图）。最新发布包：见 GitHub Releases（`framesheet-v1.1.0.zip`，SHA-256 见同名 `.sha256`）；v1.0.0 基线见 `docs/10`、`docs/11`，v1.1.0 增量见 `docs/12`、`CHANGELOG.md`。

## 界面预览

| 深色主题 · X 视频逐帧预览 | 浅色主题 |
| --- | --- |
| ![深色主题：X 视频逐帧预览](assets/screenshots/screenshot-dark.jpg) | ![浅色主题](assets/screenshots/screenshot-light.jpg) |
| **自定义底图主题** | **真实 X 视频导出样张（2952×1826 PNG）** |
| ![自定义底图主题](assets/screenshots/screenshot-custom.jpg) | ![真实 X 视频导出样张](assets/screenshots/export-sample.jpg) |

> 上图预览网格为演示模式的测试画面；`docs/09` 中包含真实 X 公开视频链接的端到端验证记录与导出样张。

## 快速开始

### Windows 一键启动（推荐）

双击项目根目录的 **`start.bat`**：会检查 Node.js、首次自动安装服务端依赖、启动服务并自动打开浏览器 <http://127.0.0.1:3000>。关闭黑窗口即停止服务。

> 注意：`web/index.html` 需要本地服务端支持，**不能直接双击打开**（直接打开会提示改用 `start.bat`）。仅想查看静态交互原型时可直接打开 `prototype/index.html`。

### 命令行启动

```bash
cd server
npm install
npm start          # 默认 http://127.0.0.1:3000（默认限流：resolve 10/min、任务 30/min、并发 预览 2 / 导出 1，按 IP）
# 或 npm run start:open（启动并自动打开浏览器）
```

启动后浏览器打开 <http://127.0.0.1:3000>：

- **X 视频**：粘贴任意 **公开的** X 视频帖子链接（`x.com` / `twitter.com`，`/用户名/status/帖子ID`）并点击「解析」，服务端经代理解析元数据、下载 MP4 到本地缓存并自动进入逐帧预览。
- **本地视频**：在「① 视频来源」切换到「本地视频文件」，点击或拖拽上传 MP4 / MOV / M4V / WebM（默认上限 500 MB，可在「设置」中调高），上传完成后自动探测并生成预览，后续排版/导出与 X 视频一致。
- **全局设置**：右上角「设置」可切换黑色 / 白色 / 自定义底图主题，调整本地上传上限、默认截取参数、默认排版/导出参数（持久化到 `server/data/settings.json`）；「使用说明」查看帮助。

### 出网 / 代理（真实解析必需）

服务端解析真实 X 链接需要出网访问：
- 优先读取环境变量 `RESOLVER_PROXY` → `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`（大小写均可，支持 `http://user:pass@host:port`）；
- 未设置时在普通 Windows 环境下尝试自动读取系统代理（WinINET `ProxyServer`，如 `127.0.0.1:7897`）；`RESOLVER_NO_PROXY=1` 可关闭自动探测；
- 均未检测到时直连。若你的系统已开代理但 `npm start` 日志显示“直连（未检测到代理）”（例如运行在禁止 `reg.exe` 的沙箱中），请显式指定，例如：

```bash
# Git Bash
RESOLVER_PROXY=http://127.0.0.1:7897 npm start
# PowerShell
$env:RESOLVER_PROXY="http://127.0.0.1:7897"; npm start
```

启动日志会打印：`解析模式: x · 数据源: fx · 出网代理: http://127.0.0.1:7897（env:RESOLVER_PROXY）`。

### 离线体验 / 演示模式

设置 `RESOLVER_MODE=demo`（或 `npm run start:test`）后不访问外网，使用内置 4 段演示视频与 4 条异常场景链接（页面显示「演示解析」区域）：

| 演示链接 | 内容 | 用途 |
| --- | --- | --- |
| `https://x.com/demo_creator/status/1834567890123456789` | 横屏 60 秒 | 主流程（默认每 5 秒 → 13 帧） |
| `https://x.com/coffee_lab/status/1834567890123456790` | 竖屏 30 秒 | 竖屏比例、末行对齐 |
| `https://x.com/design_class/status/1834567890123456791` | 超长 1 小时 02 分 | 默认间隔自动调整、`h:mm:ss` 标签 |
| `https://x.com/craft_live/status/1834567890123456792` | 竖屏超长 1 小时 02 分 | 自动降档 W-01、超限 E-14 |
| `…/status/1000000000000000003` ~ `…0006` | 异常场景 | E-03 私密 / E-04 无视频 / E-05 需登录 / E-06 解析超时 |

演示模式首次启动会自动生成演示素材（约 9 秒）；真实解析模式不生成演示素材，启动更快。

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | 3000 / 127.0.0.1 | 监听地址 |
| `DATA_DIR` | `server/data` | 运行期数据目录（真实解析视频缓存 `media/`、演示素材 `demo/`、封面、缩略图、导出大图、任务）；30 分钟 TTL 清理，删除目录可重置 |
| `RESOLVER_MODE` | `x` | `x`=真实 X 解析（默认）；`demo`=内置演示链接（离线体验/自动化测试） |
| `RESOLVER_SOURCE` | `fx` | 真实解析数据源（当前为公开解析服务 `api.fxtwitter.com`，可插拔；后续可替换为官方 API/自建解析） |
| `RESOLVER_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` | 未设置 | 解析器出网代理；未设置时普通 Windows 环境自动读取系统代理 |
| `RESOLVER_NO_PROXY` | 未设置 | `1` 时禁用 Windows 系统代理自动探测 |
| `UPLOAD_MAX_MB` / `UPLOAD_HARD_MAX_MB` | 500 / 4096 | 本地视频上传初始上限 / 设置可调硬上限（MB） |
| `THEME_BG_MAX_MB` | 5 | 自定义主题底图图片大小上限（MB） |
| `RESOLVER_MAX_BYTES` / `RESOLVER_PREFER_MAX_BYTES` | 512MB / 40MB | 单视频下载硬上限 / 清晰度优选软上限（默认优先 ≤1080p 且软上限内最高码率 MP4，否则取软上限内最高，再否则取最小；可用 `RESOLVER_PREFER_MAX_BYTES` 调速） |
| `RESOLVER_TIMEOUT_MS` / `RESOLVER_DOWNLOAD_TIMEOUT_MS` | 15000 / 120000 | 元数据请求超时（失败重试 1 次）/ 视频下载超时（失败最多重试 3 次） |
| `FFMPEG_PATH` / `FFPROBE_PATH` | npm 包内置 | 自定义 ffmpeg / ffprobe（生产建议固定 ≥ 6.x，服务端自动适配 `-fps_mode`/`-vsync`） |
| `RATE_RESOLVE` / `RATE_JOBS` | 10 / 30 | 每 IP 每分钟解析次数 / 创建任务次数（`0` 关闭） |
| `MAX_PREVIEW` / `MAX_EXPORT` | 2 / 1 | 每 IP 同时运行的预览 / 导出任务上限 |
| `TRUST_PROXY` | 未启用 | `1` 时客户端 IP 取 `X-Forwarded-For` 首项（仅置于可信反向代理后启用） |
| `TTL_MS` / `SWEEP_INTERVAL_MS` / `PREVIEW_TIMEOUT_MS` / `EXPORT_TIMEOUT_MS` | 30min / 60s / 30s / 120s | TTL 与超时（测试环境可缩短以注入验证） |
| `FAIL_FRAMES` | 未设置 | **仅测试/QA 用**故障注入：按输出帧序号强制失败（如 `1,3`），并强制走逐帧回退路径（禁止生产设置） |

## 工程结构

```
docs/                 项目文档（见下方文档索引）
prototype/            M0 可点击交互原型（静态，模拟数据）
poc/                  M1 技术验证与真实解析探测样张（out/xprobe/real-export*）
start.bat             Windows 一键启动（检查 Node/依赖 → 启动服务 → 打开浏览器）
server/               M2/M3/M4 服务端（Node HTTP + ffmpeg/ffprobe + sharp + undici）
  src/server.mjs       路由、静态托管、限流接入
  src/jobs.mjs         预览/导出任务、进度、取消、并发配额、失败帧占位/确认、TTL 清理
  src/media.mjs        探测、演示素材生成、批量抽帧、逐帧回退重试、占位格、SVG 叠加、合成导出
  src/resolver.mjs     链接规范化 + 演示解析器（demo）+ 真实 X 解析器（x）
  src/http.mjs         出网代理探测（环境变量/Windows 系统代理）与带超时 fetch/下载
  src/sampling.mjs     采样与排版规则（与契约一致）
  src/ratelimit.mjs    滑动窗口限流器
  src/config.mjs       配置与默认常量
  scripts/smoke.mjs            接口冒烟（33 项，demo 模式）
  scripts/robustness-test.mjs  健壮性测试（23 项，demo 模式；含限流/并发/失败帧/超时/TTL）
  scripts/start-test-server.mjs 测试模式启动（demo 解析 + 放宽限流与并发）
  scripts/start-app.mjs        一键启动并自动打开浏览器（start.bat 调用）
  scripts/feature-test.mjs     v1.1 功能测试（本地视频/设置/主题底图，20 项）
  src/settings.mjs             全局设置持久化（主题/上传上限/默认项）与主题底图管理
  scripts/x-adapter-check.mjs  真实 X 解析链路检查（需 x 模式 + 可出网）
web/                  前端单页应用（HTML + CSS + 原生 JS，无构建步骤）
```

## 验证

```bash
# 1) 真实 X 解析链路检查（需先以默认 x 模式启动服务且代理可用；约 10 秒）
cd server && npm run x-check -- "https://x.com/<用户>/status/<帖子ID>"

# 2) 健壮性测试（自行拉起隔离实例，demo 模式，无需预先启动服务；约 30 秒）
cd server && npm run robustness        # 23/23 通过（含限流/并发/失败帧/超时 E-13/E-15/TTL E-17）

# 2b) v1.1 功能测试（本地视频上传/上传上限设置/全局设置/主题底图；自行拉起隔离实例）
cd server && npm run feature           # 20/20 通过

# 3) 接口冒烟（demo 模式；终端 A 以测试模式启动，终端 B 运行）
cd server && npm run start:test        # 终端 A
cd server && npm run smoke             # 终端 B；33/33 通过

# 4) M1 PoC（本地素材；素材已生成可跳过 fixtures）
cd poc && npm run vectors && npm run extract && npm run export
```

已实测真实链接（3 条真实公开视频 + 错误样本）：

- `https://x.com/slater57649/status/2071498070030733437`（竖屏 576×1024 / 40.774s）：每 5 秒预览 10 帧，导出 PNG `2952 × 1826` 6.53MB；
- `https://x.com/NASASpaceflight/status/2090289388357886156/video/1`（横屏 1128×636 / 21.227s）：6 帧，导出 PNG `1000 × 941` 0.78MB；
- `https://x.com/SpaceX/status/2093477720638341395`（多视频帖，主视频 40.96s）：`hasMultipleVideos=true`，选中 720p/1080p 变体，导出 PNG `1488 × 1216` 2.33MB；
- 错误映射：不存在 → E-03、真实纯文字帖 → E-04、非 X → E-02；`x-check` 9/9 通过。

真实解析下载耗时受网络/代理到视频 CDN 的速率影响较大（实测约 6–65s），已加入元数据/下载重试与清晰度软上限策略。

手工走查故障注入（验证占位格与导出二次确认）：

```bash
# 终端 A（测试模式 + 第 2 帧强制失败）
cd server && FAIL_FRAMES=1 npm run start:test
```

浏览器打开首页 → 点击「横屏 60 秒」→ 预览第 2 格显示占位 `!` 并 Toast 提示 → 点击导出 → 出现"有 1 帧画面截取失败"确认视图 → 点击「继续导出（占位）」→ 成功下载含占位格的合成图。

## 当前限制与发布前事项

- 本地视频：仅支持浏览器上传（不支持填服务器路径），格式限定 MP4/MOV/M4V/WebM，大小受当前设置上限约束（默认 500 MB，可在设置中调高）；自定义主题按确认范围仅支持更换底图图片，不含逐色自定义；`prototype/` 静态交互原型不更新。
- 真实解析当前数据源为第三方公开解析服务 `api.fxtwitter.com`（`RESOLVER_SOURCE=fx`）：存在可用性/限流/隐私/平台条款风险，上线前需评审并优先替换为官方 X API 或自建解析微服务；仅获取公开帖子，不绕过登录/私密/地区限制。
- 受限/登录内容（E-05）、超 2 小时（E-09）、HLS-only（E-12）等尚无真实样本实测；真实解析首次下载耗时随网络波动较大。
- 仅在内置 Chromium（360/735/1440 视口）实测；Safari/Firefox、读屏与键盘全流程未专项回归；部分小触控目标（28px 芯片/22px 开关）待优化。
- 限流与任务状态为单进程内存实现，建议单实例部署；公网部署必须经网关加鉴权/限流（应用本身无账号体系）；多实例需共享存储与网关限流。
- Linux 部署需内置中文字体（如 Noto Sans SC）并配置 fontconfig；生产建议固定同源较新 ffmpeg/ffprobe 并通过 `FFMPEG_PATH`/`FFPROBE_PATH` 指定（详见 `docs/11-部署与发布说明.md`）。
- 其他 P1 功能（WebP 导出、预览大图、`?url=` 预填）不纳入当前版本，后续评估。
- 完整风险清单、验收结论与上线检查见 `docs/10-M4-系统测试与验收报告.md`、`docs/11-部署与发布说明.md`、v1.1.0 增量见 `docs/12`。

## 文档索引

| 文档 | 说明 |
| --- | --- |
| `docs/01-制作计划.md` | 里程碑、任务拆分、风险、执行记录 |
| `docs/02-项目文档.md` | 需求范围、功能模块、页面结构、截取/排版规则、导出、异常、验收标准（v1.8，含 §13 本地视频/设置/主题） |
| `docs/03-接口契约.md` | 接口、数据模型、错误映射、状态机、契约向量、v1.1 增量接口（v1.7） |
| `docs/04-视觉规范.md` | 色彩/字体/间距令牌、组件、动效、可访问性、v1.1 主题令牌与新增组件（§11） |
| `docs/05-原型说明与评审清单.md` | 原型场景、走查脚本、评审清单 |
| `docs/06-M1-PoC报告.md` | 抽帧精度、批量抽帧、合成导出实测结果与发现 |
| `docs/07-M2-MVP报告.md` | M2 交付内容、验收对照、接口差异与遗留事项 |
| `docs/08-M3-健壮性报告.md` | M3 失败帧占位、限流并发、焦点管理、缺陷修复与测试记录 |
| `docs/09-真实X解析接入与验证报告.md` | 代理定位、真实解析数据源调研、适配器实现、真实链接端到端验证与后续风险 |
| `docs/10-M4-系统测试与验收报告.md` | 超时/TTL/真实样本回归、最终验收对照、遗留风险与 v1.0.0 发布结论 |
| `docs/11-部署与发布说明.md` | 发布说明、运行环境、环境变量、Linux 部署指引、上线检查清单与回滚 |
| `docs/12-v1.1.0-本地视频与主题设置说明.md` | v1.1.0 增量功能：本地视频上传、全局设置、主题切换、接口与测试记录 |
| `CHANGELOG.md` | 版本变更记录（v1.1.0 / v1.0.0 发布说明与历史里程碑） |
