using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace ChatDemo.Desktop;

/// <summary>
/// Minimal Windows shell for the Chat Demo web app.
///
/// The web app lives in app/src/main/assets (copied to wwwroot next to the
/// executable) and is served from the same virtual origin the Android shell
/// uses, so localStorage, fetch/XHR and CORS behave like a real https site
/// and the bundle needs no changes. Every request to that origin is answered
/// from wwwroot by the shell (the WebView2 counterpart of WebViewAssetLoader).
///
/// Mirrors the Android shell:
///   - index.html is answered with an optimized copy (inlined CSS + ready marker)
///   - sidebar / thinking scripts are injected at document start
///   - only microphone capture is granted, and only to the bundled page
///   - external links open in the system browser
/// </summary>
public partial class MainWindow : Window
{
    private const string AssetHost = "appassets.androidplatform.net";
    private const string StartUrl = "https://" + AssetHost + "/index.html";
    private const string ReadyMarker = "__chatdemo_ready__";
    private const string MicBlockedMarker = "__chatdemo_mic_blocked__";
    private const string PickedFilePrefix = "/__picked__/";
    private const int SplashTimeoutMs = 4000;

    private readonly string _wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
    private readonly string _wwwrootPrefix = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "wwwroot"))
        + Path.DirectorySeparatorChar;
    private readonly string _scriptsDir = Path.Combine(AppContext.BaseDirectory, "scripts");
    private readonly string _dataDir = ResolveDataDir();

    private readonly bool _isElevated = Elevation.IsRunningElevated();
    // Tokens handed to the page for files picked by the shell (elevated mode).
    private readonly Dictionary<string, string> _pickedFiles = new();

    private CoreWebView2Environment? _environment;
    private CoreWebView2? _core;
    private byte[]? _optimizedIndexHtml;
    private bool _contentReady;
    private bool _closing;
    private bool _micHintShown;
    private CancellationTokenSource? _splashTimeout;

    // Bridges the page's console ready marker (res/raw/ready_marker.js) to the
    // shell: WebView2 has no console event, so the marker is posted as a web
    // message. Installed at document start, before the page's own scripts.
    private const string ReadyBridgeScript = """
        (function () {
            var original = console.log;
            console.log = function () {
                if (arguments.length === 1 && arguments[0] === '__chatdemo_ready__') {
                    try { window.chrome.webview.postMessage('__chatdemo_ready__'); } catch (e) {}
                }
                return original.apply(console, arguments);
            };
        })();
        """;

    // Windows 11 can block microphone access for unsigned desktop apps at the
    // OS level (Settings -> Privacy -> Microphone -> "Let unsigned apps access
    // your microphone"). The page only reports a generic browser-style error,
    // so tell the shell when that happens and let it point at the setting.
    private const string MicBlockedNoticeScript = """
        (function () {
            var mediaDevices = navigator.mediaDevices;
            if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
                return;
            }
            var original = mediaDevices.getUserMedia.bind(mediaDevices);
            mediaDevices.getUserMedia = function (constraints) {
                return original(constraints).catch(function (error) {
                    if (error && error.name === 'NotAllowedError' && /system/i.test(error.message || '')) {
                        try { window.chrome.webview.postMessage('__chatdemo_mic_blocked__'); } catch (e) {}
                    }
                    throw error;
                });
            };
        })();
        """;

    // WebView2 cannot open its native file picker in an elevated process.
    // When running as administrator, take over clicks on <input type="file">,
    // let the shell show a native OpenFileDialog, and feed the selected files
    // back through /__picked__/ URLs served by the shell's request handler.
    private const string ElevatedFilePickerScript = """
        (function () {
            if (!window.chrome || !window.chrome.webview || window.__chatdemoElevatedFilePickerInstalled) {
                return;
            }
            window.__chatdemoElevatedFilePickerInstalled = true;
            var pending = { token: null, input: null };
            var nextToken = 0;

            function notifyCancel(input) {
                try { input.dispatchEvent(new Event('cancel', { bubbles: true })); } catch (e) {}
            }

            document.addEventListener('click', function (event) {
                var target = event.target;
                if (!target || target.tagName !== 'INPUT' || target.type !== 'file') {
                    return;
                }
                event.preventDefault();
                event.stopImmediatePropagation();
                if (pending.token !== null) {
                    return;
                }
                var token = String(++nextToken);
                pending = { token: token, input: target };
                try {
                    window.chrome.webview.postMessage({
                        type: 'chatdemo_pick_files',
                        token: token,
                        multiple: !!target.multiple,
                        accept: target.accept || ''
                    });
                } catch (e) {
                    pending = { token: null, input: null };
                    notifyCancel(target);
                }
            }, true);

            window.chrome.webview.addEventListener('message', function (event) {
                var data = event.data;
                if (!data || data.type !== 'chatdemo_pick_files_result') {
                    return;
                }
                var state = pending;
                if (!state.token || state.token !== data.token) {
                    return;
                }
                pending = { token: null, input: null };
                var input = state.input;
                if (data.cancelled || !data.files || data.files.length === 0) {
                    notifyCancel(input);
                    return;
                }
                Promise.all(data.files.map(function (f) {
                    return fetch(f.url).then(function (response) {
                        if (!response.ok) {
                            throw new Error('HTTP ' + response.status);
                        }
                        return response.blob();
                    }).then(function (blob) {
                        return new File([blob], f.name, {
                            type: f.type || '',
                            lastModified: f.lastModified || Date.now()
                        });
                    });
                })).then(function (files) {
                    var transfer = new DataTransfer();
                    for (var i = 0; i < files.length; i++) {
                        transfer.items.add(files[i]);
                    }
                    input.files = transfer.files;
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                }).catch(function (error) {
                    try { console.error('file transfer failed', error); } catch (e) {}
                    notifyCancel(input);
                });
            });
        })();
        """;

    public MainWindow()
    {
        InitializeComponent();
        Icon = BitmapFrame.Create(new Uri("pack://application:,,,/ChatDemo;component/App.ico", UriKind.Absolute));
        FitToWorkArea();
        ApplySavedPlacement();
    }

    /// <summary>
    /// Shrinks the default 1200x820 window on small or high-DPI displays so it
    /// never opens larger than the work area.
    /// </summary>
    private void FitToWorkArea()
    {
        Rect area = SystemParameters.WorkArea;
        if (Width > area.Width * 0.95)
        {
            Width = Math.Max(MinWidth, Math.Round(area.Width * 0.92));
        }
        if (Height > area.Height * 0.95)
        {
            Height = Math.Max(MinHeight, Math.Round(area.Height * 0.92));
        }
    }

    private async void OnWindowLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            await InitializeWebViewAsync();
        }
        catch (Exception ex)
        {
            SplashOverlay.Visibility = Visibility.Collapsed;
            MessageBox.Show(this,
                "无法启动内置浏览器（WebView2 运行时）。\n"
                + "请安装 Microsoft Edge WebView2 Runtime 后重试。\n\n" + ex.Message,
                "Chat Demo", MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    private async Task InitializeWebViewAsync()
    {
        string profileDir = Path.Combine(_dataDir, "WebView2");
        Directory.CreateDirectory(profileDir);

        var options = new CoreWebView2EnvironmentOptions();
        // Testing hook: lets a locally launched build expose CDP for automation
        // without changing the default launch path.
        string? debugPort = Environment.GetEnvironmentVariable("CHATDEMO_REMOTE_DEBUGGING_PORT");
        if (!string.IsNullOrWhiteSpace(debugPort))
        {
            options.AdditionalBrowserArguments = "--remote-debugging-port=" + debugPort;
        }

        _environment = await CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: profileDir,
            options);

        await WebView.EnsureCoreWebView2Async(_environment);
        _core = WebView.CoreWebView2;

        CoreWebView2Settings settings = _core.Settings;
        settings.AreDefaultContextMenusEnabled = true;
        settings.IsStatusBarEnabled = false;
        settings.IsSwipeNavigationEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
#if DEBUG
        settings.AreDevToolsEnabled = true;
#else
        settings.AreDevToolsEnabled = false;
#endif
        // Browser shortcuts (F5 / Ctrl+R reload, Ctrl+F find, zoom).
        settings.AreBrowserAcceleratorKeysEnabled = true;

        // Every request to the virtual origin is answered from wwwroot by the
        // shell. (SetVirtualHostNameToFolderMapping would serve the same files
        // but runs before WebResourceRequested, which would make the optimized
        // index.html and the 204 favicon unreachable.)
        _core.AddWebResourceRequestedFilter(
            "https://" + AssetHost + "/*", CoreWebView2WebResourceContext.All);
        _core.WebResourceRequested += OnWebResourceRequested;
        _core.NavigationStarting += OnNavigationStarting;
        _core.NewWindowRequested += OnNewWindowRequested;
        _core.PermissionRequested += OnPermissionRequested;
        _core.WebMessageReceived += OnWebMessageReceived;
        _core.DOMContentLoaded += OnDomContentLoaded;
        _core.NavigationCompleted += OnNavigationCompleted;

        await _core.AddScriptToExecuteOnDocumentCreatedAsync(ReadyBridgeScript);
        await _core.AddScriptToExecuteOnDocumentCreatedAsync(MicBlockedNoticeScript);
        if (_isElevated)
        {
            await _core.AddScriptToExecuteOnDocumentCreatedAsync(ElevatedFilePickerScript);
        }
        await AddDocumentStartScriptAsync("sidebar_swipe.js");
        await AddDocumentStartScriptAsync("thinking_autocollapse.js");

        _core.Navigate(StartUrl);
        StartSplashTimeout();
    }

    private async Task AddDocumentStartScriptAsync(string name)
    {
        string? script = ReadScript(name);
        if (script is not null && _core is not null)
        {
            await _core.AddScriptToExecuteOnDocumentCreatedAsync(script);
        }
    }

    /// <summary>
    /// Clears the splash once the page has painted, or after the timeout so a
    /// failed load can never hold it forever.
    /// </summary>
    private void MarkContentReady()
    {
        if (_contentReady || _closing)
        {
            return;
        }
        _contentReady = true;
        _splashTimeout?.Cancel();
        SplashOverlay.Visibility = Visibility.Collapsed;
    }

    private async void StartSplashTimeout()
    {
        _splashTimeout = new CancellationTokenSource();
        try
        {
            await Task.Delay(SplashTimeoutMs, _splashTimeout.Token);
        }
        catch (TaskCanceledException)
        {
            return;
        }
        MarkContentReady();
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(e.WebMessageAsJson);
            JsonElement root = document.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                string? message = root.GetString();
                if (message == ReadyMarker)
                {
                    MarkContentReady();
                }
                else if (message == MicBlockedMarker)
                {
                    ShowMicBlockedHint();
                }
                return;
            }
            if (root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("type", out JsonElement type)
                && type.ValueKind == JsonValueKind.String
                && type.GetString() == "chatdemo_pick_files")
            {
                HandlePickFilesRequest(root);
            }
        }
        catch (JsonException)
        {
            // Not a message we understand; ignore.
        }
    }

    /// <summary>
    /// Elevated-mode file picker: WebView2 cannot open its native file dialog
    /// when the host process runs as administrator, so the shell shows a
    /// native OpenFileDialog and hands the chosen files to the page as
    /// /__picked__/ URLs (see OnWebResourceRequested).
    /// </summary>
    private void HandlePickFilesRequest(JsonElement request)
    {
        string token = request.TryGetProperty("token", out JsonElement tokenElement)
            ? tokenElement.GetString() ?? string.Empty
            : string.Empty;
        bool multiple = request.TryGetProperty("multiple", out JsonElement multipleElement)
            && multipleElement.ValueKind == JsonValueKind.True;
        string accept = request.TryGetProperty("accept", out JsonElement acceptElement)
            ? acceptElement.GetString() ?? string.Empty
            : string.Empty;

        var dialog = new OpenFileDialog
        {
            Title = "选择文件",
            CheckFileExists = true,
            Multiselect = multiple,
            Filter = BuildFileDialogFilter(accept),
        };
        bool confirmed = dialog.ShowDialog(this) == true;
        var files = new List<Dictionary<string, object>>();
        if (confirmed)
        {
            foreach (string path in dialog.FileNames)
            {
                string fileToken = Guid.NewGuid().ToString("N");
                _pickedFiles[fileToken] = path;
                string name = Path.GetFileName(path);
                files.Add(new Dictionary<string, object>
                {
                    ["name"] = name,
                    ["type"] = GuessContentType(path),
                    ["lastModified"] = new DateTimeOffset(File.GetLastWriteTimeUtc(path))
                        .ToUnixTimeMilliseconds(),
                    ["url"] = "https://" + AssetHost + PickedFilePrefix + fileToken + "/"
                        + Uri.EscapeDataString(name),
                });
            }
        }

        if (_core is null)
        {
            return;
        }
        var result = new Dictionary<string, object>
        {
            ["type"] = "chatdemo_pick_files_result",
            ["token"] = token,
            ["cancelled"] = !confirmed,
            ["files"] = files,
        };
        _core.PostWebMessageAsJson(JsonSerializer.Serialize(result));
    }

    /// <summary>
    /// Turns the input's accept attribute into an OpenFileDialog filter. The
    /// chat upload input lists hundreds of extensions; keep the dialog filter
    /// manageable and fall back to all files when the list is too long.
    /// </summary>
    private static string BuildFileDialogFilter(string accept)
    {
        const string allFiles = "所有文件 (*.*)|*.*";
        var patterns = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void AddExtension(string extension)
        {
            string ext = extension.Trim().ToLowerInvariant();
            if (ext.Length < 2 || ext[0] != '.')
            {
                return;
            }
            foreach (char c in ext)
            {
                if (!char.IsLetterOrDigit(c) && c != '.' && c != '+' && c != '#' && c != '-' && c != '_')
                {
                    return;
                }
            }
            if (seen.Add(ext))
            {
                patterns.Add("*" + ext);
            }
        }

        foreach (string raw in accept.Split(',',
            StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (raw.StartsWith('.'))
            {
                AddExtension(raw);
            }
            else if (raw.Contains('/'))
            {
                foreach (string ext in ExtensionsForMime(raw))
                {
                    AddExtension(ext);
                }
            }
        }

        if (patterns.Count == 0)
        {
            return allFiles;
        }
        string joined = string.Join(";", patterns);
        if (patterns.Count > 40 || joined.Length > 1000)
        {
            return allFiles;
        }
        return "支持的文件 (" + joined + ")|" + joined + "|" + allFiles;
    }

    private static IEnumerable<string> ExtensionsForMime(string mime)
    {
        return mime.Trim().ToLowerInvariant() switch
        {
            "application/zip" or "application/x-zip-compressed" or "application/x-zip"
                => new[] { ".zip" },
            "image/*" => new[] { ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg" },
            "image/png" => new[] { ".png" },
            "image/jpeg" => new[] { ".jpg", ".jpeg" },
            "image/gif" => new[] { ".gif" },
            "image/webp" => new[] { ".webp" },
            "application/pdf" => new[] { ".pdf" },
            "text/plain" or "text/*" => new[] { ".txt" },
            _ => Array.Empty<string>(),
        };
    }

    private static string GuessContentType(string path)
    {
        return ContentTypes.TryGetValue(Path.GetExtension(path), out string? type)
            ? type.Split(';')[0].Trim()
            : string.Empty;
    }

    private void ShowMicBlockedHint()
    {
        if (_micHintShown || _closing)
        {
            return;
        }
        _micHintShown = true;
        MessageBoxResult result = MessageBox.Show(this,
            "Windows 已阻止 Chat Demo 使用麦克风。\n\n"
            + "请在「设置 → 隐私和安全性 → 麦克风」中开启"
            + "「允许未签名的应用访问你的麦克风」，并在首次使用时选择「允许」。\n\n"
            + "是否现在打开麦克风隐私设置？",
            "Chat Demo", MessageBoxButton.YesNo, MessageBoxImage.Information);
        if (result == MessageBoxResult.Yes)
        {
            try
            {
                Process.Start(new ProcessStartInfo("ms-settings:privacy-microphone")
                {
                    UseShellExecute = true,
                });
            }
            catch (Exception)
            {
                // Settings app unavailable; the user can open it manually.
            }
        }
    }

    private async void OnDomContentLoaded(object? sender, CoreWebView2DOMContentLoadedEventArgs e)
    {
        // The ready marker normally hides the splash a moment later; fall back
        // shortly after DOMContentLoaded in case the page never mounts its UI.
        await Task.Delay(400);
        MarkContentReady();
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (!e.IsSuccess)
        {
            // Let the built-in error page show instead of holding the splash.
            MarkContentReady();
        }
    }

    private static readonly Dictionary<string, string> ContentTypes =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [".html"] = "text/html; charset=utf-8",
            [".css"] = "text/css; charset=utf-8",
            [".js"] = "text/javascript; charset=utf-8",
            [".mjs"] = "text/javascript; charset=utf-8",
            [".json"] = "application/json; charset=utf-8",
            [".map"] = "application/json; charset=utf-8",
            [".txt"] = "text/plain; charset=utf-8",
            [".svg"] = "image/svg+xml",
            [".png"] = "image/png",
            [".jpg"] = "image/jpeg",
            [".jpeg"] = "image/jpeg",
            [".gif"] = "image/gif",
            [".webp"] = "image/webp",
            [".ico"] = "image/x-icon",
            [".woff"] = "font/woff",
            [".woff2"] = "font/woff2",
            [".ttf"] = "font/ttf",
            [".otf"] = "font/otf",
            [".wasm"] = "application/wasm",
            [".mp3"] = "audio/mpeg",
            [".wav"] = "audio/wav",
            [".mp4"] = "video/mp4",
            [".webm"] = "video/webm",
        };

    /// <summary>
    /// Serves the bundled web app for the virtual https origin: optimized
    /// index.html, an immediate 204 for the favicon the bundle does not ship,
    /// and plain files from wwwroot.
    /// </summary>
    private void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        if (_environment is null
            || !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out Uri? uri)
            || !string.Equals(uri.Host, AssetHost, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        string path = uri.AbsolutePath;
        if (path == "/" || path == "/index.html")
        {
            byte[]? html = GetOptimizedIndexHtml();
            if (html is not null)
            {
                e.Response = _environment.CreateWebResourceResponse(
                    new MemoryStream(html), 200, "OK", "Content-Type: text/html; charset=utf-8");
                return;
            }
        }
        if (path == "/favicon.ico")
        {
            // The bundle does not ship a favicon; answer at once instead of
            // letting a 404 sit in the request queue.
            e.Response = _environment.CreateWebResourceResponse(
                new MemoryStream(), 204, "No Content", "Content-Type: image/x-icon");
            return;
        }
        if (path.StartsWith(PickedFilePrefix, StringComparison.Ordinal))
        {
            // One-shot URLs for files chosen through the elevated-mode picker.
            string rest = path[PickedFilePrefix.Length..];
            int slash = rest.IndexOf('/');
            string token = slash >= 0 ? rest[..slash] : rest;
            if (_pickedFiles.Remove(token, out string? pickedPath) && File.Exists(pickedPath))
            {
                string pickedType = ContentTypes.TryGetValue(Path.GetExtension(pickedPath),
                    out string? t) ? t : "application/octet-stream";
                e.Response = _environment.CreateWebResourceResponse(
                    new FileStream(pickedPath, FileMode.Open, FileAccess.Read, FileShare.Read),
                    200, "OK", "Content-Type: " + pickedType);
                return;
            }
            e.Response = _environment.CreateWebResourceResponse(
                new MemoryStream(), 404, "Not Found", "Content-Type: text/plain");
            return;
        }

        // Map the URL path onto wwwroot and refuse anything outside it.
        string relative = Uri.UnescapeDataString(path).TrimStart('/');
        string fullPath = Path.GetFullPath(Path.Combine(
            _wwwroot, relative.Replace('/', Path.DirectorySeparatorChar)));
        if (!fullPath.StartsWith(_wwwrootPrefix, StringComparison.OrdinalIgnoreCase)
            || !File.Exists(fullPath))
        {
            e.Response = _environment.CreateWebResourceResponse(
                new MemoryStream(), 404, "Not Found", "Content-Type: text/plain");
            return;
        }

        string contentType = ContentTypes.TryGetValue(Path.GetExtension(fullPath), out string? type)
            ? type
            : "application/octet-stream";
        e.Response = _environment.CreateWebResourceResponse(
            new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read),
            200, "OK", "Content-Type: " + contentType);
    }

    /// <summary>
    /// Returns the index.html response with first-paint optimizations applied
    /// on the fly; the bundled asset files themselves stay untouched.
    /// </summary>
    private byte[]? GetOptimizedIndexHtml()
    {
        _optimizedIndexHtml ??= BuildOptimizedIndexHtml();
        return _optimizedIndexHtml;
    }

    private byte[]? BuildOptimizedIndexHtml()
    {
        string indexPath = Path.Combine(_wwwroot, "index.html");
        if (!File.Exists(indexPath))
        {
            return null;
        }
        string html = File.ReadAllText(indexPath, Encoding.UTF8);

        // Inline the render-blocking stylesheet so the first paint can happen
        // as soon as the HTML arrives.
        Match link = Regex.Match(html, "<link href=\"([^\"]+\\.css)\" rel=\"stylesheet\">");
        if (link.Success)
        {
            string cssPath = Path.Combine(_wwwroot,
                link.Groups[1].Value.Replace('/', Path.DirectorySeparatorChar));
            if (File.Exists(cssPath))
            {
                string css = File.ReadAllText(cssPath, Encoding.UTF8);
                if (!css.Contains("</style", StringComparison.OrdinalIgnoreCase))
                {
                    html = html[..link.Index] + "<style>" + css + "</style>"
                        + html[(link.Index + link.Length)..];
                }
            }
        }

        // Tell the shell when the React UI has mounted.
        string? readyJs = ReadScript("ready_marker.js");
        const string rootPlaceholder = "<div id=\"root\"></div>";
        if (readyJs is not null && html.Contains(rootPlaceholder, StringComparison.Ordinal))
        {
            html = html.Replace(rootPlaceholder,
                rootPlaceholder + "<script>" + readyJs + "</script>", StringComparison.Ordinal);
        }
        return Encoding.UTF8.GetBytes(html);
    }

    private string? ReadScript(string name)
    {
        try
        {
            string path = Path.Combine(_scriptsDir, name);
            return File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : null;
        }
        catch (IOException)
        {
            return null;
        }
    }

    private static string ResolveDataDir()
    {
        string? overrideDir = Environment.GetEnvironmentVariable("CHATDEMO_USER_DATA_DIR");
        return !string.IsNullOrWhiteSpace(overrideDir)
            ? overrideDir
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ChatDemo");
    }

    private void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        bool isLocalOrigin = Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri? uri)
            && string.Equals(uri.Host, AssetHost, StringComparison.OrdinalIgnoreCase);

        // Only microphone capture is supported by this shell, matching the
        // Android app (camera and everything else is denied).
        e.State = isLocalOrigin && e.PermissionKind == CoreWebView2PermissionKind.Microphone
            ? CoreWebView2PermissionState.Allow
            : CoreWebView2PermissionState.Deny;
        e.Handled = true;
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri? uri))
        {
            e.Cancel = true;
            return;
        }
        if (uri.Scheme == Uri.UriSchemeHttps
            && string.Equals(uri.Host, AssetHost, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }
        if (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
        {
            e.Cancel = true;
            OpenInBrowser(uri);
            return;
        }
        if (uri.Scheme == "about")
        {
            return;
        }
        e.Cancel = true;
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri? uri))
        {
            return;
        }
        if (string.Equals(uri.Host, AssetHost, StringComparison.OrdinalIgnoreCase)
            && uri.Scheme == Uri.UriSchemeHttps)
        {
            _core?.Navigate(uri.AbsoluteUri);
        }
        else if (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
        {
            OpenInBrowser(uri);
        }
    }

    private static void OpenInBrowser(Uri uri)
    {
        try
        {
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception)
        {
            // No browser available; stay in the app.
        }
    }

    // --- window placement -------------------------------------------------

    private sealed record WindowPlacement(
        double Left, double Top, double Width, double Height, bool Maximized);

    private string PlacementPath => Path.Combine(_dataDir, "window.json");

    private void ApplySavedPlacement()
    {
        try
        {
            string path = PlacementPath;
            if (!File.Exists(path))
            {
                return;
            }
            WindowPlacement? placement =
                JsonSerializer.Deserialize<WindowPlacement>(File.ReadAllText(path));
            if (placement is null
                || !double.IsFinite(placement.Left) || !double.IsFinite(placement.Top)
                || !double.IsFinite(placement.Width) || !double.IsFinite(placement.Height)
                || placement.Width < MinWidth || placement.Height < MinHeight
                || placement.Width > SystemParameters.VirtualScreenWidth
                || placement.Height > SystemParameters.VirtualScreenHeight
                || !IsVisibleOnScreen(placement))
            {
                return;
            }
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = placement.Left;
            Top = placement.Top;
            Width = placement.Width;
            Height = placement.Height;
            if (placement.Maximized)
            {
                WindowState = WindowState.Maximized;
            }
        }
        catch (Exception)
        {
            // Missing or corrupt placement file: keep the default window size.
        }
    }

    private static bool IsVisibleOnScreen(WindowPlacement p)
    {
        double screenLeft = SystemParameters.VirtualScreenLeft;
        double screenTop = SystemParameters.VirtualScreenTop;
        double screenRight = screenLeft + SystemParameters.VirtualScreenWidth;
        double screenBottom = screenTop + SystemParameters.VirtualScreenHeight;
        // Require the title bar to be reachable and a useful slice visible.
        return p.Left >= screenLeft - p.Width + 120
            && p.Left <= screenRight - 120
            && p.Top >= screenTop
            && p.Top <= screenBottom - 100;
    }

    private void SavePlacement()
    {
        try
        {
            Rect bounds = WindowState == WindowState.Normal
                ? new Rect(Left, Top, Width, Height)
                : RestoreBounds;
            var placement = new WindowPlacement(
                bounds.Left, bounds.Top, bounds.Width, bounds.Height,
                WindowState == WindowState.Maximized);
            Directory.CreateDirectory(Path.GetDirectoryName(PlacementPath)!);
            File.WriteAllText(PlacementPath, JsonSerializer.Serialize(placement));
        }
        catch (Exception)
        {
            // Best effort: never block closing on a settings write.
        }
    }

    private void OnWindowClosing(object? sender, CancelEventArgs e)
    {
        _closing = true;
        _splashTimeout?.Cancel();
        SavePlacement();
    }
}
