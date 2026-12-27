# Chat Demo

把 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 的网页版聊天前端封装成 **Android** 与 **Windows 桌面**应用。界面与功能来自官方 Web 演示页，所有页面资源内置本地、不加载远程页面；需要填入自己的 DeepSeek API Key 才能发起对话。

> 非 DeepSeek 官方发布。Web 前端来自 deepseek-ai/chat-demo（MIT License）。

## 下载安装

前往 [Releases](https://github.com/ShaHeqing/DS_Chat-Demo/releases/latest) 下载：

| 平台 | 安装包 | 系统要求 |
| --- | --- | --- |
| Android | `ChatDemo-vX.Y.Z.apk` | Android 7.0（API 24）及以上 |
| Windows | `ChatDemo-Setup-vX.Y.Z.exe` | Windows 10/11 x64，需 WebView2 运行时（Win11 已内置） |

- 安装包使用 debug 签名，仅供测试安装
- 首次使用请打开「设置 → 数据管理」填入 DeepSeek API Key
- 聊天、搜索、语音转写需联网调用 DeepSeek 接口；对话记录与附件保存在本机

## 主要功能

- **完整聊天界面**：多会话、深度思考、智能搜索，与官方 Chat Demo 一致
- **历史对话搜索**：侧边栏「搜索聊天内容」入口，按时间从近到远分组展示标题与聊天内容的命中片段（多个关键词需同时命中），点击结果直接定位到对应消息并短暂高亮；桌面端直接在侧边栏搜索框输入，输入实际内容后右侧主区域才进入搜索页展示结果，清空输入即返回原界面；移动端为全屏搜索页
- **本地数据管理**：导出全部对话为 ZIP、导入历史对话 ZIP、清空本地数据
- **文件上传**：支持图片、PDF、Office 文档、文本与代码等，多选、最多 50 个文件
- **语音输入**：点击开始录音，再点结束并自动转写为文字
- **思考过程预览**：思考中只显示末尾约 5 行，结束后自动收起为「已思考（用时 N 秒）」，点击可展开
- **手机端手势**：侧边栏左右滑动开关、弹簧吸附与动画打断，呼出/收起时自动收起输入法
- **桌面端体验**：原生窗口、窗口位置与大小记忆、外部链接用系统浏览器打开；以管理员身份运行时文件上传同样可用

## 注意事项

- 本项目仅提供 WebView / WebView2 外层封装，不包含后端或 API 服务，也不包含任何 API Key
- Android 仅声明联网与麦克风相关权限；桌面端仅放行麦克风请求，摄像头/视频采集会被拒绝
- **Windows 11 语音输入**：如提示无法使用麦克风，请在「设置 → 隐私和安全性 → 麦克风」开启「允许未签名的应用访问你的麦克风」，并在系统弹窗中选择「允许」（应用未签名）
- 网页大改版后若页面结构变化，侧边栏手势与思考折叠的注入脚本可能需要同步更新

## 从源码构建

目录结构：

```
app/src/main/                 Android 壳（仅 MainActivity.java）+ 内置网页资源 assets/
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

产物：`app/build/outputs/apk/release/app-release.apk`。

**Windows**（.NET 8 SDK；打包安装器需 Inno Setup 6+）：

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

产物：`desktop/dist/publish/ChatDemo.exe`（自包含单文件）与
`desktop/dist/ChatDemo-Setup-vX.Y.Z.exe`（安装器）。

**更新网页内容**：上游项目使用 Node.js 22.12+ 与 pnpm。先依次应用
`patches/web-bundle-lazy-katex.patch`（移除 KaTeX 启动预热，公式改为按需加载）与
`patches/web-bundle-history-search.patch`（侧边栏历史搜索与结果定位），
执行 `pnpm install && pnpm build`，再把 `dist/` 的内容复制到 `app/src/main/assets/`。

<details>
<summary>实现说明</summary>

- 两个平台都把页面映射到虚拟源 `https://appassets.androidplatform.net/`
  （Android 用 `WebViewAssetLoader`，桌面用 WebView2 请求拦截），保证
  localStorage、fetch/CORS 与正常 https 页面一致
- 首屏优化：`index.html` 内联主样式并注入就绪上报；Android 用系统 Splash
  保持到首屏，桌面用品牌 Splash 遮罩
- 注入脚本在 document-start 执行：`sidebar_swipe.js`
  （侧边栏手势与输入法焦点）、`thinking_autocollapse.js`（思考区预览/折叠）、
  `ready_marker.js`（首屏就绪）
- 历史搜索在网页前端内原生实现（`patches/web-bundle-history-search.patch`）：
  直接检索本地 IndexedDB 中会话的标题与当前可见消息（含思考内容），点击结果通过消息
  ID 定位并高亮；桌面端输入框在左侧栏、右侧只显示分组结果（不重复渲染搜索框，且仅在
  输入非空内容时出现，清空即退出），移动端使用全屏搜索页；Android 返回键会先退出搜索页，
  再关闭侧边栏。搜索索引在页面内存中缓存，每次打开搜索页时按会话摘要与内存状态
  增量刷新，只重读新增或变化的会话
- 桌面端在管理员权限下无法使用 WebView2 自带的文件选择框，改由壳层弹出系统
  文件对话框，并把选中文件注入 `<input type=file>`
- 仅放行麦克风权限（且仅限本地虚拟源）；外部链接交给系统浏览器
- 已知边界：注入脚本依赖页面 DOM 类名与 `aria-label`；公式、图表、代码高亮
  语言包首次出现时按需加载，渲染前可能短暂显示回退文本

</details>

## 来源与许可

- Web 前端：[deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)，MIT License；内置版本见 `app/src/main/assets/index.html` 的 `application-version`
- 本仓库仅提供 Android WebView / Windows WebView2 包装层，非 DeepSeek 官方发布
