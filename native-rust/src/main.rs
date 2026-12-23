#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const CLASS_NAME: &[u16] = &[
    86, 111, 108, 110, 97, 78, 97, 116, 105, 118, 101, 87, 105, 110, 100, 111, 119, 0,
];
const WINDOW_TITLE: &[u16] = &[
    86, 111, 108, 110, 97, 32, 45, 32, 82, 117, 115, 116, 32, 112, 114, 111, 116, 111, 116,
    121, 112, 101, 0,
];
const INFO_TEXT: &[u16] = &[
    82, 117, 115, 116, 32, 110, 97, 116, 105, 118, 101, 32, 85, 73, 32, 112, 114, 111, 116,
    111, 116, 121, 112, 101, 0,
];
const BUTTON_TEXT: &[u16] = &[
    84, 101, 115, 116, 32, 87, 105, 110, 100, 111, 119, 115, 32, 55, 32, 85, 73, 0,
];
const DIALOG_TEXT: &[u16] = &[
    78, 97, 116, 105, 118, 101, 32, 87, 105, 110, 51, 50, 32, 119, 105, 110, 100, 111, 119,
    32, 119, 97, 115, 32, 99, 114, 101, 97, 116, 101, 100, 32, 115, 117, 99, 99, 101, 115,
    115, 102, 117, 108, 108, 121, 46, 0,
];
const BUTTON_ID: usize = 1001;

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_CREATE => {
            CreateWindowExW(
                0,
                wide("STATIC").as_ptr(),
                INFO_TEXT.as_ptr(),
                WS_CHILD | WS_VISIBLE,
                24,
                24,
                360,
                28,
                hwnd,
                null_mut(),
                GetModuleHandleW(null()),
                null(),
            );
            CreateWindowExW(
                0,
                wide("BUTTON").as_ptr(),
                BUTTON_TEXT.as_ptr(),
                WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                24,
                68,
                190,
                32,
                hwnd,
                BUTTON_ID as _,
                GetModuleHandleW(null()),
                null(),
            );
            0
        }
        WM_COMMAND if (wparam & 0xffff) == BUTTON_ID => {
            MessageBoxW(hwnd, DIALOG_TEXT.as_ptr(), WINDOW_TITLE.as_ptr(), MB_OK | MB_ICONINFORMATION);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn main() {
    unsafe {
        let instance = GetModuleHandleW(null());
        let class = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(window_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: instance,
            hIcon: null_mut(),
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: (COLOR_WINDOW + 1) as _,
            lpszMenuName: null(),
            lpszClassName: CLASS_NAME.as_ptr(),
        };

        if RegisterClassW(&class) == 0 {
            return;
        }

        let hwnd = CreateWindowExW(
            0,
            CLASS_NAME.as_ptr(),
            WINDOW_TITLE.as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            440,
            180,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return;
        }

        ShowWindow(hwnd, SW_SHOW);
        UpdateWindow(hwnd);

        let mut message = std::mem::zeroed::<MSG>();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}
