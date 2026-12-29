//! The pill over other apps while an agent controls the computer, and Stop everything in the tray menu.
//!
//! @primitive ControlPill
//! @invariants
//! - The window never takes the keyboard from the app the agent works in: it can't be activated, and it is shown and
//!   moved with `SWP_NOACTIVATE`, never through Tauri's own `show`.
//! - It appears only after its page has drawn the current state and said how big that is.
//! - It makes way for the agent's clicks (`make_way`), and agents can't click it: it is Usagii's own window.
//! - No part of stopping waits for it. The stop keys, the hooks and the tray work without it.
//! - Its page is in no capability, and the commands here refuse every other page.
//! - One thread does all the work, so callers on the input hooks never wait.
//!
//! @consumers `computer/native.rs`, `tray.rs`, `window_events.rs`, `packages/ui/src/control-pill.tsx`

use crate::computer::pill::{keys_in_menu, place, Area, News, PillState, Placed};
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::menu::MenuItem;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, Wry};

const LABEL: &str = "control-pill";
pub(crate) const STOP_TEXT: &str = "Stop everything";
const MAKE_WAY_WAIT: Duration = Duration::from_millis(500);

enum Job {
    News(News),
    Keys(String),
    /// The page is there and wants to know what to show.
    Watch(Channel<Value>),
    Size { drawing: u64, width: i32, height: i32, scale: i32 },
    MakeWay { x: i32, y: i32, done: Sender<()> },
}

static JOBS: OnceLock<Sender<Job>> = OnceLock::new();

fn send(job: Job) {
    if let Some(jobs) = JOBS.get() {
        let _ = jobs.send(job);
    }
}

/// Once, at start. `stop` is the tray's item: it can be used only while an agent is in control.
pub(crate) fn set_up(app: AppHandle, stop: MenuItem<Wry>) {
    let (jobs, inbox) = channel();
    if JOBS.set(jobs).is_ok() {
        std::thread::spawn(move || Pill::new(app, stop).work(&inbox));
    }
}

pub fn tell(news: News) {
    send(Job::News(news));
}

/// The stop keys in effect, as the app saves them.
pub fn show_keys(keys: &str) {
    send(Job::Keys(keys.to_string()));
}

/// Moves the pill out of the way when it is over the point an agent is about to click.
pub fn make_way(x: i32, y: i32) {
    let (done, moved) = channel();
    send(Job::MakeWay { x, y, done });
    let _ = moved.recv_timeout(MAKE_WAY_WAIT);
}

/// With the main window gone, this one must not keep the app running.
pub(crate) fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

struct Pill {
    app: AppHandle,
    stop: MenuItem<Wry>,
    state: PillState,
    keys: String,
    page: Option<Channel<Value>>,
    window: Option<isize>,
    /// Counts what the page was told, so a size is only used for what is shown now.
    drawing: u64,
    /// Width, height and scale of the current drawing.
    size: Option<(i32, i32, i32)>,
    low: bool,
    placed: Option<Placed>,
    avoid: Option<(i32, i32)>,
}

impl Pill {
    fn new(app: AppHandle, stop: MenuItem<Wry>) -> Self {
        Self {
            app,
            stop,
            state: PillState::default(),
            keys: String::new(),
            page: None,
            window: None,
            drawing: 0,
            size: None,
            low: false,
            placed: None,
            avoid: None,
        }
    }

    fn work(mut self, inbox: &Receiver<Job>) {
        while let Ok(job) = inbox.recv() {
            match job {
                Job::News(news) => {
                    if self.state.hear(news) {
                        self.refresh();
                    }
                }
                Job::Keys(keys) => {
                    if self.keys != keys {
                        self.keys = keys;
                        self.refresh();
                    }
                }
                Job::Watch(page) => {
                    self.page = Some(page);
                    self.draw();
                }
                Job::Size { drawing, width, height, scale } => {
                    if drawing == self.drawing && width > 0 && height > 0 {
                        self.size = Some((width, height, scale));
                        self.put();
                    }
                }
                Job::MakeWay { x, y, done } => {
                    self.avoid = Some((x, y));
                    if self.placed.is_some_and(|placed| placed.pill.holds(x, y)) {
                        self.low = !self.low;
                        self.put();
                    }
                    let _ = done.send(());
                }
            }
        }
    }

    fn refresh(&mut self) {
        let shown = self.state.shown().is_some();
        let _ = self.stop.set_enabled(shown);
        let _ = self.stop.set_text(if shown {
            // Windows puts what follows the tab at the right, where menus show their keys.
            format!("{STOP_TEXT}\t{}", keys_in_menu(&self.keys))
        } else {
            STOP_TEXT.to_string()
        });
        if !shown {
            self.size = None;
            self.placed = None;
            self.low = false;
            self.avoid = None;
            if let Some(window) = self.window {
                screen::hide(window);
            }
            return;
        }
        if self.window.is_none() {
            match self.open() {
                Ok(window) => self.window = Some(window),
                Err(err) => eprintln!("usagii: the control pill could not be opened: {err}"),
            }
        }
        self.draw();
    }

