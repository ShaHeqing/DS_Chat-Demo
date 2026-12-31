; Inno Setup script for the Chat Demo Windows desktop shell.
; Run build.ps1 first: it publishes the shell to dist\publish and then
; compiles this script into dist\ChatDemo-Setup-v<version>.exe.

#define MyAppName "Chat Demo"
#define MyAppVersion "2.0.0"
#define MyAppExeName "ChatDemo.exe"
; Overridable via ISCC --define=... for isolated installer tests without touching the real install.
#ifndef MyAppIdFull
#define MyAppIdFull "{{6DD9C354-9133-49C3-914B-A44819FF96A1}"
#endif

[Setup]
AppId={#MyAppIdFull}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher=ShaHeqing
AppPublisherURL=https://github.com/ShaHeqing/DS_Chat-Demo
AppSupportURL=https://github.com/ShaHeqing/DS_Chat-Demo
AppUpdatesURL=https://github.com/ShaHeqing/DS_Chat-Demo/releases
DefaultDirName={autopf}\ChatDemo
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=dist
OutputBaseFilename=ChatDemo-Setup-v{#MyAppVersion}
VersionInfoVersion={#MyAppVersion}.0
VersionInfoProductVersion={#MyAppVersion}
VersionInfoCompany=ShaHeqing
VersionInfoCopyright=Copyright (c) 2026 ShaHeqing
VersionInfoDescription=Chat Demo Setup
SetupIconFile=ChatDemo.Desktop\App.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; Remove obsolete content-hashed web bundles on upgrades. User data lives outside {app}.
Type: filesandordirs; Name: "{app}\wwwroot\*"
Type: filesandordirs; Name: "{app}\scripts\*"
Type: filesandordirs; Name: "{app}\Licenses\*"

[Files]
Source: "dist\publish\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "dist\publish\wwwroot\*"; DestDir: "{app}\wwwroot"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "dist\publish\scripts\*"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "dist\publish\Licenses\*"; DestDir: "{app}\Licenses"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
function IsWebView2Installed(): Boolean;
var
  Version: String;
begin
  Result :=
    (RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKLM64, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0'));
end;

function SimulateMissingWebView2(): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount() do
  begin
    if CompareText(ParamStr(I), '/SimulateMissingWebView2') = 0 then
      Result := True;
  end;
end;

function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
begin
  Result := True;

  // Non-interactive test hook: verifies setup aborts before writing files or registry.
  if SimulateMissingWebView2() then
  begin
    Log('Simulated missing WebView2 runtime: aborting installation.');
    Result := False;
    Exit;
  end;

  if not IsWebView2Installed() then
  begin
    if MsgBox('未检测到 Microsoft Edge WebView2 运行时，Chat Demo 必须依赖它才能启动。' + #13#10 +
              '安装程序将退出，不会安装文件。请先安装 WebView2 后重新运行本安装包。' + #13#10 + #13#10 +
              '是否现在打开 WebView2 官方下载页面？', mbConfirmation, MB_YESNO) = IDYES then
      ShellExec('open', 'https://developer.microsoft.com/microsoft-edge/webview2/', '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
    Result := False;
  end;
end;
