# Chat Demo

把 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 的网页聊天前端封装成 **Android** 与 **Windows 桌面**应用。页面与静态资源内置在应用内，填入自己的 DeepSeek API Key 后可发起对话。

> **非 DeepSeek 官方发布。** Web 前端来自 deepseek-ai/chat-demo（MIT License），本仓库包装层代码与补丁采用 MIT License（见 [LICENSE](LICENSE)）。

## 下载安装

前往 [Releases](https://github.com/ShaHeqing/DS_Chat-Demo/releases/latest) 下载最新版本（当前为 **v2.0.1**）：

| 平台 | 安装包命名 | 系统要求 |
| --- | --- | --- |
| Android | `ChatDemo-vX.Y.Z.apk` | Android 7.0（API 24）及以上 |
| Windows | `ChatDemo-Setup-vX.Y.Z.exe` | Windows 10/11 x64，需 WebView2 运行时（Win11 已内置；Win10 缺运行时见 [官方下载](https://developer.microsoft.com/microsoft-edge/webview2/)） |

### 首次安装、升级与签名须知

- **Android v2.0.0 起更换了包名和正式签名证书**：
  - 新包名为 **`io.github.shaheqing.chatdemo`**，签名换为专用 release 证书（不再使用 debug key），并强制 `debuggable=false`（R8 压缩）。
  - **不能从 v1.x 旧版直接覆盖升级到 v2.0.0**（包名与签名都不同），请先按下方步骤迁移。以后从本仓库下载的同系列新版（同一 release 证书）可直接覆盖升级。
  - **v1.0.0、v1.1.2、v1.1.3、v1.2.0 的旧官方 APK 是 `debuggable=true` 调试包**（签名也是 debug key）。仍在这些旧版的用户不要直接用来源不明的包，建议按迁移步骤把数据备份后升级到 v2.0.0+（这些 v1.x 旧官方 APK 之间证书相同，可先直接覆盖到 v1.4.3 再迁移）。
- **Android v2.0.0 迁移步骤**：
  1. 在旧版「设置 → 数据管理」导出 ZIP，并**单独保存你的 API Key 与非图片附件原件**（导出 ZIP 不含这两类内容）。
  2. 为避免桌面出现两个同名「Chat Demo」图标，卸载旧包（应用详情确认旧包名 `com.example.chatdemo`；新版包名为 `io.github.shaheqing.chatdemo`）。
  3. 安装 v2.0.0+ 新版 APK，打开后填入 API Key，需要时再导入备份 ZIP（注意导入会覆盖全部当前会话）。
- **Windows 可直接覆盖升级**：AppId 不变，安装器会替换程序文件并清理旧版残留的前端资源文件，**不会删除** `%LocalAppData%\ChatDemo` 中的聊天记录和 API Key。
- **Windows 未做商业代码签名**：安装器与主程序 Authenticode 状态为未签名（`NotSigned`）。下载或运行时可能出现浏览器下载警告、SmartScreen「Windows 已保护你的电脑 / 未知发布者」提示，请先核对来源与哈希 / Attestation，不要在未确认来源时盲目绕过安全提示。
- **WebView2 必须已安装**：当前安装器若未检测到 WebView2 会**直接退出且不写入文件**，并提示打开 [WebView2 官方下载页](https://developer.microsoft.com/microsoft-edge/webview2/)；装好 WebView2 后请重新运行安装包。
- **API Key 与计费**：首次使用在「设置 → 数据管理」填入 DeepSeek API Key。API 独立计费（与 DeepSeek 应用会员不同），账号需要有可用额度并支持当前内置网页调用的模型和扩展接口（当前为 `deepseek-flash` 及文件/语音等接口）。[DeepSeek 开放平台](https://platform.deepseek.com/) · [API 文档](https://api-docs.deepseek.com/)。
- **问题反馈与安全报告**：普通问题请提交 [Issues](https://github.com/ShaHeqing/DS_Chat-Demo/issues)（勿粘贴真实 API Key）；安全漏洞走 [SECURITY.md](SECURITY.md) 的私密报告渠道。

## 校验安装包（哈希、签名与来源证明）

v2.0.0 起发布包由 GitHub Actions 从干净 tag 构建，页面提供 `SHA256SUMS.txt`，并带 GitHub Build Provenance 和不可变 Release 自动生成的 Release Attestation。

- **Android 专用 release 证书公开 SHA-256 指纹**：
  `65D69C076F483C0D29392436DC0ACD1A8CFCC6F5BD24F460320D14CC11356A28`
  可用 Android SDK 的 `apksigner verify --print-certs ChatDemo-vX.Y.Z.apk` 核对。
- **文件哈希**：`sha256sum -c SHA256SUMS.txt`（或 PowerShell `Get-FileHash` 对照 Release 正文）。
- **Build Provenance（构建来源证明）**：安装 [GitHub CLI](https://cli.github.com/) 后运行 `gh attestation verify <文件路径> --repo ShaHeqing/DS_Chat-Demo`。
- **Release Attestation（GitHub 签名的不可变发布证明）**：运行 `gh release verify <标签，如 v2.0.0> --repo ShaHeqing/DS_Chat-Demo` 和 `gh release verify-asset <标签> <文件路径> --repo ShaHeqing/DS_Chat-Demo`。

## 主要功能

- **完整聊天界面**：多会话、深度思考、联网搜索，基于上游 Chat Demo。
- **本地历史对话搜索**：侧边栏「搜索聊天内容」，在本地检索会话标题与当前分支可见消息的正文和思考内容（多个关键词需同时命中），按时间分组、高亮并点击定位。**本地离线可用，不需要 API Key**；不含未激活的历史分支版本与附件正文。桌面端在左侧栏输入，支持 Enter 打开首条、Esc 退出、清空返回；移动端为全屏页，返回键先退出搜索。
- **文件上传**：支持图片、PDF、Office 文档、文本与代码等，多选、最多 50 个文件。
- **语音输入**：点击开始录音，再点结束并自动转写为文字。
- **思考过程预览**：思考中只显示末尾约 5 行，结束后自动收起为「已思考（用时 N 秒）」，点击可展开。
- **手机端手势**：侧边栏左右滑动开关、弹簧吸附与动画打断，呼出/收起时自动收起输入法。
- **Android 端输入与导出**：输入法回车键插入换行，发送用发送按钮（外接键盘可用 Ctrl+Enter 发送）；「导出所有历史对话」经系统「保存到」对话框选择保存位置。
- **桌面端体验**：原生窗口、窗口位置与大小记忆、外部链接用系统浏览器打开；以管理员身份运行时文件上传同样可用；内置 KaTeX 字体资源齐全。

## 数据、备份与隐私

- **导入会覆盖全部对话**：导入历史 ZIP 会**替换全部现有本地对话和附件**（不是合并），App 内会再次确认；导入前请先导出备份。
- **导出 ZIP 不是完整备份**：包含对话与**本地图片原件**；PDF、Office 等**非图片附件只保留文件信息、不含原件**，也不含 API Key 和设置。卸载或更换包名/签名前请另行保存非图片附件原件与 API Key。
- **「删除所有对话」的范围**：删除对话、本地附件及未发送草稿，但**保留 API Key 与应用设置**，也不会删除已上传到 DeepSeek API 的文件。
- **本地存储与网络**：API Key 明文保存在 WebView `localStorage`，对话与本地附件保存在本地 IndexedDB。本地历史对话搜索不联网；聊天、联网搜索、**上传附件**、读链接、生成标题与语音转写会将相应内容发送至 DeepSeek 接口（`https://api.deepseek.com`）。
- **系统备份与卸载残留**：Android v2.0.0 起设置 `allowBackup="false"` 并排除备份规则，**不纳入系统云备份与换机自动迁移**（v1.x 旧包 `allowBackup=true`，且旧版卸载会清除该旧包本地数据）。Windows 卸载程序不会删除 `%LocalAppData%\ChatDemo`，彻底清理需手动删除该目录。

## 注意事项

- 本项目只提供 WebView / WebView2 外层封装与网页补丁，不包含后端或 API 服务，也不附带任何 API Key。
- Android 申请联网与麦克风/音频相关权限（另含 AndroidX 自动合并的应用私有权限）；桌面端仅允许本地虚拟源发起麦克风请求，拒绝摄像头等其他 WebView 权限请求，外部链接交给系统浏览器。
- **Windows 11 语音输入**：如提示无法使用麦克风，开启「设置 → 隐私和安全性 → 麦克风 → 允许未签名的应用访问你的麦克风」，并在系统弹窗选「允许」（桌面应用未签名）。
- 侧边栏手势与思考折叠依赖网页 DOM 类名与 `aria-label`；上游大改后注入脚本可能需要同步更新。

## 从源码构建

目录结构：

```
app/src/main/                 Android 壳 + 内置网页资源 assets/（Kotlin DSL 配置在 app/build.gradle.kts）
app/src/main/res/raw/         注入脚本：侧边栏手势、思考折叠、首屏就绪
desktop/ChatDemo.Desktop/     Windows 壳（WPF + WebView2，复用 assets 与脚本）
desktop/build.ps1             还原锁文件、清理发布目录、自包含发布并编译 Inno 安装器
patches/                      网页包补丁（KaTeX 按需加载、侧边栏历史搜索、Android 导出保存、Android 回车换行）
scripts/                      发布产物门禁校验与隔离安装器测试脚本
release-notes/                CI 按 tag 读取的发布说明模板（含哈希占位符）
.github/workflows/release.yml 分支/dispatch 预演、tag 草稿→回验→不可变发布流水线
```

### Android（JDK 17 + Android SDK 35）

`release` 构建**必须配置专用签名，不再回退到 debug key**。本地构建有两种方式（二选一）：

- 在项目根目录复制 `keystore.properties.example` 为 `keystore.properties`（已被 `.gitignore` 忽略）并填写 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`；
- 或设置环境变量 `ANDROID_KEYSTORE_PATH`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`（可选 `ANDROID_KEY_PASSWORD`）。

```bat
set JAVA_HOME=<JDK 17 安装目录>
gradlew.bat assembleRelease
```

产物：`app/build/outputs/apk/release/app-release.apk`（`debuggable=false`，APK 内带许可证资源）。没有 release 密钥、只做本地调试时可用 `gradlew.bat assembleDebug`（debug 包与官方 release 证书不同，**不能直接互相覆盖**，切换前注意数据备份）。

### Windows（.NET SDK 见 `global.json`，当前固定 10.0.405；Inno Setup 7.1.1 已验证）

需要与 `global.json` 匹配的 .NET 10 SDK（可用微软官方 `dotnet-install.ps1` 安装到用户目录），打包安装器需 Inno Setup（自带简体中文语言文件）。

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
# 可选参数：-DotnetPath <dotnet.exe 路径> -InnoSetupPath <ISCC.exe 路径> -SkipInstaller
```

构建脚本会按 `desktop/ChatDemo.Desktop/packages.lock.json` 以 `--locked-mode` 还原、先清空 `desktop/dist/publish/` 再自包含发布，并复制根目录 `LICENSE` 与 `THIRD_PARTY_NOTICES` 到 `Licenses/`。
产物：`desktop/dist/publish/ChatDemo.exe`（自包含单文件主程序，仍需同目录 `wwwroot/`、`scripts/`、`Licenses/`）和 `desktop/dist/ChatDemo-Setup-vX.Y.Z.exe`（安装器）。

发布前可在本地运行与 CI 相同的门禁与隔离测试（不触碰本机正式安装和用户数据）：

```powershell
python scripts/release_checks.py
powershell -ExecutionPolicy Bypass -File scripts/test-installer-isolated.ps1
```

### 更新网页内容

补丁针对上游 tag `v0.1.4`（commit `cdf9617c5f265d58e0e1805635b2c10a3d41284d`）。上游 CI 使用 **Node 24 + pnpm 12.6.0** 与 `pnpm install --frozen-lockfile`；其构建脚本含 POSIX shell 命令，Windows 请在 **Git Bash 或 WSL** 中运行：

```bash
npm install -g pnpm@12.6.0
git clone https://github.com/deepseek-ai/chat-demo.git
cd chat-demo
git checkout v0.1.4
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-lazy-katex.patch
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-history-search.patch
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-android-export-save.patch
git apply -p1 /path/to/DS_Chat-Demo/patches/web-bundle-android-enter-newline.patch
pnpm install --frozen-lockfile && pnpm build
```

四个补丁需按上述顺序应用；后两个只作用于 Android 壳提供的 JS 桥与标志，桌面端和其他浏览器没有桥或标志时保持原行为。

上游 `dist/` 自带 `LICENSE`。构建后先清空本仓库 `app/src/main/assets/` 下旧内容，再把上游 `dist/` 的全部内容复制进去，避免旧哈希 JS/CSS 残留。

<details>
<summary>实现说明</summary>

- 两个平台把页面映射到虚拟源 `https://appassets.androidplatform.net/`（Android 用 `WebViewAssetLoader`，桌面用 WebView2 `WebResourceRequested` 从磁盘 `wwwroot` 读取），使 localStorage、fetch/CORS 与正常 https 页面一致。
- 首屏优化：`index.html` 内联主样式并注入就绪上报；Android 用系统 Splash 保持到首屏，桌面用品牌 Splash 遮罩。
- 注入脚本在 document-start 执行：`sidebar_swipe.js`（侧边栏手势与输入法焦点）、`thinking_autocollapse.js`（思考区预览/折叠）、`ready_marker.js`（首屏就绪）。
- 历史搜索在网页前端实现（`patches/web-bundle-history-search.patch`）：读取本地 IndexedDB，通过 `getVisibleMessages` 检索标题与当前分支可见消息（跳过模板块、不含附件内容），按消息 ID 定位并高亮；索引按会话变化在内存中增量刷新。
- Android 端网页通过壳注入的 `window.__chatDemoAndroid` 标志识别平台：聊天与编辑消息输入框的回车键换成换行（外接键盘 Ctrl/Meta+Enter 发送）；导出 ZIP 由网页分片传入 `ChatDemoAndroid` JS 桥，壳侧写入临时文件后打开系统保存对话框（SAF）保存，不需要存储权限。桌面端无该标志和桥，保持 Enter 发送与浏览器下载。
- 桌面端在管理员权限下由壳层弹出系统文件对话框并注入选中文件；仅放行本地虚拟源的麦克风权限，外部链接交给系统浏览器。公式、图表、代码高亮语言包首次出现时按需加载。

</details>

## 来源与许可

- Web 前端：[deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)，MIT License；当前内置上游 `0.1.4`（见 `app/src/main/assets/index.html` 的 `application-version`）加本仓库 `patches/` 中的补丁。
- 上游 DeepSeek 版权声明与 MIT 全文见 [app/src/main/assets/LICENSE](app/src/main/assets/LICENSE)；本仓库自有包装层与补丁代码采用 [LICENSE](LICENSE)（MIT）。
- 第三方组件与运行时许可证声明汇总见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)（Android 的 raw 资源与 Windows 安装目录 `Licenses/` 也会打包该文件）。更新依赖或运行时版本时请同步刷新此文件。
- 本项目为非官方封装，与 DeepSeek 官方无隶属或背书关系。
