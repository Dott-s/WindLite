"""Windows 开机自启动（HKCU\\...\\Run 注册表项）。

与安装包 ``installer/windlite.iss`` 写入的是同一个值名（``WindLite``），
所以「设置 → 启动 → 开机自启动」既能打开，也能关掉安装时勾选的后台常驻。
非 Windows 平台一律报告 ``supported: False``，前端据此把开关置灰。
"""
import os
import sys
from pathlib import Path

VALUE_NAME = "WindLite"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def _run_command():
    """当前这份代码/程序在注册表里应该写入的启动命令。"""
    exe = Path(sys.executable)
    if getattr(sys, "frozen", False) or "__compiled__" in globals():
        # 打包版：直接让 exe 以常驻模式启动
        return '"%s" --resident' % exe
    # 源码运行：用 pythonw 避免登录时闪一个控制台窗口
    pyw = exe.with_name("pythonw.exe")
    if pyw.exists():
        exe = pyw
    app_py = Path(__file__).resolve().parent.parent / "app.py"
    return '"%s" "%s" --resident' % (exe, app_py)


def _read_value():
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            value, _ = winreg.QueryValueEx(key, VALUE_NAME)
            return str(value or "")
    except FileNotFoundError:
        return ""
    except OSError:
        return ""


def status():
    """{"supported", "enabled", "command"}，供设置面板读取。"""
    if os.name != "nt":
        return {"supported": False, "enabled": False,
                "command": "", "method": "unsupported"}
    try:
        value = _read_value()
    except Exception:  # noqa: BLE001  (winreg 缺失 / 权限异常)
        return {"supported": False, "enabled": False,
                "command": "", "method": "unsupported"}
    return {"supported": True, "enabled": bool(value),
            "command": value, "method": "registry"}


def set_enabled(enabled):
    """打开/关闭开机自启动，返回最新的 :func:`status`。"""
    if os.name != "nt":
        raise OSError("当前平台不支持开机自启动设置")
    import winreg

    if enabled:
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_KEY, 0,
                                winreg.KEY_SET_VALUE) as key:
            winreg.SetValueEx(key, VALUE_NAME, 0, winreg.REG_SZ,
                              _run_command())
    else:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0,
                                winreg.KEY_SET_VALUE) as key:
                winreg.DeleteValue(key, VALUE_NAME)
        except FileNotFoundError:
            pass
    return status()
