//! Sending keys and mouse buttons.
//!
//! @primitive ComputerInput
//! @invariants
//! - Every piece of input is checked right before it goes out (`Check`), and what Windows did not take is an error,
//!   never a silent "done".
//! - A click carries its position in the same batch as its buttons, so the user's mouse can't move it elsewhere.
//! - Nothing stays pressed (`held.rs`).
//!
//! @consumers `computer/native.rs`

use super::held::{free_stuck, HeldKeys};
use super::picture::across_screens;
use super::watch::mark;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use windows_sys::Win32::Foundation::{HWND, POINT};
use windows_sys::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME,
};
use windows_sys::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// Between two key events, and around a letter that has no key.
const KEY_MS: u64 = 15;
const LETTER_MS: u64 = 60;
const FREE_EVERY_MS: u64 = 500;
const FREE_TRIES: u32 = 240;

/// Whether the next piece of input may still go out.
pub type Check<'a> = &'a dyn Fn() -> Result<(), String>;

static STUCK: Mutex<Vec<u16>> = Mutex::new(Vec::new());

fn send(inputs: &[INPUT]) -> usize {
    unsafe {
        SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) as usize
    }
}

/// Why Windows would not take input at the moment: a sign-in or consent screen, or the lock screen, is up.
pub fn blocked() -> Option<&'static str> {
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return Some("secure_desktop_blocked");
        }
        let mut name = [0u16; 32];
        let mut size = 0;
        let read = GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            std::mem::size_of_val(&name) as u32,
            &mut size,
        );
        CloseDesktop(desktop);
        let length = name.iter().position(|unit| *unit == 0).unwrap_or(name.len());
        let usual = String::from_utf16_lossy(&name[..length]).eq_ignore_ascii_case("Default");
        (read != 0 && !usual).then_some("secure_desktop_blocked")
    }
}

fn refused() -> String {
    blocked().unwrap_or("input_blocked").to_string()
}

/// Waits until the user holds no Ctrl, Alt, Shift or Windows key: ours would combine with it.
pub fn hands_off() -> Result<(), String> {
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
                dwExtraInfo: mark(),
            },
        },
    }
}

/// An input that does nothing.
pub fn nudge() {
    send(&[mouse(0, 0, 0, MOUSEEVENTF_MOVE)]);
}

fn move_to(point: POINT) -> INPUT {
    let metric = |which| unsafe { GetSystemMetrics(which) };
    mouse(
        across_screens(point.x, metric(SM_XVIRTUALSCREEN), metric(SM_CXVIRTUALSCREEN)),
        across_screens(point.y, metric(SM_YVIRTUALSCREEN), metric(SM_CYVIRTUALSCREEN)),
        0,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
    )
}

/// Shows the app the mouse first: some only react to a button after they saw it come.
pub fn hover(point: POINT) -> Result<(), String> {
    if send(&[move_to(point)]) != 1 {
        return Err(refused());
    }
    std::thread::sleep(Duration::from_millis(40));
    Ok(())
}

pub fn click(point: POINT, right: bool, double: bool) -> Result<(), String> {
    let (down, up, button) = if right {
        (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, VK_RBUTTON)
    } else {
        (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, VK_LBUTTON)
    };
    let mut inputs = vec![move_to(point), mouse(0, 0, 0, down), mouse(0, 0, 0, up)];
    if double {
        inputs.extend([mouse(0, 0, 0, down), mouse(0, 0, 0, up)]);
    }
    let sent = send(&inputs);
    if sent == inputs.len() {
        return Ok(());
    }
    // Cut off between down and up.
    if sent > 0 && sent.is_multiple_of(2) {
        STUCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(button);
        free_soon();
    }
    Err(refused())
}

pub fn wheel(point: POINT, down: bool) -> Result<(), String> {
    let delta = if down { -120 } else { 120 };
    if send(&[move_to(point), mouse(0, 0, delta, MOUSEEVENTF_WHEEL)]) != 2 {
        return Err(refused());
    }
    std::thread::sleep(Duration::from_millis(KEY_MS));
    Ok(())
}

fn keyboard(code: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: code, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: mark() },
        },
    }
}

/// One key or mouse button, down or up.
fn send_key(code: u16, down: bool) -> bool {
    let input = match (code, down) {
        (VK_LBUTTON, false) => mouse(0, 0, 0, MOUSEEVENTF_LEFTUP),
        (VK_RBUTTON, false) => mouse(0, 0, 0, MOUSEEVENTF_RIGHTUP),
        _ => {
            // Arrows, Home, End, Page Up, Page Down, Insert and Delete, or the number pad would get them.
            let extended = if (0x21..=0x28).contains(&code) || code == 0x2d || code == 0x2e {
                KEYEVENTF_EXTENDEDKEY
            } else {
                0
            };
            let scan = unsafe { MapVirtualKeyW(u32::from(code), MAPVK_VK_TO_VSC) } as u16;
            keyboard(code, scan, extended | if down { 0 } else { KEYEVENTF_KEYUP })
        }
    };
    send(&[input]) == 1
}

