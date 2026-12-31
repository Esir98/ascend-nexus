// A hidden top-level window receives shell notifications, including Explorer restarts.
use std::{
    ptr::{null, null_mut},
    sync::OnceLock,
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};

const CALLBACK: u32 = WM_APP + 18;
const OPEN: usize = 101;
const EXIT: usize = 102;
const KEY_SELECT: u32 = NIN_SELECT | 1;
static TASKBAR: OnceLock<u32> = OnceLock::new();

pub fn error(text: &str) {
    let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            w!("Ascend Nexus"),
            MB_OK | MB_ICONERROR,
        );
    }
}

fn notify(hwnd: HWND, action: u32) -> bool {
    // LoadImageW uses a shared resource. Windows owns its lifetime.
    unsafe {
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd,
            uID: 1,
            ..Default::default()
        };
        if action == NIM_ADD {
            data.hIcon = LoadImageW(
                GetModuleHandleW(null()),
                101usize as _,
                IMAGE_ICON,
                GetSystemMetrics(SM_CXSMICON),
                GetSystemMetrics(SM_CYSMICON),
                LR_SHARED,
            );
            if data.hIcon.is_null() {
                return false;
            }
            data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
            data.uCallbackMessage = CALLBACK;
            for (dst, unit) in data
                .szTip
                .iter_mut()
                .zip("Ascend Nexus  ·  单击打开大屏，右键退出".encode_utf16())
            {
                *dst = unit;
            }
        }
        if Shell_NotifyIconW(action, &data) == 0 {
            return false;
        }
        if action == NIM_ADD {
            data.Anonymous.uVersion = NOTIFYICON_VERSION_4;
            let modern = Shell_NotifyIconW(NIM_SETVERSION, &data) != 0;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, modern as isize);
        }
        true
    }
}

fn menu() -> HMENU {
    unsafe {
        let popup = CreatePopupMenu();
        if !popup.is_null() {
            AppendMenuW(popup, MF_STRING, OPEN, w!("打开大屏"));
            AppendMenuW(popup, MF_SEPARATOR, 0, null());
            AppendMenuW(popup, MF_STRING, EXIT, w!("退出 Ascend Nexus"));
            SetMenuDefaultItem(popup, OPEN as u32, 0);
        }
        popup
    }
}

fn popup(hwnd: HWND) {
    unsafe {
        let m = menu();
        if m.is_null() {
            return;
        }
        let mut pt = POINT::default();
        GetCursorPos(&mut pt);
        SetForegroundWindow(hwnd);
        let id = TrackPopupMenu(
            m,
            TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY,
            pt.x,
            pt.y,
            0,
            hwnd,
            null(),
        );
        DestroyMenu(m);
        PostMessageW(hwnd, WM_NULL, 0, 0);
        if id != 0 {
            PostMessageW(hwnd, WM_COMMAND, id as usize, 0);
        }
    }
}

unsafe extern "system" fn handler(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        // Version 4 also sends mouse messages. Handle each gesture only once.
        CALLBACK => match (GetWindowLongPtrW(hwnd, GWLP_USERDATA) != 0, lp as u32 & 0xffff) {
            (true, WM_CONTEXTMENU) | (false, WM_RBUTTONUP) => popup(hwnd),
            (true, NIN_SELECT | KEY_SELECT) | (false, WM_LBUTTONUP) => super::open_dashboard(),
            _ => {}
        },
        WM_COMMAND => match wp & 0xffff {
            OPEN => super::open_dashboard(),
            EXIT => {
                DestroyWindow(hwnd);
            }
            _ => {}
        },
        WM_DESTROY => {
            notify(hwnd, NIM_DELETE);
            PostQuitMessage(0);
        }
        _ if msg != 0 && TASKBAR.get() == Some(&msg) => {
            if !notify(hwnd, NIM_ADD) {
                SetTimer(hwnd, 1, 2000, None);
            }
        }
        WM_TIMER if wp == 1 => {
            if notify(hwnd, NIM_ADD) {
                KillTimer(hwnd, 1);
            }
        }
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    0
}

pub fn install() -> Option<HWND> {
    unsafe {
        let instance = GetModuleHandleW(null());
        TASKBAR.get_or_init(|| RegisterWindowMessageW(w!("TaskbarCreated")));
        let class = WNDCLASSW {
            lpfnWndProc: Some(handler),
            hInstance: instance,
            lpszClassName: w!("AscendNexus.Tray"),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return None;
        }
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class.lpszClassName,
            w!("Ascend Nexus"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return None;
        }
        if !notify(hwnd, NIM_ADD) {
            DestroyWindow(hwnd);
            return None;
        }
        Some(hwnd)
    }
}

pub fn run() {
    unsafe {
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn shell_icon_menu_and_exit() {
        let hwnd = install().expect("Shell_NotifyIconW failed");
        unsafe {
            assert_eq!(IsWindowVisible(hwnd), 0);
            let m = menu();
            assert_eq!(GetMenuItemID(m, 0), OPEN as u32);
            assert_eq!(GetMenuItemID(m, 2), EXIT as u32);
            DestroyMenu(m);
            assert_ne!(PostMessageW(hwnd, WM_COMMAND, EXIT, 0), 0);
        }
        run();
        unsafe {
            assert_eq!(IsWindow(hwnd), 0);
        }
    }
}
