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

- **多标签终端**：SSH / 本地 PowerShell·CMD·PowerShell 7·WSL / 串口
- **会话管理**：分组、保存、双击连接（数据存 `~/.windterm-lite/sessions.json`）
- **左侧栏双标签**（MobaXterm 式）：🕘 历史会话 / 📁 目录——SSH 连接后自动切到「目录」标签，实时跟随终端 `cd`
- **SFTP 目录浏览器**（内置于侧栏「目录」标签）：浏览/上传(含拖拽+进度)/下载/重命名/删除/新建目录
- **快速连接**：侧栏 `user@host[:port]` 一行连接
- **SFTP 浏览器**（SSH 会话，**终端左侧面板**）：浏览/上传(含拖拽+进度)/下载/重命名/删除/新建目录
- **系统托盘图标**：运行中托盘区常驻 WindLite 图标（菜单：打开 WindLite / 退出）；关闭浏览器标签页后约 15 秒程序自动退出（托盘图标随之消失）
- **低内存占用**：空闲时自动裁剪工作集（任务管理器中约 2-6MB）；paramiko/pyserial 懒加载（不用 SSH/串口时省约 12MB）
- **固定端口 + 单实例 + 标签去重**：固定使用 11833 端口（被占则回退随机），服务重启后原标签页自动恢复；重复启动/重复开页只保留一个完整标签（其余转为约 1-2MB 的待机页）；服务退出后标签页自动释放终端内存转为待机页等待恢复
- **桌面快捷方式 WindLite**：双击后——服务已在运行则直接开一个新标签页连上；未运行则后台启动（无控制台窗口）并自动打开浏览器
- **服务器监控**（📊）：SSH 会话底部监控条——CPU/网络/内存/Swap/磁盘进度条卡片 + 负载/运行时间，每 3 秒经侧通道采样（读远端 `/proc` 与 `df`，无额外依赖、终端无感知）；网络条按近期峰值自适应量程，≥75% 变黄、≥90% 变红；文件上传/下载在底部「文件传输」面板显示进度条（百分比/大小/速度，开始时自动弹出）
- **跟随终端目录**（默认开启，无感实时）：SSH 连接后侧栏「目录」标签每 2 秒经后端侧通道探测 shell 真实 cwd（读取远端 `/proc`，不注入命令、不依赖提示符格式），`cd` 后自动切换；另有提示符解析 + OSC 7 兜底；底部状态栏实时显示当前目录；手动浏览面板会暂时关闭跟随，点 📍 恢复；拖文件到终端会弹窗确认目标目录（预填当前目录）
- **传输管理器**：并发传输、进度/速度、可取消（取消上传自动清理远端残留）、拖拽到终端即上传
- **Zmodem**：远端 `rz`/`sz` 自动识别，弹窗选文件、自动落盘
- **AI 助手**（🤖 按钮）：
  - 支持 **OpenAI 兼容 API**（DeepSeek / GLM / 通义 / Kimi / 豆包 / OpenAI…）或 **本地 opencode** 两种模式
  - 描述任务 → AI 自动在当前会话执行命令 → 分析输出 → 汇报结果（最多 8 步）
  - 默认执行命令前弹确认（可在设置关闭）；自动附带终端最近 120 行作为上下文
- 搜索（Ctrl+Shift+F）、复制粘贴（Ctrl+Shift+C/V）、字号（Ctrl+=/-/0）
- 断线检测 + 一键重连/重新附加；关闭页面后服务进程自动退出

## 运行

```powershell
pip install -r requirements.txt
python app.py            # 自动在默认浏览器打开页面
python app.py --app      # 用 Edge 应用窗口模式（独立窗口）
windlite.pyw             # 启动器：已运行则开新标签页，未运行则启动
```

> 也可以直接双击桌面上的 **WindLite** 快捷方式（首次可运行 `python scripts/make_shortcut.py` 重建）。

## 快捷键

| 按键 | 功能 |
|---|---|
| Ctrl+Shift+T | 新建本地终端标签 |
| Ctrl+Shift+N | 新建 SSH 会话 |
| Ctrl+Shift+F | 终端内搜索 |
| Ctrl+W | 关闭当前标签 |
| Ctrl+Shift+C / V | 复制 / 粘贴 |
| Ctrl+= / - / 0 | 放大 / 缩小 / 重置字号 |
| Alt+1..9 | 切换标签 |

## 已知限制

- SSH 密码明文保存在本地 sessions.json（后续计划接 Windows DPAPI）
- 首次连接自动接受未知主机指纹（AutoAddPolicy）
- Zmodem 传输中请勿敲键盘（会话会被标记为传输状态并忽略输入）
- 本地终端编码跟随 pywinpty（UTF-8），个别老程序输出中文可能乱码
- 页面刷新后打开的标签不会自动恢复（后端会话仍在，可用「重新附加」找回）

## 目录结构

```
app.py            入口：HTTP/WS 服务 + 窗口启动 + watchdog
backend/store.py  会话存储
backend/tabs.py   SSH / 本地 PTY / 串口 标签实现
web/              前端（vanilla JS + xterm.js，无构建步骤）
test_e2e.py       冒烟测试
```