    fn draw(&mut self) {
        let (Some(shown), Some(page)) = (self.state.shown(), self.page.as_ref()) else {
            return;
        };
        self.drawing += 1;
        let _ = page.send(json!({
            "drawing": self.drawing,
            "lease": shown.lease,
            "app": shown.app,
            "paused": shown.paused,
            "keys": self.keys,
        }));
    }

    fn put(&mut self) {
        let (Some(window), Some(shown), Some((width, height, scale))) = (self.window, self.state.shown(), self.size)
        else {
            return;
        };
        let Some(screen) = screen::around(shown.window) else {
            return;
        };
        let mut placed = place(screen, (width, height), scale, self.low, self.placed);
        if self.placed.is_none() && self.avoid.is_some_and(|(x, y)| placed.pill.holds(x, y)) {
            self.low = !self.low;
            placed = place(screen, (width, height), scale, self.low, self.placed);
        }
        screen::show(window, placed.pill);
        self.placed = Some(placed);
    }

    fn open(&self) -> tauri::Result<isize> {
        let mut builder = WebviewWindowBuilder::new(&self.app, LABEL, WebviewUrl::App("control-pill.html".into()))
            .title("Usagii")
            .inner_size(320.0, 32.0)
            .min_inner_size(1.0, 1.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focusable(false)
            .focused(false)
            .visible(false);
        // WebView2 opens a second window on the same profile only with the same arguments.
        let main = self.app.config().app.windows.iter().find(|window| window.label == "main");
        if let Some(args) = main.and_then(|window| window.additional_browser_args.as_deref()) {
            builder = builder.additional_browser_args(args);
        }
        screen::handle(&builder.build()?)
    }
}

#[cfg(windows)]
mod screen {
    use super::Area;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        SWP_SHOWWINDOW,
    };

    pub fn handle(window: &tauri::WebviewWindow) -> tauri::Result<isize> {
        Ok(window.hwnd()?.0 as isize)
    }

    /// The screen a window is on, without the taskbar.
    pub fn around(window: isize) -> Option<Area> {
        let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let read = unsafe { GetMonitorInfoW(MonitorFromWindow(window as _, MONITOR_DEFAULTTONEAREST), &mut info) };
        let work = info.rcWork;
        (read != 0).then_some(Area { left: work.left, top: work.top, right: work.right, bottom: work.bottom })
    }

    pub fn show(window: isize, area: Area) {
        let (width, height) = (area.right - area.left, area.bottom - area.top);
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        unsafe { SetWindowPos(window as _, HWND_TOPMOST, area.left, area.top, width, height, flags) };
    }

    pub fn hide(window: isize) {
        let flags = SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER;
        unsafe { SetWindowPos(window as _, std::ptr::null_mut(), 0, 0, 0, 0, flags) };
    }
}

/// Computer use is for Windows only, so nothing ever asks for the pill elsewhere.
#[cfg(not(windows))]
mod screen {
    use super::Area;

    pub fn handle(_window: &tauri::WebviewWindow) -> tauri::Result<isize> {
        Ok(0)
    }

    pub fn around(_window: isize) -> Option<Area> {
        None
    }

    pub fn show(_window: isize, _area: Area) {}

    pub fn hide(_window: isize) {}
}

fn only_the_pill(webview: &tauri::Webview) -> Result<(), String> {
    is_the_pill(webview.label()).then_some(()).ok_or_else(|| "unauthorized_window".to_string())
}

fn is_the_pill(label: &str) -> bool {
    label == LABEL
}

#[tauri::command]
pub(crate) fn control_pill_watch(webview: tauri::Webview, page: Channel<Value>) -> Result<(), String> {
    only_the_pill(&webview)?;
    send(Job::Watch(page));
    Ok(())
}

/// How big the page drew it, in pixels of the screen.
#[tauri::command]
pub(crate) fn control_pill_size(
    webview: tauri::Webview,
    drawing: u64,
    width: i32,
    height: i32,
    scale: i32,
) -> Result<(), String> {
    only_the_pill(&webview)?;
    send(Job::Size { drawing, width: width.clamp(0, 4_000), height: height.clamp(0, 400), scale: scale.clamp(50, 1_000) });
    Ok(())
}

/// The user's yes to the question in the chat. The engine takes it only for the control that is paused.
#[tauri::command]
pub(crate) fn control_pill_go_on(app: AppHandle, webview: tauri::Webview, lease: u64) -> Result<(), String> {
    only_the_pill(&webview)?;
    crate::host_bridge::notify_engine(&app, "computer.go_on", json!({ "lease": lease }));
    Ok(())
}

#[tauri::command]
pub(crate) fn control_pill_stop(webview: tauri::Webview) -> Result<(), String> {
    only_the_pill(&webview)?;
    crate::hotkey::stop_now();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_its_own_page_may_press_its_buttons() {
        assert!(is_the_pill("control-pill"));
        for label in ["main", "preview-1", "detached-pane-1", "control-pill-2", ""] {
            assert!(!is_the_pill(label), "{label}");
        }
    }

    #[test]
    fn without_a_window_nothing_waits() {
        tell(News::Over { lease: 1 });
        let start = std::time::Instant::now();
        make_way(1, 1);
        assert!(start.elapsed() < MAKE_WAY_WAIT);
    }
}
