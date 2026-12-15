# WindLite — 轻量开源终端（WindTerm 平替）

WindTerm 主程序并不开源（仓库只有部分组件），本项目是参照其功能自研的开源替代品，
全部组件 100% 开源，目标内存占用 ~100-150MB（对比 Electron 方案 350MB+）。

## 技术栈

| 层 | 组件 | 协议 |
|---|---|---|
| UI 渲染 | Edge WebView2（系统自带） + xterm.js 5.5 | MIT |
| 终端后端 | Python + aiohttp | Apache-2.0 |
| SSH/SFTP | paramiko | LGPL-2.1 |
| 本地终端 | pywinpty (ConPTY) | MIT |
| 串口 | pyserial | BSD-3 |
| Zmodem | zmodem.js | Apache-2.0 |
| 托盘图标 | pystray + Pillow | LGPL-3.0 / MIT-CMU |

## 功能

- **多标签终端**：SSH / 本地 PowerShell·CMD·PowerShell 7·WSL / 串口；标签可拖拽左右移动排序
- **彩色 shell（Ubuntu 风格）**：默认开启——新建 SSH（bash）会话时自动套用彩色提示符（绿色 `user@host` + 蓝色路径）与 `ls`/`ll`/`grep` 彩色别名；只在当前会话内生效，不修改远端文件（已有彩色提示符的机器保持原样），可在「设置 → 终端」关闭
- **会话管理**：分组、保存、双击连接（数据存 `~/.windterm-lite/sessions.json`）
- **断线重连保留历史**：会话结束后点「重新连接」，上次的终端输出（含颜色）会原样保留，用 `上次输出 · 已重新连接` / `新会话` 分隔线标出断点，不会像新标签那样清屏；重连前先清空当前屏幕（旧输出仍在回滚区），远端 BMC/BIOS banner 用绝对光标重绘时不会和残留内容交错错位
- **MobaXterm 式断线处理**：会话结束/连接断开时不弹遮罩，历史输出仍可上下滚动、选中复制；按 `R` 重连（其余按键一律忽略，误按 Ctrl+W 不会关掉标签），底部提示条也可点「立即重连 / 关闭标签」
- **左侧栏三标签**（MobaXterm 式）：🕘 历史会话 / 📁 目录 / ⚡ 宏命令——SSH 连接后自动切到「目录」标签，实时跟随终端 `cd`
- **宏命令便签**（侧栏「⚡ 宏命令」）：保存常用命令，支持名称/多行命令/搜索，点击即可填入或直接执行（可设置是否自动回车），▶ 强制执行；右键终端选中内容可「保存选中为宏命令」；数据存 `~/.windterm-lite/macros.json`
- **SFTP 目录浏览器**（内置于侧栏「目录」标签）：浏览/上传(含拖拽+进度)/下载/重命名/删除/新建目录；目录列表支持多选（单击单选、Ctrl 追加/取消、Shift 连选、Ctrl+A 全选、Esc 取消、Delete 删除）后批量下载与批量删除；双击文本文件直接在浏览器里打开编辑器（查找/替换、区分大小写、Ctrl+S 保存回远端，保留原编码与换行符），二进制或超大文件仍走下载
- **快速连接**：侧栏 `user@host[:port]` 一行连接
- **SFTP 浏览器**（SSH 会话，**终端左侧面板**）：浏览/上传(含拖拽+进度)/下载/重命名/删除/新建目录
- **自动检查更新 / 一键更新**：启动时自动查询 GitHub / Gitee 的最新 Release，比较版本号；发现新版本后标题栏出现「新版本」按钮，可查看更新说明、跳转发布页，或点击「一键更新」自动测速选择 GitHub / Gitee 中更快的下载源、下载安装包并静默安装重启；设置里可手动检查并关闭自动检测（`GET /api/update/check`、`POST /api/update/install`）
- **系统托盘图标**：运行中托盘区常驻 WindLite 图标（菜单：打开 WindLite / 退出）；默认关闭浏览器标签页后约 15 秒程序自动退出（托盘图标随之消失）；`--resident` 常驻模式下关掉网页后服务继续在后台待命，下次点快捷方式直接开标签页（右键托盘「退出」或 `WindLite.exe --quit` 才退出）
- **低内存占用**：空闲时自动裁剪工作集（任务管理器中约 2-6MB）；paramiko/pyserial 懒加载（不用 SSH/串口时省约 12MB）
- **固定端口 + 单实例 + 标签去重**：固定使用 11833 端口（被占则回退随机），服务重启后原标签页自动恢复；重复启动/重复开页只保留一个完整标签（其余转为约 1-2MB 的待机页）；服务退出后标签页自动释放终端内存转为待机页等待恢复
- **桌面快捷方式 WindLite**：双击后——服务已在运行则直接开一个新标签页连上；未运行则后台启动（无控制台窗口）并自动打开浏览器
- **服务器监控**（📊）：SSH 会话底部监控条——CPU/网络/内存/Swap/磁盘进度条卡片 + 负载/运行时间，每 3 秒经侧通道采样（读远端 `/proc` 与 `df`，无额外依赖、终端无感知）；网络条按近期峰值自适应量程，≥75% 变黄、≥90% 变红；文件上传/下载在底部「文件传输」面板显示进度条（百分比/大小/速度，开始时自动弹出）
- **跟随终端目录**（默认开启，无感实时）：SSH 连接后立即开始跟踪，侧栏「目录」标签每 2 秒经后端侧通道探测 shell 真实 cwd（读取远端 `/proc`，不注入命令、不依赖提示符格式），`cd` 后自动切换；探测不可用时自动回退提示符解析；底部状态栏实时显示当前目录；面板中手动浏览（含 `..` 返回上级）会暂时关闭跟随，终端 `cd` 到别的目录后自动恢复，或点 📍 手动恢复；拖文件到终端会弹窗确认目标目录（预填当前目录）
- **传输管理器**：并发传输、进度/速度、可取消（取消上传自动清理远端残留）、拖拽到终端即上传
- **Zmodem**：远端 `rz`/`sz` 自动识别，弹窗选文件、自动落盘
- **AI 助手**（🤖 按钮）：
  - 支持 **OpenAI 兼容 API**（DeepSeek / GLM / 通义 / Kimi / 豆包 / OpenAI…）或 **本地 opencode** 两种模式
  - 描述任务 → AI 自动在当前会话执行命令 → 分析输出 → 汇报结果（最多 8 步）
  - **目标终端可选**：面板顶部下拉框选择 AI 在哪个终端执行（默认跟随当前标签），也可在输入框用 `/use` 查看列表、`/use 2` 或 `/use 主机名` 切换、`/use 0` 恢复跟随；目标标签带 🤖 标记
  - 默认执行命令前弹确认（可在设置关闭）；自动附带终端最近 120 行作为上下文
