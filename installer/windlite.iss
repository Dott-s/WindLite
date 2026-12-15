; WindLite installer (Inno Setup 6)
; Build:  iscc installer\windlite.iss    (or scripts\build_installer.ps1)
#define MyAppName "WindLite"
#define MyAppVersion "1.0.1"
#define MyAppPublisher "WindLite"
#define MyAppExeName "WindLite.exe"
#define BuildDir "..\dist\WindLite"

[Setup]
AppId={{8E3C4B7A-5D21-4F6B-9C88-2A7B41D9E310}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppComments=轻量开源终端（WindTerm 平替）
DefaultDirName=D:\Program Files\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir=..\dist
OutputBaseFilename=WindLite-{#MyAppVersion}-setup
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=no
MinVersion=10.0

[Languages]
Name: "chinesesimp"; MessagesFile: "languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务:"
Name: "autostart"; Description: "开机后台常驻（托盘运行，双击启动几乎没有延迟）"; GroupDescription: "附加任务:"; Flags: unchecked

[Files]
Source: "{#BuildDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Comment: "打开 WindLite"
Name: "{autoprograms}\卸载 {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Comment: "打开 WindLite"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; \
    ValueName: "WindLite"; ValueData: """{app}\{#MyAppExeName}"" --resident"; \
    Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "立即启动 {#MyAppName}"; \
    Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\{#MyAppExeName}"; Parameters: "--quit"; Flags: runhidden; \
    RunOnceId: "StopWindLite"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\_internal"
Type: dirifempty; Name: "{app}"

[Code]
{ Stop a running instance before overwriting files (upgrade / reinstall). }
procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  Exe: String;
begin
  if CurStep = ssInstall then
  begin
    Exe := ExpandConstant('{app}\{#MyAppExeName}');
    if FileExists(Exe) then
    begin
      Exec(Exe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
      Sleep(600);
    end;
  end;
end;

{ The autostart entry can also be enabled from the app's settings dialog
  ("设置 → 启动 → 开机自启动"), in which case the installer's [Registry]
  entry above was not created -- remove it unconditionally on uninstall. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    RegDeleteValue(HKEY_CURRENT_USER,
      'Software\Microsoft\Windows\CurrentVersion\Run', 'WindLite');
end;
