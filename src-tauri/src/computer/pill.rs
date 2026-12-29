//! What the pill over other apps shows, and where it goes. The window itself is `control_pill.rs`.
//!
//! @primitive PillState
//! @invariants
//! - It shows only while an agent is in control or waits for the user's yes, and goes by the control's number, so
//!   news that arrives late never brings it back.
//! - Its right edge stays where it is while the text changes, so Stop doesn't move away from the mouse.
//! - It keeps inside the part of the screen that Windows leaves to apps.
//!
//! @consumers `control_pill.rs`, `computer/native.rs`

/// Between the pill and the edge of the screen, before scaling.
const GAP: i32 = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum News {
    /// The agent acts in this app now.
    Acting { lease: u64, app: String, window: isize },
    /// The user stepped in there.
    Paused { lease: u64, app: String, window: isize },
    /// The user said whether it may go on.
    Answered { lease: u64, go_on: bool },
    /// This control and every one before it ended.
    Over { lease: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    pub lease: u64,
    pub app: String,
    pub window: isize,
    pub paused: bool,
}

#[derive(Debug, Default)]
pub struct PillState {
    shown: Option<Shown>,
    over: u64,
}

impl PillState {
    pub fn shown(&self) -> Option<&Shown> {
        self.shown.as_ref()
    }

    /// Whether something changed.
    pub fn hear(&mut self, news: News) -> bool {
        let before = self.shown.clone();
        match news {
            News::Acting { lease, app, window } => self.show(Shown { lease, app, window, paused: false }),
            News::Paused { lease, app, window } => self.show(Shown { lease, app, window, paused: true }),
            News::Answered { lease, go_on } => {
                if let Some(shown) = self.shown.as_mut().filter(|shown| shown.lease == lease) {
                    shown.paused = false;
                    if !go_on {
                        self.shown = None;
                    }
                }
            }
            News::Over { lease } => {
                self.over = self.over.max(lease);
                if self.shown.as_ref().is_some_and(|shown| shown.lease <= lease) {
                    self.shown = None;
                }
            }
        }
        before != self.shown
    }

    fn show(&mut self, next: Shown) {
        if next.lease > self.over && self.shown.as_ref().is_none_or(|shown| shown.lease <= next.lease) {
            self.shown = Some(next);
        }
    }
}

/// In pixels of the whole desktop, which can be negative left of and above the main screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Area {
    pub fn holds(&self, x: i32, y: i32) -> bool {
        (self.left..self.right).contains(&x) && (self.top..self.bottom).contains(&y)
    }
}

/// Where the pill was put last, for the same stretch of control.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placed {
    pub screen: Area,
    pub pill: Area,
    /// It made way for a click, so it is at the bottom.
    pub low: bool,
}

/// `size` in pixels, `scale` as a percentage (150 for 1.5).
pub fn place(screen: Area, size: (i32, i32), scale: i32, low: bool, before: Option<Placed>) -> Placed {
    let (width, height) = size;
    let gap = GAP * scale / 100;
    let right = before
        .filter(|before| before.screen == screen)
        .map_or(screen.left + (screen.right - screen.left + width) / 2, |before| before.pill.right);
    let left = (right - width).min(screen.right - width).max(screen.left);
    let top = if low { screen.bottom - height - gap } else { screen.top + gap }.max(screen.top);
    let pill = Area { left, top, right: left + width, bottom: top + height };
    Placed { screen, pill, low }
}

/// Saved keys (`Mod+Alt+Escape`) the way Windows menus write them (`Ctrl+Alt+Esc`).
pub fn keys_in_menu(keys: &str) -> String {
    let parts = keys.split('+').map(str::trim).map(|part| match part {
        "Mod" | "Control" => "Ctrl",
        "Escape" => "Esc",
        "Delete" => "Del",
        part => part.strip_prefix("Arrow").unwrap_or(part),
    });
    parts.collect::<Vec<_>>().join("+")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acting(lease: u64) -> News {
        News::Acting { lease, app: "Notepad".to_string(), window: 1 }
    }

    fn paused(lease: u64) -> News {
        News::Paused { lease, app: "Notepad".to_string(), window: 1 }
    }

    #[test]
    fn it_shows_from_the_first_action_until_control_ends() {
        let mut state = PillState::default();
        assert!(state.hear(acting(5)));
        assert!(!state.hear(acting(5)), "the next action changes nothing");
        assert!(state.hear(News::Over { lease: 5 }));
        assert_eq!(state.shown(), None);
        // An action that was still on its way.
        assert!(!state.hear(acting(5)));
        assert!(!state.hear(paused(4)));
        assert!(state.hear(acting(6)));
    }

    #[test]
    fn stepping_in_pauses_it_until_the_answer() {
        let mut state = PillState::default();
        // Also when the user was quicker than the first action.
        state.hear(paused(5));
        assert!(state.shown().is_some_and(|shown| shown.paused));
        assert!(!state.hear(News::Answered { lease: 4, go_on: true }));
        assert!(state.hear(News::Answered { lease: 5, go_on: true }));
        assert!(state.shown().is_some_and(|shown| !shown.paused));
        state.hear(paused(5));
        state.hear(News::Answered { lease: 5, go_on: false });
        assert_eq!(state.shown(), None);
    }

    #[test]
    fn a_late_goodbye_leaves_the_next_chats_pill() {
        let mut state = PillState::default();
        state.hear(acting(5));
        state.hear(acting(6));
        assert!(!state.hear(News::Over { lease: 5 }));
        assert!(!state.hear(acting(5)));
        assert_eq!(state.shown().map(|shown| shown.lease), Some(6));
    }

    const SCREEN: Area = Area { left: 0, top: 0, right: 1_000, bottom: 700 };

    #[test]
    fn stop_stays_in_place_while_the_text_changes() {
        let first = place(SCREEN, (300, 30), 100, false, None);
        assert_eq!(first.pill, Area { left: 350, top: 8, right: 650, bottom: 38 });
        let next = place(SCREEN, (200, 30), 100, false, Some(first));
        assert_eq!(next.pill, Area { left: 450, top: 8, right: 650, bottom: 38 });
        // The screen left of the main one, at 150%: there it starts in the middle again.
        let left = Area { left: -1_920, top: -200, right: 0, bottom: 880 };
        let there = place(left, (450, 45), 150, false, Some(next));
        assert_eq!(there.pill, Area { left: -1_185, top: -188, right: -735, bottom: -143 });
    }

    #[test]
    fn it_makes_way_to_the_bottom_and_never_leaves_the_screen() {
        let first = place(SCREEN, (300, 30), 100, false, None);
        assert!(first.pill.holds(500, 20) && !first.pill.holds(500, 38));
        let low = place(SCREEN, (300, 30), 100, true, Some(first));
        assert_eq!(low.pill, Area { left: 350, top: 662, right: 650, bottom: 692 });
        let wide = place(SCREEN, (900, 30), 100, false, Some(first));
        assert_eq!((wide.pill.left, wide.pill.right), (0, 900));
    }

    #[test]
    fn the_menu_shows_keys_as_windows_does() {
        assert_eq!(keys_in_menu("Mod+Alt+Escape"), "Ctrl+Alt+Esc");
        assert_eq!(keys_in_menu("Mod+Shift+ArrowLeft"), "Ctrl+Shift+Left");
        assert_eq!(keys_in_menu("Alt+F9"), "Alt+F9");
    }
}
