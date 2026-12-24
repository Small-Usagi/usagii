//! Looking at and acting in other apps' windows for agents.
//!
//! @primitive ComputerControl
//! @invariants
//! - The engine decides who may use which app (`packages/engine/src/computer-use/service.ts`). This side checks again
//!   right before every input that the window still belongs to that program, is in front, and isn't covered.
//! - A program is known by its file, never by its title. Usagii's own windows are always refused.
//! - A press always runs through to its release, so stopping halfway leaves no key or button down.
//! - Input that isn't ours (`MARK`) counts as the user stepping in. The hooks only note that it happened, never what
//!   was typed, and exist only while an agent is in control.
//! - Values of password fields are never read, and the fields are painted over in pictures.
//!
//! @consumers `host_bridge.rs` (`computer.*` requests), `lib.rs` (Ctrl+Alt+Esc)

use serde_json::Value;

/// Runs one `computer.*` request. Blocking: call it off the async threads.
#[cfg(windows)]
pub fn run(kind: &str, args: &Value) -> Result<Value, String> {
    native::run(kind, args)
}

#[cfg(not(windows))]
pub fn run(_kind: &str, _args: &Value) -> Result<Value, String> {
    Err("unsupported".to_string())
}

/// Stops an action that is running, and refuses new ones for a moment, until the engine has stopped the agents.
pub fn stop_everything() {
    #[cfg(windows)]
    native::stop_everything();
}

/// The file name of the program behind a window, without `.exe`.
#[cfg(windows)]
pub use native::{open_windows, OpenWindow};

/// A key combination such as `ctrl+shift+s`, as Windows key codes with the held keys first.
///
/// Keys that leave the window (Windows key, Alt+Tab, Ctrl+Esc) are refused: the agent was allowed one app only.
fn parse_keys(text: &str) -> Option<Vec<u16>> {
    let parts: Vec<String> = text
        .split('+')
        .map(|part| part.trim().to_ascii_lowercase())
        .collect();
    let (last, held) = parts.split_last()?;
    let mut codes = Vec::new();
    for part in held {
        codes.push(match part.as_str() {
            "ctrl" | "control" => 0x11,
            "shift" => 0x10,
            "alt" => 0x12,
            _ => return None,
        });
    }
    let code = match last.as_str() {
        "enter" | "return" => 0x0d,
        "tab" => 0x09,
        "esc" | "escape" => 0x1b,
        "space" => 0x20,
        "backspace" => 0x08,
        "delete" | "del" => 0x2e,
        "insert" => 0x2d,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        key if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() => {
            u16::from(key.as_bytes()[0].to_ascii_uppercase())
        }
        key => {
            let number: u16 = key.strip_prefix('f')?.parse().ok()?;
            if !(1..=12).contains(&number) {
                return None;
            }
            0x6f + number
        }
    };
    let leaves = (codes.contains(&0x12) && (code == 0x09 || code == 0x1b || code == 0x20))
        || (codes.contains(&0x11) && code == 0x1b);
    if leaves {
        return None;
    }
    codes.push(code);
    Some(codes)
}

/// Shrinks a picture by averaging, so that it fits `max` pixels on its longer side. Input and output are RGB.
fn shrink(rgb: &[u8], width: usize, height: usize, max: usize) -> (Vec<u8>, usize, usize) {
    let longest = width.max(height);
    if longest <= max {
        return (rgb.to_vec(), width, height);
    }
    let (w, h) = (
        (width * max / longest).max(1),
        (height * max / longest).max(1),
    );
    let mut out = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        let (top, bottom) = (y * height / h, ((y + 1) * height / h).max(y * height / h + 1));
        for x in 0..w {
            let (left, right) = (x * width / w, ((x + 1) * width / w).max(x * width / w + 1));
            let mut sum = [0usize; 3];
            for row in top..bottom {
                let part = &rgb[(row * width + left) * 3..(row * width + right) * 3];
                for pixel in part.as_chunks::<3>().0 {
                    for (total, value) in sum.iter_mut().zip(pixel) {
                        *total += usize::from(*value);
                    }
                }
            }
            let count = (bottom - top) * (right - left);
            out.extend(sum.map(|total| (total / count) as u8));
        }
    }
    (out, w, h)
}

