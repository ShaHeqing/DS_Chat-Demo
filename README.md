# Chat Demo WebView 套壳

把 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 的 Web 前端
构建产物打包进 Android APK（系统 WebView）与 Windows 桌面应用（WPF + 系统
WebView2）。页面与静态资源全部内置，不加载任何远程页面。当前网页包基于上游
0.1.4 源码重建并应用了 `patches/web-bundle-lazy-katex.patch` 启动优化补丁。

## 下载

- 发布页：<https://github.com/ShaHeqing/DS_Chat-Demo_M/releases/latest>
- Android：在 Release 的 Assets 里下载 `ChatDemo-vX.Y.Z.apk`，
  要求 Android 7.0（API 24）及以上
- Windows 桌面版：在 Release 的 Assets 里下载 `ChatDemo-Setup-vX.Y.Z.exe`，
  要求 Windows 10/11 x64 与 WebView2 运行时（Win11 已内置）
- 均为 debug 签名，仅供测试安装

## 结构

```
app/src/main/
├── java/com/example/chatdemo/MainActivity.java   # 壳层，唯一 Java 文件
├── res/raw/sidebar_swipe.js                      # 注入：侧边栏手势
├── res/raw/thinking_autocollapse.js              # 注入：思考预览与折叠
├── res/raw/ready_marker.js                       # 注入：首屏就绪上报
└── assets/                                       # 网站构建产物
desktop/
├── ChatDemo.Desktop/                             # Windows 壳（WPF + WebView2）
├── installer.iss                                 # Inno Setup 安装包脚本
└── build.ps1                                     # 发布并打包桌面版
scripts/measure-cold-start.sh                     # 冷启动多轮测量脚本
patches/web-bundle-lazy-katex.patch               # 网页包启动优化补丁
```

## 加载与构建

assets 通过 `WebViewAssetLoader` 映射到虚拟域名
`https://appassets.androidplatform.net/`，页面地址为 `/index.html`。
虚拟 https 源避免了 `file://` 的 CORS / localStorage 问题，网页无需改动。

启动时壳层会拦截 `/index.html`，在响应中内联主 CSS 并注入就绪检测脚本；
`core-splashscreen` 让系统 Splash 保持到 WebView 提交首屏内容，避免白屏。

构建需要 JDK 17 + Android SDK 35：

```bat
set JAVA_HOME=<JDK 17 安装目录>
gradlew.bat assembleRelease
```

产物：`app/build/outputs/apk/release/app-release.apk`。release 变体沿用 debug
签名（可覆盖安装 debug 版本），关闭了 debuggable 并开启 R8 与资源压缩，启动
更快、包体更小；需要 WebView 远程调试时改用 `gradlew.bat assembleDebug`
（产物为 `app/build/outputs/apk/debug/app-debug.apk`）。

冷启动可用 `scripts/measure-cold-start.sh` 多轮测量，脚本读取
`am start -W` 的 TotalTime/WaitTime 与 `Fully drawn` 埋点。

## 更新网页内容

网页来自上游仓库（Node.js 22.12+，pnpm）。构建前先应用启动优化补丁，
它移除了 `src/main.tsx` 中 `ensureKatex()` 的启动预热，公式改为首次渲染时
按需加载：

```bash
git apply patches/web-bundle-lazy-katex.patch
pnpm install && pnpm build
```

把 `dist/` 的内容复制到 `app/src/main/assets`（`index.html` 放在根目录），
保留目录结构。

## Windows 桌面版

`desktop/` 用 WPF + 系统 WebView2 提供同一网页包的 Windows 原生桌面壳
（不是模拟器），复用 `app/src/main/assets` 与 `app/src/main/res/raw/*.js`，
不复制文件：

- 所有资源由壳层从虚拟 https 源 `https://appassets.androidplatform.net/`
  应答，与 Android 的 `WebViewAssetLoader` 对应；`index.html` 同样内联 CSS
  并注入就绪标记，注入脚本在 document-start 执行；
- 只放行麦克风权限（且仅限虚拟源），摄像头等请求被拒绝；外链用系统浏览器打开；
- 启动时显示与 Android 一致的品牌 Splash，React 挂载后消失；窗口位置/大小/
  最大化状态保存在 `%LOCALAPPDATA%\ChatDemo\window.json`；
- Debug 构建启用 WebView2 DevTools，Release 构建关闭；两种构建均保留浏览器
  快捷键（F5 / Ctrl+R 刷新、Ctrl+F 查找、缩放）；
- 管理员权限下同样可用：WebView2 在提权进程中无法弹出系统文件对话框，壳层
  会接管 `<input type=file>`，改用原生 `OpenFileDialog` 选择文件，再经本地
  临时地址（`https://appassets.androidplatform.net/__picked__/…`）注入页面；
  安装包勾选“运行”启动的实例仍以普通用户权限运行。

> **Windows 11 麦克风提示**：系统会把未签名的桌面应用拦在「设置 → 隐私和安全性
> → 麦克风 → 允许未签名的应用访问你的麦克风」。开启该开关并在首次使用时选择
> 「允许」即可；壳层检测到系统级拒绝时会弹窗说明，并可直接打开该设置页。

