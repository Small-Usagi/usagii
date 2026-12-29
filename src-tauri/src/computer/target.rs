//! Open windows, the programs behind them, and whether one may be used right now.

use super::programs::{is_off_limits, program_key};
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, HANDLE, HWND, LPARAM, POINT, RECT,
};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// The field of Explorer's Run dialog, which can start anything.
const RUN_DIALOG_FIELD: i32 = 12_298;

pub struct OpenWindow {
    pub hwnd: isize,
    /// Program file in lower case, without `.exe`: what app rules are listed by.
    pub app: String,
    pub name: String,
    /// Which program of that name it is (`program_key`).
    pub path: String,
    pub pid: u32,
    pub title: String,
    pub minimized: bool,
}

#[derive(Clone, PartialEq)]
struct Program {
    name: String,
    key: String,
}

pub fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    pid
}

fn program_file(pid: u32) -> Option<Program> {
    let mut buffer = [0u16; 1024];
    let mut size = buffer.len() as u32;
    let ok = unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size);
        CloseHandle(process);
        ok
    };
    if ok == 0 {
        return None;
    }
    let path = OsString::from_wide(&buffer[..size as usize]);
    let name = std::path::Path::new(&path).file_stem()?.to_str()?.trim().to_string();
    (!name.is_empty()).then(|| Program { name, key: program_key(&path.to_string_lossy()) })
}

fn class_of(hwnd: HWND) -> String {
    let mut class = [0u16; 64];
    let length = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) }.max(0);
    String::from_utf16_lossy(&class[..length as usize])
}

/// Store apps share one frame program; the app itself owns a window inside it.
unsafe extern "system" fn find_inner(hwnd: HWND, found: LPARAM) -> i32 {
    if class_of(hwnd) == "Windows.UI.Core.CoreWindow" {
        *(found as *mut u32) = pid_of(hwnd);
        return 0;
    }
    1
}

/// Whether `program` is Windows' own `ApplicationFrameHost.exe` in `System32`.
fn is_system_frame_host(program: &Program) -> bool {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let expected = program_key(&format!(r"{root}\System32\ApplicationFrameHost.exe"));
    program.key == expected
}

/// The program behind a window and its effective process id; `None` when agents never get it, or when it can't be told.
fn program_of(hwnd: HWND) -> Option<(Program, u32)> {
    let mut pid = pid_of(hwnd);
    if pid == 0 || pid == unsafe { GetCurrentProcessId() } {
        return None;
    }
    let mut program = program_file(pid)?;
    if is_system_frame_host(&program) {
        let mut inner = 0u32;
        unsafe { EnumChildWindows(hwnd, Some(find_inner), (&mut inner as *mut u32) as LPARAM) };
        if inner == 0 || inner == unsafe { GetCurrentProcessId() } {
            return None;
        }
        pid = inner;
        program = program_file(inner)?;
    }
    let run_dialog = program.name.eq_ignore_ascii_case("explorer")
        && class_of(hwnd) == "#32770"
        && !unsafe { GetDlgItem(hwnd, RUN_DIALOG_FIELD) }.is_null();
    (!run_dialog && !is_off_limits(&program.name)).then_some((program, pid))
}

/// On another virtual desktop, or a Store app Windows put to sleep: nobody can see it.
fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    read == 0 && cloaked != 0
}

unsafe extern "system" fn collect(hwnd: HWND, list: LPARAM) -> i32 {
    if IsWindowVisible(hwnd) != 0 && GetWindowTextLengthW(hwnd) > 0 && !is_cloaked(hwnd) {
        (*(list as *mut Vec<HWND>)).push(hwnd);
    }
    1
}

/// Windows with a title, front to back.
pub fn open_windows() -> Vec<OpenWindow> {
    let mut handles: Vec<HWND> = Vec::new();
    unsafe { EnumWindows(Some(collect), (&mut handles as *mut Vec<HWND>) as LPARAM) };
    handles
        .into_iter()
        .filter_map(|hwnd| {
            let mut text = [0u16; 300];
            let length = unsafe { GetWindowTextW(hwnd, text.as_mut_ptr(), text.len() as i32) }.max(0);
            let title = String::from_utf16_lossy(&text[..length as usize]);
            // The desktop itself.
            if title == "Program Manager" {
                return None;
            }
            let (program, pid) = program_of(hwnd)?;
            Some(OpenWindow {
                hwnd: hwnd as isize,
                app: program.name.to_ascii_lowercase(),
                name: program.name,
                path: program.key,
                pid,
                title,
                minimized: unsafe { IsIconic(hwnd) } != 0,
            })
        })
        .take(128)
        .collect()
}