#[cfg(windows)]
mod native {
    use super::{parse_keys, shrink};
    use crate::platform::{self, UiaActionKind, UiaActionRequest};
    use base64::Engine as _;
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering::SeqCst};
    use std::sync::Mutex;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, OpenProcessToken,
        QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    /// On every input we send, so the hooks can tell it from the user's.
    const MARK: usize = 0x5553_4147;
    /// A knock against the desk is not stepping in.
    const MOVED_PIXELS: i32 = 24;
    const MAX_PICTURE: usize = 1366;
    const REFUSE_AFTER_STOP_MS: u64 = 2_000;
    /// Between two key events, and around a letter that has no key.
    const KEY_MS: u64 = 15;
    const LETTER_MS: u64 = 60;
    const PRINT_FULL_CONTENT: u32 = 2;

    static STOPS: AtomicU64 = AtomicU64::new(0);
    static STOPPED_AT: AtomicU64 = AtomicU64::new(0);
    static USER_ACTIVE: AtomicBool = AtomicBool::new(false);
    static MOVED: AtomicI32 = AtomicI32::new(0);
    static LAST_X: AtomicI32 = AtomicI32::new(i32::MIN);
    static LAST_Y: AtomicI32 = AtomicI32::new(i32::MIN);
    /// Thread of the hooks; 0 while nobody is in control.
    static WATCHER: AtomicU32 = AtomicU32::new(0);
    static WATCHER_LOCK: Mutex<()> = Mutex::new(());
    /// One action at a time.
    static ACTING: Mutex<()> = Mutex::new(());

    fn now() -> u64 {
        use std::sync::OnceLock;
        static START: OnceLock<std::time::Instant> = OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64 + 1
    }

    pub fn stop_everything() {
        STOPPED_AT.store(now(), SeqCst);
        STOPS.fetch_add(1, SeqCst);
    }

    pub fn run(kind: &str, args: &Value) -> Result<Value, String> {
        match kind {
            "computer.windows" => Ok(json!(open_windows()
                .iter()
                .map(|w| json!({
                    "window": format!("0x{:x}", w.hwnd),
                    "app": w.app,
                    "name": w.name,
                    "title": w.title,
                    "minimized": w.minimized,
                }))
                .collect::<Vec<_>>())),
            "computer.look" => look(args),
            "computer.act" => act(args),
            // The chat was stopped: end the action it was in.
            "computer.stop" => {
                STOPS.fetch_add(1, SeqCst);
                Ok(json!({}))
            }
            "computer.release" => {
                unwatch();
                Ok(json!({}))
            }
            _ => Err("unknown_request".to_string()),
        }
    }

    // ---- Windows and programs --------------------------------------------------------------------------------------

    pub struct OpenWindow {
        pub hwnd: isize,
        /// Program file in lower case, without `.exe`: what app rules go by.
        pub app: String,
        pub name: String,
        pub title: String,
        pub minimized: bool,
    }

    fn pid_of(hwnd: HWND) -> u32 {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        pid
    }

    fn program_file(pid: u32) -> Option<String> {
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
        let stem = std::path::Path::new(&path).file_stem()?.to_str()?.trim();
        (!stem.is_empty()).then(|| stem.to_string())
    }

    /// Store apps share one frame program; the app itself owns a window inside it.
    unsafe extern "system" fn find_inner(hwnd: HWND, found: LPARAM) -> i32 {
        let mut class = [0u16; 64];
        let length = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
        if String::from_utf16_lossy(&class[..length]) == "Windows.UI.Core.CoreWindow" {
            *(found as *mut u32) = pid_of(hwnd);
            return 0;
        }
        1
    }

    /// The program behind a window; `None` when it is Usagii, or can't be told.
    fn program_of(hwnd: HWND) -> Option<String> {
        let pid = pid_of(hwnd);
        if pid == 0 || pid == unsafe { GetCurrentProcessId() } {
            return None;
        }
        let mut name = program_file(pid)?;
        if name.eq_ignore_ascii_case("ApplicationFrameHost") {
            let mut inner = 0u32;
            unsafe { EnumChildWindows(hwnd, Some(find_inner), (&mut inner as *mut u32) as LPARAM) };
            name = program_file(inner)?;
        }
        let known = name.to_ascii_lowercase();
        // Another copy of Usagii, or a web view, which can be Usagii's own menu.
        (known != "usagii" && known != "msedgewebview2").then_some(name)
    }

    unsafe extern "system" fn collect(hwnd: HWND, list: LPARAM) -> i32 {
        if IsWindowVisible(hwnd) != 0 && GetWindowTextLengthW(hwnd) > 0 {
            (*(list as *mut Vec<HWND>)).push(hwnd);
        }
        1
    }

    /// Windows with a title, front to back.
    pub fn open_windows() -> Vec<OpenWindow> {
        let mut handles: Vec<HWND> = Vec::new();
        unsafe { EnumWindows(Some(collect), (&mut handles as *mut Vec<HWND>) as LPARAM) };
        let mut names: HashMap<isize, String> = HashMap::new();
        handles
            .into_iter()
            .filter_map(|hwnd| {
                let mut text = [0u16; 300];
                let length =
                    unsafe { GetWindowTextW(hwnd, text.as_mut_ptr(), text.len() as i32) }.max(0);
                let title = String::from_utf16_lossy(&text[..length as usize]);
                // The desktop itself.
                if title == "Program Manager" {
                    return None;
                }
                let name = names.entry(hwnd as isize).or_insert(program_of(hwnd)?).clone();
                Some(OpenWindow {
                    hwnd: hwnd as isize,
                    app: name.to_ascii_lowercase(),
                    name,
                    title,
                    minimized: unsafe { IsIconic(hwnd) } != 0,
                })
            })
            .take(128)
            .collect()
    }

    /// Whether the window's program runs as administrator while Usagii doesn't: Windows drops our input silently then.
    fn out_of_reach(pid: u32) -> bool {
        unsafe fn elevated(process: windows_sys::Win32::Foundation::HANDLE) -> Option<bool> {
            let mut token = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return (GetLastError() == ERROR_ACCESS_DENIED).then_some(true);
            }
            let mut info = TOKEN_ELEVATION { TokenIsElevated: 0 };
            let mut size = 0;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                (&mut info as *mut TOKEN_ELEVATION).cast(),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut size,
            );
            CloseHandle(token);
            (ok != 0).then_some(info.TokenIsElevated != 0)
        }
        unsafe {
            if elevated(GetCurrentProcess()) == Some(true) {
                return false;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return true;
            }
            let answer = elevated(process).unwrap_or(false);
            CloseHandle(process);
            answer
        }
    }

    struct Target {
        hwnd: HWND,
        app: String,
        id: String,
    }

    impl Target {
        /// The window the engine means, if it is still there and still belongs to the program the user allowed.
        fn from(args: &Value) -> Result<Self, String> {
            let text = |key: &str| args.get(key).and_then(Value::as_str).ok_or("invalid_args");
            let id = text("window")?.to_string();
            let raw = isize::from_str_radix(id.trim_start_matches("0x"), 16)
                .map_err(|_| "window_gone".to_string())?;
            let target = Self {
                hwnd: raw as HWND,
                app: text("app")?.to_string(),
                id,
            };
            target.check()?;
            Ok(target)
        }

        fn check(&self) -> Result<(), String> {
            let there = unsafe { IsWindow(self.hwnd) != 0 && IsWindowVisible(self.hwnd) != 0 };
            if !there || !self.owns(self.hwnd) {
                return Err("window_gone".to_string());
            }
            Ok(())
        }

        fn owns(&self, hwnd: HWND) -> bool {
            program_of(hwnd).is_some_and(|name| name.eq_ignore_ascii_case(&self.app))
        }

        fn rect(&self) -> Result<RECT, String> {
            let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let ok = unsafe { GetWindowRect(self.hwnd, &mut rect) };
            if ok == 0 || rect.right <= rect.left || rect.bottom <= rect.top {
                return Err("window_gone".to_string());
            }
            Ok(rect)
        }

        fn in_front(&self) -> bool {
            unsafe { GetForegroundWindow() == self.hwnd }
        }

        fn bring_to_front(&self) -> Result<(), String> {
            if unsafe { IsWindowEnabled(self.hwnd) } == 0 {
                return Err("dialog_open".to_string());
            }
            for _ in 0..10 {
                if self.in_front() {
                    return Ok(());
                }
                unsafe {
                    if IsIconic(self.hwnd) != 0 {
                        ShowWindow(self.hwnd, SW_RESTORE);
                    }
                    // Windows only lets the program that got the last input change the window in front.
                    send(&[mouse(0, 0, 0, MOUSEEVENTF_MOVE)]);
                    SetForegroundWindow(self.hwnd);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if self.in_front() {
                Ok(())
            } else {
                Err("not_in_front".to_string())
            }
        }
    }

    // ---- Looking ---------------------------------------------------------------------------------------------------

    fn look(args: &Value) -> Result<Value, String> {
        let target = Target::from(args)?;
        let picture = args.get("picture").and_then(Value::as_bool) == Some(true);
        let snapshot = platform::default_platform()
            .snapshot(Some(&target.id))
            .map_err(|_| "unreadable".to_string())?;
        let mut answer = serde_json::to_value(&snapshot).map_err(|_| "failed".to_string())?;
        // The handle could have passed to another program while the window was being read.
        target.check()?;
        if picture {
            if unsafe { IsIconic(target.hwnd) } != 0 {
                return Err("minimized".to_string());
            }
            answer["picture"] = photograph(&target)?;
        }
        Ok(answer)
    }

    fn photograph(target: &Target) -> Result<Value, String> {
        const MAX_PIXELS_BYTES: usize = 256 * 1024 * 1024;
        let failed = || "no_picture".to_string();
        let rect = target.rect()?;
        let (width, height) = (rect.right.saturating_sub(rect.left), rect.bottom.saturating_sub(rect.top));
        if width <= 0 || height <= 0 {
            return Err(failed());
        }
        let byte_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|pixels| pixels.checked_mul(4))
            .filter(|&bytes| bytes <= MAX_PIXELS_BYTES)
            .ok_or_else(failed)?;
        // Without knowing where passwords are there is no picture.
        let mut hidden = platform::windows::password_rects(target.hwnd as isize)
            .map_err(|_| failed())?;
        let mut pixels = vec![0u8; byte_len];
        let read = unsafe {
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() {
                false
            } else {
                let memory = CreateCompatibleDC(screen);
                if memory.is_null() {
                    ReleaseDC(std::ptr::null_mut(), screen);
                    false
                } else {
                    let bitmap = CreateCompatibleBitmap(screen, width, height);
                    if bitmap.is_null() {
                        DeleteDC(memory);
                        ReleaseDC(std::ptr::null_mut(), screen);
                        false
                    } else {
                        let before = SelectObject(memory, bitmap);
                        let printed = PrintWindow(target.hwnd, memory, PRINT_FULL_CONTENT);
                        SelectObject(memory, before);
                        let mut info: BITMAPINFO = std::mem::zeroed();
                        info.bmiHeader = BITMAPINFOHEADER {
                            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                            biWidth: width,
                            biHeight: -height,
                            biPlanes: 1,
                            biBitCount: 32,
                            ..std::mem::zeroed()
                        };
                        let lines = GetDIBits(
                            memory,
                            bitmap,
                            0,
                            height as u32,
                            pixels.as_mut_ptr().cast(),
                            &mut info,
                            DIB_RGB_COLORS,
                        );
                        DeleteObject(bitmap);
                        DeleteDC(memory);
                        ReleaseDC(std::ptr::null_mut(), screen);
                        printed != 0 && lines == height
                    }
                }
            }
        };
        if !read {
            return Err(failed());
        }
        // The handle could have been recycled to Usagii or another app during capture.
        target.check()?;
        // A field that moved or appeared in the meantime.
        hidden.extend(
            platform::windows::password_rects(target.hwnd as isize).map_err(|_| failed())?,
        );
        let (width, height) = (width as usize, height as usize);
        let mut rgb: Vec<u8> = pixels
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[2], p[1], p[0]])
            .collect();
        for (left, top, right, bottom) in hidden {
            let clamp = |value: i32, from: i32, max: usize| {
                value.saturating_sub(from).clamp(0, max as i32) as usize
            };
            let (from, to) = (clamp(left, rect.left, width), clamp(right, rect.left, width));
            for row in clamp(top, rect.top, height)..clamp(bottom, rect.top, height) {
                rgb[(row * width + from) * 3..(row * width + to.max(from)) * 3].fill(0);
            }
        }
        let (rgb, width, height) = shrink(&rgb, width, height, MAX_PICTURE);
        let mut file = Vec::new();
        let mut encoder = png::Encoder::new(&mut file, width as u32, height as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .and_then(|mut writer| writer.write_image_data(&rgb))
            .map_err(|_| failed())?;
        Ok(json!({
            "data": base64::engine::general_purpose::STANDARD.encode(&file),
            "width": width,
            "height": height,
        }))
    }

    // ---- Acting ----------------------------------------------------------------------------------------------------

    struct Guard {
        stops: u64,
        pause: bool,
    }

    impl Guard {
        fn check(&self) -> Result<(), String> {
            if STOPS.load(SeqCst) != self.stops {
                return Err("stopped".to_string());
            }
            if self.pause && USER_ACTIVE.load(SeqCst) {
                return Err("user_active".to_string());
            }
            Ok(())
        }
    }

    fn act(args: &Value) -> Result<Value, String> {
        let guard = Guard {
            stops: STOPS.load(SeqCst),
            pause: args.get("pause").and_then(Value::as_bool) != Some(false),
        };
        let stopped_at = STOPPED_AT.load(SeqCst);
        if stopped_at != 0 && now() - stopped_at < REFUSE_AFTER_STOP_MS {
            return Err("stopped".to_string());
        }
        let _one = ACTING.lock().map_err(|_| "failed".to_string())?;
        let watched = watch();
        if guard.pause {
            watched?;
            if args.get("resume").and_then(Value::as_bool) == Some(true) {
                MOVED.store(0, SeqCst);
                USER_ACTIVE.store(false, SeqCst);
            }
        }
        guard.check()?;
        let target = Target::from(args)?;
        if out_of_reach(pid_of(target.hwnd)) {
            return Err("runs_as_admin".to_string());
        }
        let text = |key: &str| args.get(key).and_then(Value::as_str);
        match text("action").unwrap_or_default() {
            kind @ ("press" | "set_text" | "focus") => {
                target.check()?;
                let request = UiaActionRequest {
                    generation: args.get("generation").and_then(Value::as_u64).unwrap_or(0),
                    ref_id: text("ref").unwrap_or_default().to_string(),
                    action: match kind {
                        "press" => UiaActionKind::Invoke,
                        "set_text" => UiaActionKind::SetValue,
                        _ => UiaActionKind::Focus,
                    },
                    value: text("text").map(str::to_string),
                    window_hwnd: Some(target.hwnd as isize),
                };
                platform::default_platform().invoke(&request).map_err(|error| {
                    if error.starts_with("stale_ref") {
                        "stale"
                    } else {
                        "not_possible"
                    }
                    .to_string()
                })?;
            }
            kind @ ("click" | "scroll") => {
                target.bring_to_front()?;
                let point = point_in(&target, args)?;
                guard.check()?;
                hands_off()?;
                move_to(point);
                std::thread::sleep(Duration::from_millis(40));
                guard.check()?;
                hands_off()?;
                uncovered(&target, point)?;
                if kind == "scroll" {
                    let steps = args.get("steps").and_then(Value::as_i64).unwrap_or(0).clamp(-30, 30);
                    for _ in 0..steps.abs() {
                        guard.check()?;
                        hands_off()?;
                        uncovered(&target, point)?;
                        let delta = if steps > 0 { -120 } else { 120 };
                        send(&[mouse(0, 0, delta, MOUSEEVENTF_WHEEL)]);
                        std::thread::sleep(Duration::from_millis(15));
                    }
                } else {
                    let (down, up) = match text("button") {
                        Some("right") => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                    };
                    let mut inputs = vec![mouse(0, 0, 0, down), mouse(0, 0, 0, up)];
                    if args.get("double").and_then(Value::as_bool) == Some(true) {
                        inputs.extend([mouse(0, 0, 0, down), mouse(0, 0, 0, up)]);
                    }
                    send(&inputs);
                }
            }
            "type" => {
                target.bring_to_front()?;
                let text = text("text").unwrap_or_default().replace("\r\n", "\n");
                let field = text_field_in_focus(target.hwnd);
                let keyboard = usable_keyboard(target.hwnd);
                for (typed, letter) in text.chars().enumerate() {
                    let step = guard.check().and_then(|()| {
                        hands_off()?;
                        if target.in_front() { Ok(()) } else { Err("not_in_front".to_string()) }
                    });
                    if let Err(code) = step {
                        return Err(format!("{code}:{typed}"));
                    }
                    match field {
                        Some(field) => write_letter(field, letter)
                            .map_err(|code| format!("{code}:{typed}"))?,
                        None => type_letter(letter, keyboard),
                    }
                }
            }
            "keys" => {
                let codes = parse_keys(text("keys").unwrap_or_default())
                    .ok_or_else(|| "keys_refused".to_string())?;
                target.bring_to_front()?;
                hands_off()?;
                guard.check()?;
                press(&codes);
            }
            _ => return Err("invalid_args".to_string()),
        }
        // Give the app a moment to show what changed.
        std::thread::sleep(Duration::from_millis(250));
        Ok(json!({}))
    }

    /// `x` and `y` are parts of the window, 0 to 1, so they hold when it moves or the picture was made smaller.
    fn point_in(target: &Target, args: &Value) -> Result<POINT, String> {
        let part = |key: &str| {
            args.get(key)
                .and_then(Value::as_f64)
                .filter(|value| (0.0..=1.0).contains(value))
                .ok_or_else(|| "invalid_args".to_string())
        };
        let (x, y) = (part("x")?, part("y")?);
        let rect = target.rect()?;
        let along = |from: i32, to: i32, part: f64| {
            (from + (f64::from(to - from) * part) as i32).min(to - 1)
        };
        Ok(POINT { x: along(rect.left, rect.right, x), y: along(rect.top, rect.bottom, y) })
    }

    /// Another program's window over that point would get the click.
    fn uncovered(target: &Target, point: POINT) -> Result<(), String> {
        let root = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        if root == target.hwnd || (!root.is_null() && target.owns(root)) {
            Ok(())
        } else {
            Err("covered".to_string())
        }
    }

    /// Waits until the user holds no Ctrl, Alt, Shift or Windows key: ours would combine with it.
    fn hands_off() -> Result<(), String> {
        for _ in 0..20 {
            let held = [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
                .iter()
                .any(|code| unsafe { GetAsyncKeyState(i32::from(*code)) } < 0);
            if !held {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        Err("user_active".to_string())
    }

    fn send(inputs: &[INPUT]) {
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            )
        };
    }

    fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: data as _,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: MARK,
                },
            },
        }
    }

    fn move_to(point: POINT) {
        let (left, top, width, height) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2),
                GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2),
            )
        };
        let scale = |value: i32, size: i32| {
            ((i64::from(value) * 65_536 + i64::from(size) / 2) / i64::from(size)) as i32
        };
        send(&[mouse(
            scale(point.x - left, width),
            scale(point.y - top, height),
            0,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )]);
    }

    fn key(code: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        // Arrows, Home, End, Page Up, Page Down, Insert and Delete, or the number pad would get them.
        let extended = if (0x21..=0x28).contains(&code) || code == 0x2d || code == 0x2e {
            KEYEVENTF_EXTENDEDKEY
        } else {
            0
        };
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: code,
                    wScan: unsafe { MapVirtualKeyW(u32::from(code), MAPVK_VK_TO_VSC) } as u16,
                    dwFlags: flags | extended,
                    time: 0,
                    dwExtraInfo: MARK,
                },
            },
        }
    }

    /// Presses keys together and lets go of all of them. Many apps check late whether Ctrl or Shift is down, so there
    /// is a moment between the steps; nothing can end this halfway.
    fn press(codes: &[u16]) {
        let down = codes.iter().map(|code| key(*code, 0));
        let up = codes.iter().rev().map(|code| key(*code, KEYEVENTF_KEYUP));
        for input in down.chain(up) {
            send(&[input]);
            std::thread::sleep(Duration::from_millis(KEY_MS));
        }
    }

    /// The classic text field that has the cursor. These take whole letters as messages, exactly and at once.
    fn text_field_in_focus(hwnd: HWND) -> Option<HWND> {
        let mut info: GUITHREADINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        let mut pid = 0;
        let mut class = [0u16; 64];
        let length = unsafe {
            let thread = GetWindowThreadProcessId(hwnd, &mut pid);
            if GetGUIThreadInfo(thread, &mut info) == 0 || pid_of(info.hwndFocus) != pid {
                return None;
            }
            GetClassNameW(info.hwndFocus, class.as_mut_ptr(), class.len() as i32)
        };
        let class = String::from_utf16_lossy(&class[..length.max(0) as usize]).to_lowercase();
        (class.contains("edit") || class.contains("scintilla")).then_some(info.hwndFocus)
    }

    fn write_letter(field: HWND, letter: char) -> Result<(), String> {
        if letter == '\n' {
            press(&[VK_RETURN]);
            // Messages overtake keys, so the next letter waits until Enter has arrived.
            std::thread::sleep(Duration::from_millis(3 * LETTER_MS));
            return Ok(());
        }
        let mut answer = 0;
        for unit in letter.encode_utf16(&mut [0u16; 2]) {
            let taken = unsafe {
                SendMessageTimeoutW(
                    field,
                    WM_CHAR,
                    usize::from(*unit),
                    1,
                    SMTO_ABORTIFHUNG,
                    2_000,
                    &mut answer,
                )
            };
            if taken == 0 {
                return Err("timeout".to_string());
            }
        }
        Ok(())
    }

    /// The keyboard layout of the window, or `None` while Caps Lock or an input method would change what a key writes.
    fn usable_keyboard(hwnd: HWND) -> Option<HKL> {
        const IMC_GETOPENSTATUS: usize = 5;
        unsafe {
            if GetKeyState(i32::from(VK_CAPITAL)) & 1 != 0 {
                return None;
            }
            let helper = ImmGetDefaultIMEWnd(hwnd);
            let mut open = 0usize;
            if !helper.is_null() {
                let sent = SendMessageTimeoutW(
                    helper,
                    WM_IME_CONTROL,
                    IMC_GETOPENSTATUS,
                    0,
                    SMTO_ABORTIFHUNG,
                    300,
                    &mut open,
                );
                if sent == 0 || open != 0 {
                    return None;
                }
            }
            Some(GetKeyboardLayout(GetWindowThreadProcessId(hwnd, std::ptr::null_mut())))
        }
    }

    /// Presses the letter's own key where the keyboard has one. Apps often read a letter without a key late and then
    /// see a later one instead, so those are sent slowly.
    fn type_letter(letter: char, keyboard: Option<HKL>) {
        let mut units = [0u16; 2];
        let units = letter.encode_utf16(&mut units);
        let known = match (letter, keyboard, &*units) {
            ('\n', ..) => Some((VK_RETURN, false)),
            ('\t', ..) => Some((VK_TAB, false)),
            (_, Some(layout), [unit]) => {
                let found = unsafe { VkKeyScanExW(*unit, layout) };
                // Alone or with Shift; not with Ctrl or Alt, which apps take as shortcuts.
                matches!(found >> 8, 0 | 1).then_some(((found & 0xff) as u16, found >> 8 == 1))
            }
            _ => None,
        };
        if let Some((code, shift)) = known {
            press(&[VK_SHIFT, code][usize::from(!shift)..]);
            std::thread::sleep(Duration::from_millis(KEY_MS));
            return;
        }
        std::thread::sleep(Duration::from_millis(LETTER_MS));
        for unit in units {
            send(&[KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP].map(|flags| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: 0,
                        wScan: *unit,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: MARK,
                    },
                },
            }));
            std::thread::sleep(Duration::from_millis(LETTER_MS));
        }
    }

    // ---- Noticing the user -----------------------------------------------------------------------------------------

    unsafe extern "system" fn on_key(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let event = &*(lparam as *const KBDLLHOOKSTRUCT);
            if event.dwExtraInfo != MARK {
                USER_ACTIVE.store(true, SeqCst);
                let held = |key: u16| GetAsyncKeyState(i32::from(key)) < 0;
                // Usagii's shortcut does this too, unless another program took it first.
                if event.vkCode == u32::from(VK_ESCAPE) && held(VK_CONTROL) && held(VK_MENU) {
                    stop_everything();
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let event = &*(lparam as *const MSLLHOOKSTRUCT);
            let last = (LAST_X.swap(event.pt.x, SeqCst), LAST_Y.swap(event.pt.y, SeqCst));
            if event.dwExtraInfo != MARK {
                if wparam as u32 != WM_MOUSEMOVE {
                    USER_ACTIVE.store(true, SeqCst);
                } else if last.0 != i32::MIN {
                    let step = (event.pt.x - last.0).abs() + (event.pt.y - last.1).abs();
                    if MOVED.fetch_add(step, SeqCst) + step > MOVED_PIXELS {
                        USER_ACTIVE.store(true, SeqCst);
                    }
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    /// Starts noticing the user's own input. Refuses to go on without it: the user asked for the pause.
    fn watch() -> Result<(), String> {
        let _lock = WATCHER_LOCK.lock().map_err(|_| "failed".to_string())?;
        if WATCHER.load(SeqCst) != 0 {
            return Ok(());
        }
        let (ready, started) = std::sync::mpsc::channel();
        std::thread::spawn(move || unsafe {
            let keys = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), std::ptr::null_mut(), 0);
            let moves = SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), std::ptr::null_mut(), 0);
            let ok = !keys.is_null() && !moves.is_null();
            let mut message: MSG = std::mem::zeroed();
            // Makes the queue `unwatch` posts to.
            PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
            if ok {
                WATCHER.store(GetCurrentThreadId(), SeqCst);
            }
            let _ = ready.send(ok);
            while ok && GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {}
            for hook in [keys, moves] {
                if !hook.is_null() {
                    UnhookWindowsHookEx(hook);
                }
            }
        });
        if started.recv_timeout(Duration::from_secs(3)) == Ok(true) {
            Ok(())
        } else {
            Err("cannot_pause".to_string())
        }
    }

    fn unwatch() {
        let Ok(_lock) = WATCHER_LOCK.lock() else {
            return;
        };
        let thread = WATCHER.swap(0, SeqCst);
        if thread != 0 {
            unsafe { PostThreadMessageW(thread, WM_QUIT, 0, 0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_that_leave_the_window_are_refused() {
        assert_eq!(parse_keys("Ctrl+Shift+S"), Some(vec![0x11, 0x10, 0x53]));
        assert_eq!(parse_keys("enter"), Some(vec![0x0d]));
        assert_eq!(parse_keys("alt+F4"), Some(vec![0x12, 0x73]));
        for refused in [
            "win+r", "win", "alt+tab", "ctrl+esc", "ctrl+alt+esc", "alt+space", "f13", "", "ctrl+", "+",
        ] {
            assert_eq!(parse_keys(refused), None, "{refused}");
        }
    }

    #[test]
    fn a_big_picture_shrinks_and_keeps_its_shape() {
        let (same, w, h) = shrink(&[7; 2 * 2 * 3], 2, 2, 10);
        assert_eq!((same.len(), w, h), (12, 2, 2));
        let (small, w, h) = shrink(&vec![200; 40 * 20 * 3], 40, 20, 10);
        assert_eq!((w, h), (10, 5));
        assert!(small.len() == 150 && small.iter().all(|value| *value == 200));
    }

    #[cfg(windows)]
    #[test]
    fn a_window_that_is_gone_or_not_the_allowed_program_is_refused() {
        for args in [
            serde_json::json!({ "window": "0x1", "app": "notepad" }),
            serde_json::json!({ "window": "nonsense", "app": "notepad" }),
        ] {
            assert_eq!(run("computer.look", &args), Err("window_gone".to_string()));
        }
        assert_eq!(run("computer.look", &serde_json::json!({})), Err("invalid_args".to_string()));
        assert_eq!(run("computer.nope", &serde_json::json!({})), Err("unknown_request".to_string()));
    }

}