/// Presses keys together and lets go of all of them. Many apps check late whether Ctrl or Shift is down, so there is
/// a moment between the steps. `check` runs before each key goes down.
pub fn press(codes: &[u16], check: Check) -> Result<(), String> {
    let pause = || std::thread::sleep(Duration::from_millis(KEY_MS));
    let mut held = HeldKeys::new(&send_key, &STUCK);
    for code in codes {
        check()?;
        if !held.press(*code) {
            return Err(refused());
        }
        pause();
    }
    let mut freed = true;
    while !held.is_empty() {
        freed &= held.release_last();
        pause();
    }
    if freed {
        Ok(())
    } else {
        Err(refused())
    }
}

/// Lets go of keys Windows kept down, now or as soon as it takes input again.
pub fn free_soon() {
    static TRYING: AtomicBool = AtomicBool::new(false);
    if free_stuck(&send_key, &STUCK) || TRYING.swap(true, SeqCst) {
        return;
    }
    std::thread::spawn(|| loop {
        let mut cleared = false;
        for _ in 0..FREE_TRIES {
            std::thread::sleep(Duration::from_millis(FREE_EVERY_MS));
            if free_stuck(&send_key, &STUCK) {
                cleared = true;
                break;
            }
        }
        TRYING.store(false, SeqCst);
        if !cleared || free_stuck(&send_key, &STUCK) || TRYING.swap(true, SeqCst) {
            break;
        }
    });
}

/// Where the next letters go: a classic text field, or the keyboard with its layout.
pub enum Writer {
    /// These take whole letters as messages, exactly and at once.
    Field(HWND),
    /// `None` while Caps Lock or an input method would change what a key writes.
    Keyboard(Option<HKL>),
}

impl Writer {
    pub fn for_window(hwnd: HWND) -> Self {
        text_field_in_focus(hwnd).map_or_else(|| Self::Keyboard(usable_keyboard(hwnd)), Self::Field)
    }

    pub fn write(&self, letter: char, check: Check) -> Result<(), String> {
        check()?;
        match self {
            Self::Field(field) => write_letter(*field, letter, check),
            Self::Keyboard(layout) => type_letter(letter, *layout, check),
        }
    }
}

fn text_field_in_focus(hwnd: HWND) -> Option<HWND> {
    let mut info: GUITHREADINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
    let mut pid = 0;
    let mut class = [0u16; 64];
    let length = unsafe {
        let thread = GetWindowThreadProcessId(hwnd, &mut pid);
        if GetGUIThreadInfo(thread, &mut info) == 0 || super::target::pid_of(info.hwndFocus) != pid {
            return None;
        }
        GetClassNameW(info.hwndFocus, class.as_mut_ptr(), class.len() as i32)
    };
    let class = String::from_utf16_lossy(&class[..length.max(0) as usize]).to_lowercase();
    (class.contains("edit") || class.contains("scintilla")).then_some(info.hwndFocus)
}

fn write_letter(field: HWND, letter: char, check: Check) -> Result<(), String> {
    if letter == '\n' {
        press(&[VK_RETURN], check)?;
        // Messages overtake keys, so the next letter waits until Enter has arrived.
        std::thread::sleep(Duration::from_millis(3 * LETTER_MS));
        return Ok(());
    }
    let mut answer = 0;
    for unit in letter.encode_utf16(&mut [0u16; 2]) {
        let taken = unsafe {
            SendMessageTimeoutW(field, WM_CHAR, usize::from(*unit), 1, SMTO_ABORTIFHUNG, 2_000, &mut answer)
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
fn type_letter(letter: char, keyboard_layout: Option<HKL>, check: Check) -> Result<(), String> {
    let mut units = [0u16; 2];
    let units = letter.encode_utf16(&mut units);
    let known = match (letter, keyboard_layout, &*units) {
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
        press(&[VK_SHIFT, code][usize::from(!shift)..], check)?;
        std::thread::sleep(Duration::from_millis(KEY_MS));
        return Ok(());
    }
    std::thread::sleep(Duration::from_millis(LETTER_MS));
    for unit in units {
        check()?;
        let pair = [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP]
            .map(|flags| keyboard(0, *unit, flags));
        if send(&pair) != 2 {
            return Err(refused());
        }
        std::thread::sleep(Duration::from_millis(LETTER_MS));
    }
    Ok(())
}