/// How much Windows trusts a process. `None` when it won't say.
unsafe fn integrity(process: HANDLE) -> Option<u32> {
    let mut token = std::ptr::null_mut();
    if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
        // Only a process above ours is closed to us.
        return (GetLastError() == ERROR_ACCESS_DENIED).then_some(u32::MAX);
    }
    // The label, with room for the id it points to.
    let mut buffer = [0u64; 16];
    let mut size = 0;
    let ok = GetTokenInformation(
        token,
        TokenIntegrityLevel,
        buffer.as_mut_ptr().cast(),
        std::mem::size_of_val(&buffer) as u32,
        &mut size,
    );
    CloseHandle(token);
    if ok == 0 {
        return None;
    }
    let sid = (*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
    let count = *GetSidSubAuthorityCount(sid);
    (count > 0).then(|| *GetSidSubAuthority(sid, u32::from(count) - 1))
}

/// Whether the window's program runs above Usagii (as administrator): Windows drops our input silently then.
pub fn out_of_reach(pid: u32) -> bool {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return true;
        }
        let (theirs, ours) = (integrity(process), integrity(GetCurrentProcess()));
        CloseHandle(process);
        !matches!((theirs, ours), (Some(theirs), Some(ours)) if theirs <= ours)
    }
}

pub struct Target {
    pub hwnd: HWND,
    pub id: String,
    pid: u32,
    program: Program,
}

impl Target {
    /// The window the engine means, if it is still there and still belongs to the program the user allowed.
    pub fn from(args: &Value) -> Result<Self, String> {
        let text = |key: &str| args.get(key).and_then(Value::as_str).ok_or("invalid_args");
        let id = text("window")?.to_string();
        let raw = isize::from_str_radix(id.trim_start_matches("0x"), 16)
            .map_err(|_| "window_gone".to_string())?;
        let target = Self {
            hwnd: raw as HWND,
            id,
            pid: args.get("pid").and_then(Value::as_u64).ok_or("invalid_args")? as u32,
            program: Program { name: text("app")?.to_string(), key: text("path")?.to_string() },
        };
        target.check()?;
        Ok(target)
    }

    /// Same window, same process, same program file as the engine asked the user about.
    pub fn check(&self) -> Result<(), String> {
        let there = unsafe { IsWindow(self.hwnd) != 0 && IsWindowVisible(self.hwnd) != 0 };
        let matches = program_of(self.hwnd).is_some_and(|(program, pid)| {
            pid == self.pid
                && program.key == self.program.key
                && program.name.eq_ignore_ascii_case(&self.program.name)
        });
        if !there || !matches || is_cloaked(self.hwnd) {
            return Err("window_gone".to_string());
        }
        Ok(())
    }

    pub fn owns(&self, hwnd: HWND) -> bool {
        program_of(hwnd).is_some_and(|(program, _)| {
            program.key == self.program.key && program.name.eq_ignore_ascii_case(&self.program.name)
        })
    }

    /// The program's name as questions about it show it.
    pub fn name(&self) -> String {
        program_of(self.hwnd).map_or_else(|| self.program.name.clone(), |(program, _)| program.name)
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn rect(&self) -> Result<RECT, String> {
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        let ok = unsafe { GetWindowRect(self.hwnd, &mut rect) };
        if ok == 0 || rect.right <= rect.left || rect.bottom <= rect.top {
            return Err("window_gone".to_string());
        }
        Ok(rect)
    }

    fn is_front(&self) -> bool {
        unsafe { GetForegroundWindow() == self.hwnd }
    }

    /// Right before every input: this window, of this program, has the keyboard.
    pub fn in_front(&self) -> Result<(), String> {
        if !self.is_front() {
            return Err(super::input::blocked().unwrap_or("focus_changed").to_string());
        }
        self.check()
    }

    pub fn bring_to_front(&self, check: impl Fn() -> Result<(), String>) -> Result<(), String> {
        if unsafe { IsWindowEnabled(self.hwnd) } == 0 {
            return Err("dialog_open".to_string());
        }
        for _ in 0..10 {
            check()?;
            if self.is_front() {
                break;
            }
            unsafe {
                if IsIconic(self.hwnd) != 0 {
                    ShowWindow(self.hwnd, SW_RESTORE);
                }
                // Windows only lets the program that got the last input change the window in front.
                super::input::nudge();
                SetForegroundWindow(self.hwnd);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        self.in_front()
    }

    /// Another program's window over that point would get the click.
    pub fn uncovered(&self, point: POINT) -> Result<(), String> {
        let root = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        if root == self.hwnd || (!root.is_null() && self.owns(root)) {
            Ok(())
        } else {
            Err("covered".to_string())
        }
    }
}

/// Open programs, one entry each, for Settings.
pub fn open_programs() -> Vec<(String, String, String)> {
    let mut programs: HashMap<String, (String, String)> = HashMap::new();
    for window in open_windows() {
        programs.entry(window.app).or_insert((window.name, window.path));
    }
    let mut list: Vec<_> = programs.into_iter().map(|(app, (name, path))| (app, name, path)).collect();
    list.sort();
    list
}