- **完整输出不丢失**：串口 / BIOS / SOL 长日志——回滚行数默认 20000（可调到 200000），另在后台保留本会话完整字节记录（≤16MB），💾 或 Ctrl+Shift+S 随时保存为日志文件（自动去除 ANSI 控制符、带标签名和时间戳文件名）
- **终端搜索（Ctrl+Shift+F）**：匹配高亮 + 计数（第 N/共 M 处）、上一个/下一个、可切换区分大小写
- **显示异常自动修复**：会话结束/断开时自动退出备用屏并复位光标/颜色/键盘模式；ipmitool SOL、BIOS Setup 等退出后若显示错乱，Ctrl+Shift+R 或右键「重置终端显示」一键恢复
- 搜索（Ctrl+Shift+F）、复制粘贴（Ctrl+Shift+C/V）、字号（Ctrl+=/-/0）
- 断线检测 + 一键重连/重新附加；关闭页面后服务进程自动退出

## 安装（推荐）

```powershell
dist\WindLite-1.0.1-setup.exe     # 双击安装；或 --verysilent 静默安装
```

- 装到当前用户目录（`%LOCALAPPDATA%\Programs\WindLite`），**不需要管理员权限**，不写系统目录
- 安装向导为**简体中文**（可在向导首屏切到 English）
- 自带 Python 运行时与全部依赖（paramiko / pywinpty / pyserial / Pillow 等），**目标机器无需装 Python**
- 安装时可选：
  - 创建桌面快捷方式
  - **开机后台常驻** —— 推荐开启。登录后托盘常驻一个约 2-3MB 的进程，之后每次双击
    只是「开一个新标签页」，实测 ~0.2 秒；不开常驻则每次冷启动约 1.3 秒
