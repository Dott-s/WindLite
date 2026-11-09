"""重建桌面快捷方式 WindLite（指向 windlite.pyw 启动器）。

用法: python scripts/make_shortcut.py
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYW = Path(sys.executable).with_name("pythonw.exe")


def main():
    ps = f"""
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = $ws.CreateShortcut("$desktop\\WindLite.lnk")
$lnk.TargetPath = '{PYW}'
$lnk.Arguments = '"{ROOT / "windlite.pyw"}"'
$lnk.WorkingDirectory = '{ROOT}'
$lnk.IconLocation = '{ROOT / "assets" / "icon.ico"}'
$lnk.Description = 'WindLite 终端 - 打开或启动'
$lnk.Save()
Write-Output "shortcut: $desktop\\WindLite.lnk"
"""
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)


if __name__ == "__main__":
    main()