要求 Windows 10/11 x64 与 WebView2 运行时（Win11 已内置）。构建需要 .NET 8 SDK，
打安装包还需要 Inno Setup 6+：

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

脚本发布自包含单文件 `desktop/dist/publish/ChatDemo.exe`，并在检测到 Inno Setup
时生成按用户安装、无需管理员权限的 `desktop/dist/ChatDemo-Setup-vX.Y.Z.exe`。
只构建/调试：

```powershell
dotnet build desktop\ChatDemo.Desktop\ChatDemo.Desktop.csproj -c Debug
```

设置环境变量 `CHATDEMO_REMOTE_DEBUGGING_PORT=9222` 可让 WebView2 开放 CDP
（`http://127.0.0.1:9222/json`），用于自动化验证；设置
`CHATDEMO_USER_DATA_DIR` 可让测试实例使用独立配置目录并跳过单实例检查。

已在 Windows 11（WebView2 159）验证：页面加载与内联 CSS、document-start
注入、localStorage、摄像头权限拒绝、窗口位置记忆，以及单文件发布和安装/卸载流程。

## 壳层能力

- **文件选择**：支持单选/多选；`.zip` 等扩展名会放开为 `*/*`，由页面校验。
- **麦克风**：`RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS`，只放行音频采集。
- **外部链接**：非本地域名用系统浏览器打开。
- **返回键**：侧边栏打开时先带动画收起，否则按 WebView 历史后退。
- 只声明 `INTERNET` 权限，且只允许 https。

## 壳层增强

以下脚本在 document-start 注入（旧版 WebView 回退到页面加载后注入）：

**侧边栏手势**（`sidebar_swipe.js`）

- 窄屏抽屉跟随手指 `transform`，宽屏常驻侧栏跟随 `margin-left`；
- 任意位置右滑打开、左滑关闭，弹簧吸附，动画可随时打断；
- 按钮/遮罩在 `touchend` 立即响应，绕过 WebView 的合成点击延迟；
- 系统手势导航下仍可从页面内侧正常右滑；
- 呼出/收回侧边栏会收起输入法并清除输入框焦点，手动收起输入法时输入框也会失焦。

**思考预览与折叠**（`thinking_autocollapse.js`，对齐官方 App）

- 思考中只露出时间线尾部约 5 行预览，自动跟随输出滚动，底部渐隐；
- 点标题展开完整思考，再点一次回到尾部预览；
- 思考结束自动收起为「已思考（用时 N 秒）」一行；
- 历史会话打开即收起；手动展开在当前进程内保持，冷启动恢复默认。

## 已知边界

- 摄像头/视频采集被拒绝；麦克风永久拒绝后页面收到 `NotAllowedError`。
- 侧边栏脚本依赖 `aria-label`、`drawer-` / `sider-` 类名和 768px 断点；
  思考脚本依赖 `area-` / `title-` 类名、`.ds-think-content` 行高和标题文案。
  网页大改版后若选择器失效，需要同步调整脚本。
- 旋转通过 `configChanges` 保持页面不重建，并清理进行中的手势与内联位移。
- 公式（KaTeX）、图表（Mermaid）、代码高亮语言包在首次出现时按需加载，
  首次渲染前可能短暂显示回退文本。

## 验证

已在 Android 15（API 35）模拟器上验证：文件选择与麦克风授权、边到边布局、
侧边栏竖屏/横屏手势与动画打断、思考预览/展开/收起、历史与冷启动行为；
思考区行为与官方 App 2.10.1 逐项对照，注入脚本无 JS 报错。

## 发布

1. 更新 `app/src/main/assets`（按需应用 `patches/` 中的补丁），递增
   `app/build.gradle.kts` 中的 `versionCode` / `versionName`（桌面版同时修改
   `desktop/ChatDemo.Desktop/ChatDemo.Desktop.csproj` 与 `desktop/installer.iss`
   中的版本号）。
2. 运行 `gradlew.bat assembleRelease`；如需同时发布 Windows 桌面版，运行
   `powershell -ExecutionPolicy Bypass -File desktop\build.ps1`。
3. 把产物复制为发布文件名（`dist/ChatDemo-vX.Y.Z.apk`、
   `dist/ChatDemo-Setup-vX.Y.Z.exe`），提交推送后创建 Release：

```bat
gh release create vX.Y.Z dist/ChatDemo-vX.Y.Z.apk dist/ChatDemo-Setup-vX.Y.Z.exe --title "Chat Demo vX.Y.Z" --notes-file dist/release-notes-vX.Y.Z.md
```

需要已安装 Git 与 GitHub CLI，并执行过 `gh auth login`。

## 来源与许可

- Web 前端：[deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)，MIT License
- 内置网页版本见 `assets/index.html` 的 `application-version`
- 本仓库仅提供 Android WebView / Windows WebView2 包装层，非 DeepSeek 官方发布
