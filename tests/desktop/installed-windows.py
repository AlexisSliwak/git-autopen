"""Drive only the installed test package on a disposable Windows runner."""

import ctypes as c
import os
from pathlib import Path
import subprocess
import sys
import time
from ctypes import wintypes as w

if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    raise RuntimeError("A disposable GitHub-hosted Windows runner is required")

user = c.WinDLL("user32", use_last_error=True)
kernel = c.WinDLL("kernel32", use_last_error=True)
user.FindWindowW.restype = w.HWND
user.FindWindowW.argtypes = [w.LPCWSTR, w.LPCWSTR]
user.FindWindowExW.restype = w.HWND
user.FindWindowExW.argtypes = [w.HWND, w.HWND, w.LPCWSTR, w.LPCWSTR]
user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user.IsWindowVisible.argtypes = [w.HWND]
user.GetDlgItem.argtypes = [w.HWND, c.c_int]
user.GetDlgItem.restype = w.HWND
user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
user.SendMessageTimeoutW.argtypes = [
    w.HWND, w.UINT, w.WPARAM, c.c_void_p, w.UINT, w.UINT, c.c_void_p
]
kernel.OpenProcess.restype = w.HANDLE
kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
kernel.QueryFullProcessImageNameW.argtypes = [
    w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)
]
kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
kernel.CloseHandle.argtypes = [w.HANDLE]


def wait_for(find, label):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        found = find()
        if found:
            return found
        time.sleep(0.15)
    raise TimeoutError(label)


def check_window(executable, version):
    channel = "Nightly" if "-nightly." in version else "Stable"
    title = f"Git Autopen · {channel} v{version}"

    def visible():
        window = user.FindWindowW(None, title)
        return window if window and user.IsWindowVisible(window) else None

    window = wait_for(visible, title)
    pid = w.DWORD()
    user.GetWindowThreadProcessId(window, c.byref(pid))
    process = kernel.OpenProcess(0x101000, False, pid)
    if not process:
        raise c.WinError(c.get_last_error())
    try:
        image = c.create_unicode_buffer(32768)
        length = w.DWORD(len(image))
        if not kernel.QueryFullProcessImageNameW(process, 0, image, c.byref(length)):
            raise c.WinError(c.get_last_error())
        if not executable.samefile(image.value):
            raise RuntimeError("Another installation opened")
        if not user.PostMessageW(window, 0x0010, 0, 0):  # WM_CLOSE
            raise c.WinError(c.get_last_error())
        if kernel.WaitForSingleObject(process, 30000) != 0:
            raise TimeoutError("Git Autopen did not exit")
        print("Confirmed the running version", version)
    finally:
        kernel.CloseHandle(process)


def windows(parent, class_name):
    window = None
    while True:
        window = user.FindWindowExW(parent, window, class_name, None)
        if not window:
            return
        yield window


def choose(prompt, button_id):
    def find():
        for dialog in windows(None, "#32770"):
            if not user.IsWindowVisible(dialog):
                continue
            for label in windows(dialog, "Static"):
                text = c.create_unicode_buffer(4096)
                if user.SendMessageTimeoutW(label, 0x000D, len(text), text, 2, 500, None):
                    if text.value.startswith(prompt):
                        return user.GetDlgItem(dialog, button_id)
        return None

    button = wait_for(find, prompt)
    if not user.PostMessageW(button, 0x00F5, 0, 0):  # BM_CLICK
        raise c.WinError(c.get_last_error())


action, path, *args = sys.argv[1:]
exe = Path(path).resolve(strict=action != 'restart')
if not exe.is_relative_to(Path(os.environ["LOCALAPPDATA"]).resolve(strict=True)):
    raise RuntimeError("Unexpected installation directory")
if action in ("shortcut", "restart") and exe.name == "Git Autopen.exe":
    if action == "shortcut":
        link = Path(args[1]).resolve(strict=True)
        if link.name != "Git Autopen.lnk" or not link.is_relative_to(Path(os.environ["APPDATA"])):
            raise RuntimeError("Unexpected shortcut")
        os.startfile(link)
    check_window(exe, args[0])
elif action == "remove" and exe.name == "Uninstall Git Autopen.exe":
    # NSIS copies the uninstaller to a temporary directory before showing
    # its dialogs. Match the exact prompts, including the app's own copy.
    process = subprocess.Popen([exe])
    choose("Are you sure you want to uninstall Git Autopen?", 1)
    choose("Also delete local Git Autopen data?", 6)
    choose("Permanently delete these records and drafts?", 6)
    if process.wait(timeout=60) != 0:
        raise RuntimeError("Uninstallation failed")
else:
    raise RuntimeError("Unknown installed application test")