- 免安装版：`dist\WindLite\` 整个目录拷到任意位置，运行 `WindLite.exe` 即可
- 卸载：开始菜单「卸载 WindLite」，或静默 `unins000.exe /verysilent`

## 运行（开发）

```powershell
pip install -r requirements.txt
python app.py            # 自动在默认浏览器打开页面
python app.py --app      # 用 Edge 应用窗口模式（独立窗口）
python app.py --resident # 托盘常驻（关掉网页后服务不退出）
python app.py --quit     # 让正在运行的实例退出
windlite.pyw             # 启动器：已运行则开新标签页，未运行则启动
```

> 也可以直接双击桌面上的 **WindLite** 快捷方式（首次可运行 `python scripts/make_shortcut.py` 重建）。

## 启动速度

单实例快路径 + Nuitka 编译 + 常驻模式，三层叠加：

| 场景 | 改动前 | 现在 |
|---|---|---|
| 已有实例，点快捷方式开新标签页 | ~2.1 s（先导入 aiohttp 再判断单实例） | **~0.18 s**（`backend/quickopen.py` 只做 socket 探测，直接 `os.startfile` 开页，不导入 aiohttp） |
| 冷启动到可访问 | ~1.9 s | **~1.3 s**（Nuitka 编译成 C，省掉字节码解释；托盘图标挪到后台线程；就绪即开窗） |
| 服务就绪 → 打开窗口 | 固定 `sleep 0.5` | 25ms 轮询 `/api/ping`，就绪立刻开 |

对比两个打包后端（同机实测）：

| 后端 | 冷启动 | 开新标签页 | 目录体积 | 构建耗时 |
|---|---|---|---|---|
| **Nuitka（默认）** | ~1.3 s | ~0.18 s | 80 MB / 62 文件 | 首次约 5-15 分钟 |
| PyInstaller | ~1.5 s | ~0.36 s | 48 MB / 92 文件 | 约 1 分钟 |

想彻底消除冷启动：开启「开机后台常驻」（安装时勾选，或安装后在
「设置 → 启动 → 开机自启动」打开；关闭也在这里，会删除注册表启动项）。

## 打包 / 构建

```powershell
pip install -r requirements.txt nuitka
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1                    # 默认 Nuitka（最快）
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Backend pyinstaller
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -SkipExe          # 只重出安装包
```

- 依赖：Python 3.13 + `nuitka`（需要有 C 编译器：MSVC 或 MinGW，Nuitka 会提示自动下载）
  + [Inno Setup 6](https://jrsoftware.org/isdl.php)（`ISCC.exe`）
- 流程：`nuitka --standalone` 编译 → 复制到 `dist\WindLite\` → 冒烟测试（启动 + `/api/ping` + `index.html` + `--quit`）→ Inno Setup 出 `dist\WindLite-<版本>-setup.exe`
- 安装向导语言：简体中文（默认，可切 English），翻译取自社区 `ChineseSimplified.isl`
- 版本号改三处：`installer/windlite.iss` 的 `MyAppVersion`、`scripts/build_installer.ps1` 里 Nuitka 的 `--file-version/--product-version`、以及 PyInstaller 后端的 `packaging/version_info.txt`
- 相关文件：`installer/windlite.iss`（安装包脚本，卸载时先 `--quit` 停进程）、`installer/languages/ChineseSimplified.isl`（中文向导）、`packaging/WindLite.spec`（PyInstaller 后端配置）

## 快捷键

| 按键 | 功能 |
|---|---|
| Ctrl+Shift+T | 新建本地终端标签 |
| Ctrl+Shift+N | 新建 SSH 会话 |
| Ctrl+Shift+F | 终端内搜索（Aa 切换大小写） |
| Ctrl+Shift+S | 保存当前终端完整输出为日志文件 |
| Ctrl+Shift+R | 重置终端显示（乱码/错位/备用屏残留） |
| Ctrl+W | 关闭当前标签 |
| Ctrl+Shift+C / V | 复制 / 粘贴 |
| Insert / Shift+Insert | 复制 / 粘贴（PuTTY 风格） |
| Ctrl+= / - / 0 | 放大 / 缩小 / 重置字号 |
| Alt+1..9 | 切换标签 |
| F2（目录面板） | 重命名选中的单个文件 |
| Enter / Backspace（目录面板） | 打开选中项 / 返回上级目录 |
| F5（目录面板） | 刷新目录 |
| Ctrl+Shift+N（目录面板） | 新建文件夹 |
| Ctrl+A / Esc / Delete（目录面板） | 全选 / 取消选择 / 删除所选 |

> 「设置 → ❓ 帮助」里有完整的配色说明和快捷键表。

## 已知限制

- SSH 密码明文保存在本地 sessions.json（后续计划接 Windows DPAPI）
- 首次连接自动接受未知主机指纹（AutoAddPolicy）
- Zmodem 传输中请勿敲键盘（会话会被标记为传输状态并忽略输入）
- 本地终端编码跟随 pywinpty（UTF-8），个别老程序输出中文可能乱码
- 页面刷新后打开的标签不会自动恢复（后端会话仍在，可用「重新附加」找回）

## 目录结构

```
app.py                 入口：HTTP/WS 服务 + 窗口启动 + watchdog
backend/quickopen.py   启动快路径（单实例探测 + 开窗口/开标签页，不导入 aiohttp）
backend/store.py       会话存储
backend/tabs.py        SSH / 本地 PTY / 串口 标签实现
web/                   前端（vanilla JS + xterm.js，无构建步骤）
packaging/            PyInstaller spec + EXE 版本信息
installer/windlite.iss  Inno Setup 安装包脚本
scripts/build_installer.ps1  一键出免安装目录 + 安装包
test_e2e.py            冒烟测试
```

## 开源许可证

本项目采用 **Apache License 2.0** 开源，详见 [LICENSE](LICENSE)。

Copyright 2026 dengsong (Dott-s)

选择 Apache-2.0 的原因：对个人和商业使用友好，提供明确的专利授权，并与项目使用的 aiohttp、zmodem.js 等依赖许可兼容。第三方依赖仍遵循各自的许可证（见上方技术栈表）。
