# Chat Demo

把 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 的网页聊天前端封装成 **Android** 与 **Windows 桌面**应用。页面与静态资源内置在应用内，填入自己的 DeepSeek API Key 后可发起对话。

> **非 DeepSeek 官方发布。** Web 前端来自 deepseek-ai/chat-demo（MIT License），本仓库包装层代码与补丁采用 MIT License（见 [LICENSE](LICENSE)）。

## 下载安装

前往 [Releases](https://github.com/ShaHeqing/DS_Chat-Demo/releases/latest) 下载最新版本。当前最新版（v1.4.3）直链：

- **Android**：[ChatDemo-v1.4.3.apk](https://github.com/ShaHeqing/DS_Chat-Demo/releases/download/v1.4.3/ChatDemo-v1.4.3.apk)
- **Windows**：[ChatDemo-Setup-v1.4.3.exe](https://github.com/ShaHeqing/DS_Chat-Demo/releases/download/v1.4.3/ChatDemo-Setup-v1.4.3.exe)

| 平台 | 安装包命名 | 系统要求 |
| --- | --- | --- |
| Android | `ChatDemo-vX.Y.Z.apk` | Android 7.0（API 24）及以上 |
| Windows | `ChatDemo-Setup-vX.Y.Z.exe` | Windows 10/11 x64，需 WebView2 运行时（Win11 已内置；缺运行时见下方链接） |

### 签名、权限与首次运行须知

- **Android 签名与调试标志**：APK 使用 Android `debug` 证书签名，但 **v1.3.0 起已是 `debuggable=false` 的 release 构建**。本仓库发布的各版本 APK 当前使用同一证书，可覆盖升级。注意：**v1.0.0、v1.1.2、v1.1.3、v1.2.0 的旧 APK 是 `debuggable=true` 调试包**，不建议继续使用；仍在旧版的用户请**不要先卸载**，直接用最新版覆盖安装。
- **源码自构建与官方 APK 签名不同**：Android `release` 使用本机的 debug keystore 签名。不同电脑各自构建的 APK 证书不同，**不能直接互相覆盖安装**；切换来源前请先看下方的导出限制并备份，卸载会清除应用本地数据。
- **Windows 未做代码签名**：安装器和主程序均未签名（不是“debug 签名”）。下载或运行时可能出现浏览器下载警告、SmartScreen「Windows 已保护你的电脑」或「未知发布者」提示。请先确认来源并核对 Release 页 Assets 中或正文列出的 SHA-256，不要在未确认文件来源的情况下绕过安全提示。
- **API Key 与计费**：首次使用在「设置 → 数据管理」填入 DeepSeek API Key。API 调用独立计费（与 DeepSeek 应用会员不同），账号需要有可用额度并支持当前内置网页调用的模型和扩展接口（当前使用 `deepseek-flash` 及文件/语音等接口）。官方入口：[DeepSeek 开放平台](https://platform.deepseek.com/) · [API 文档](https://api-docs.deepseek.com/)。
- **Windows WebView2**：Windows 10 若未安装 WebView2，请先从 [Microsoft 官方页面](https://developer.microsoft.com/microsoft-edge/webview2/) 安装。当前安装器在未检测到 WebView2 时只提示下载地址，仍会继续安装，需自行装好运行时后再启动应用。
- **问题反馈**：普通问题请提交 [GitHub Issues](https://github.com/ShaHeqing/DS_Chat-Demo/issues)（勿粘贴真实 API Key）；安全漏洞请走 [SECURITY.md](SECURITY.md) 中的私密报告渠道。

## 主要功能

- **完整聊天界面**：多会话、深度思考、联网搜索，基于上游 Chat Demo。
- **本地历史对话搜索**：侧边栏「搜索聊天内容」，在本地检索会话标题和当前分支可见消息的正文与思考内容（多个关键词需同时命中），按时间分组、高亮关键词并点击定位消息。**本地离线可用，不需要 API Key**；不检索附件正文与未激活的历史分支版本。桌面端直接在左侧栏搜索框输入，支持 Enter 打开首条结果、Esc 退出、清空输入返回原界面；移动端为全屏搜索页，返回键先退出搜索。
- **文件上传**：支持图片、PDF、Office 文档、文本与代码等，多选、最多 50 个文件。
- **语音输入**：点击开始录音，再点结束并自动转写为文字。
- **思考过程预览**：思考中只显示末尾约 5 行，结束后自动收起为「已思考（用时 N 秒）」，点击可展开。
- **手机端手势**：侧边栏左右滑动开关、弹簧吸附与动画打断，呼出/收起时自动收起输入法。
- **桌面端体验**：原生窗口、窗口位置与大小记忆、外部链接用系统浏览器打开；以管理员身份运行时文件上传同样可用。

## 数据、备份与隐私

- **导入会覆盖全部对话**：导入历史 ZIP 会**替换全部现有本地对话和附件**（不是合并），App 内会再次弹窗确认；导入前请先导出备份。
- **导出 ZIP 不是完整备份**：导出文件包含历史对话与**本地图片原件**；PDF、Office 等**非图片附件只保留文件信息、不含原件**，也**不包含 API Key 和设置**。卸载应用、切换不同签名的安装包前，请另行保存非图片附件原件和 API Key。
- **「删除所有对话」的范围**：删除对话、本地保存的附件及未发送草稿，但**保留 API Key 与应用设置**，也不会删除已经上传到 DeepSeek API 的文件。
- **数据存在哪里**：API Key 以明文保存在本机 WebView 的 `localStorage`，对话与本地附件保存在本地 IndexedDB。本地历史对话搜索不联网；发起对话、联网搜索、**上传附件**、读取链接、生成标题、语音转写会将相应内容发送到 DeepSeek 接口（`https://api.deepseek.com`）。
- **系统备份与卸载残留**：Android 当前开启系统备份（`allowBackup=true`），系统云备份或换机迁移可能包含本应用数据；Android 卸载会清除本应用本地数据（从备份恢复除外）。**Windows 卸载不会删除** `%LocalAppData%\ChatDemo`（WebView2 配置、聊天记录与 API Key），彻底清理需手动删除该目录。

## 注意事项

- 本项目只提供 WebView / WebView2 外层封装与网页补丁，不包含后端或 API 服务，也不附带任何 API Key。
- Android 申请联网与麦克风/音频相关权限（另含 AndroidX 自动合并的应用私有权限）；桌面端仅允许本地虚拟源发起麦克风请求，拒绝摄像头等其他 WebView 权限请求，外部链接交给系统浏览器。
- **Windows 11 语音输入**：如提示无法使用麦克风，请在「设置 → 隐私和安全性 → 麦克风」开启「允许未签名的应用访问你的麦克风」，并在系统弹窗中选择「允许」（桌面应用未签名）。
- 侧边栏手势与思考折叠依赖网页 DOM 类名与 `aria-label`；上游大改后注入脚本可能需要同步更新。

## 从源码构建

目录结构：

```
app/src/main/                 Android 壳（MainActivity.java）+ 内置网页资源 assets/
app/src/main/res/raw/         注入脚本：侧边栏手势、思考折叠、首屏就绪
desktop/ChatDemo.Desktop/     Windows 壳（WPF + WebView2，复用同一套 assets 与脚本）
desktop/build.ps1             发布桌面版并打包安装器（Inno Setup）
patches/                      网页包补丁（KaTeX 按需加载、侧边栏历史搜索）
```

**Android**（JDK 17 + Android SDK 35）：

```bat
set JAVA_HOME=<JDK 17 安装目录>
gradlew.bat assembleRelease
```

产物：`app/build/outputs/apk/release/app-release.apk`（release 构建，`debuggable=false`，使用本机 debug 证书签名）。

**Windows**（.NET 8 SDK；打包安装器需 Inno Setup 6+，发布实测使用 7.1.1）：

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

产物：`desktop/dist/publish/ChatDemo.exe`（自包含单文件主程序，运行时无需另装 .NET，但仍需同目录的 `wwwroot/` 和 `scripts/`）与 `desktop/dist/ChatDemo-Setup-vX.Y.Z.exe`（安装器）。

**更新网页内容**：补丁针对上游 tag `v0.1.4`（commit `cdf9617c5f265d58e0e1805635b2c10a3d41284d`）。上游构建脚本包含 POSIX shell 命令，Windows 请在 **Git Bash 或 WSL** 中运行以下命令：

```bash
git clone https://github.com/deepseek-ai/chat-demo.git
cd chat-demo
git checkout v0.1.4
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-lazy-katex.patch
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-history-search.patch
pnpm install --frozen-lockfile && pnpm build
```

上游 `dist/` 自带 `LICENSE`。构建后先清空本仓库 `app/src/main/assets/` 下的旧内容，再把上游 `dist/` 的全部内容复制进去，避免不同哈希的旧 JS/CSS 文件残留并被打包；最后用 Android Studio / 构建工具核对 APK 内容。

<details>
<summary>实现说明</summary>

- 两个平台都把页面映射到虚拟源 `https://appassets.androidplatform.net/`（Android 用 `WebViewAssetLoader`，桌面用 WebView2 请求拦截），使 localStorage、fetch/CORS 与正常 https 页面一致。
- 首屏优化：`index.html` 内联主样式并注入就绪上报；Android 用系统 Splash 保持到首屏，桌面用品牌 Splash 遮罩。
- 注入脚本在 document-start 执行：`sidebar_swipe.js`（侧边栏手势与输入法焦点）、`thinking_autocollapse.js`（思考区预览/折叠）、`ready_marker.js`（首屏就绪）。
- 历史搜索在网页前端内实现（`patches/web-bundle-history-search.patch`）：读取本地 IndexedDB，通过 `getVisibleMessages` 检索标题与当前分支可见消息（跳过模板块、不含附件内容），点击结果按消息 ID 定位并高亮。索引在页面内存中按会话摘要与对象引用增量刷新。
- 桌面端在管理员权限下由壳层弹出系统文件对话框，并把选中文件注入 `<input type=file>`；仅放行本地虚拟源的麦克风权限，外部链接交给系统浏览器。
- 公式、图表、代码高亮语言包首次出现时按需加载，渲染前可能短暂显示回退文本。

</details>

## 来源与许可

- Web 前端：[deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)，MIT License；当前内置上游 `0.1.4`（见 `app/src/main/assets/index.html` 的 `application-version`）加本仓库 `patches/` 中的补丁。
- 上游 DeepSeek 版权声明与 MIT 全文随应用打包在 [app/src/main/assets/LICENSE](app/src/main/assets/LICENSE)；本仓库自有包装层与补丁代码采用 [LICENSE](LICENSE)（MIT）。
- 第三方组件与运行时的许可证声明汇总见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
- 本项目为非官方封装，与 DeepSeek 官方无隶属或背书关系。
