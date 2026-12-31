//! Key combinations as text: the ones an agent presses, and the one that stops it.

const VK_BACK: u16 = 0x08;
const VK_TAB: u16 = 0x09;
const VK_RETURN: u16 = 0x0d;
pub const VK_SHIFT: u16 = 0x10;
pub const VK_CONTROL: u16 = 0x11;
pub const VK_ALT: u16 = 0x12;
const VK_PAUSE: u16 = 0x13;
const VK_ESCAPE: u16 = 0x1b;
const VK_SPACE: u16 = 0x20;
const VK_INSERT: u16 = 0x2d;
const VK_DELETE: u16 = 0x2e;
const VK_F1: u16 = 0x70;

/// The key with this name, in lower case. The names of the browser (`arrowleft`) and short ones (`left`) both work.
fn key_code(name: &str) -> Option<u16> {
    Some(match name {
        "enter" | "return" => VK_RETURN,
        "tab" => VK_TAB,
        "esc" | "escape" => VK_ESCAPE,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" | "del" => VK_DELETE,
        "insert" => VK_INSERT,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        key if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() => {
            u16::from(key.as_bytes()[0].to_ascii_uppercase())
        }
        key => {
            let number: u16 = key.strip_prefix('f')?.parse().ok()?;
            (1..=24).contains(&number).then_some(VK_F1 - 1 + number)?
        }
    })
}

/// A key combination such as `ctrl+shift+s`, as Windows key codes with the held keys first.
///
/// Keys that leave the window (Windows key, Alt+Tab, Ctrl+Esc) are refused: the agent was allowed one app only.
pub fn parse_keys(text: &str) -> Option<Vec<u16>> {
    let parts: Vec<String> = text.split('+').map(|part| part.trim().to_ascii_lowercase()).collect();
    let (last, held) = parts.split_last()?;
    let mut codes = Vec::new();
    for part in held {
        codes.push(match part.as_str() {
            "ctrl" | "control" => VK_CONTROL,
            "shift" => VK_SHIFT,
            "alt" => VK_ALT,
            _ => return None,
        });
    }
    let code = key_code(last)?;
    if code > VK_F1 + 11 {
        return None;
    }
    let leaves = (codes.contains(&VK_ALT) && [VK_TAB, VK_ESCAPE, VK_SPACE].contains(&code))
        || (codes.contains(&VK_CONTROL) && code == VK_ESCAPE);
    if leaves {
        return None;
    }
    codes.push(code);
    Some(codes)
}

/// Whether these keys copy or cut into the clipboard.
pub fn copies(codes: &[u16]) -> bool {
    let (ctrl, shift, alt) = held(codes);
    !alt && match codes.last() {
        Some(&key) if key == u16::from(b'C') || key == u16::from(b'X') || key == VK_INSERT => ctrl,
        Some(&VK_DELETE) => shift && !ctrl,
        _ => false,
    }
}

/// Whether these keys paste the clipboard.
pub fn pastes(codes: &[u16]) -> bool {
    let (ctrl, shift, alt) = held(codes);
    match codes.last() {
        Some(&key) if key == u16::from(b'V') => ctrl,
        Some(&VK_INSERT) => shift && !ctrl && !alt,
        _ => false,
    }
}

fn held(codes: &[u16]) -> (bool, bool, bool) {
    (codes.contains(&VK_CONTROL), codes.contains(&VK_SHIFT), codes.contains(&VK_ALT))
}

/// The keys that stop computer use from any app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AbortKeys {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: u16,
}

impl AbortKeys {
    /// Reads keys as the app saves them (`Mod+Alt+Escape`). `packages/shared/src/computer-abort-keys.ts` has the same
    /// rules for Settings; `packages/shared/fixtures/computer-abort-keys.json` keeps the two alike.
    ///
    /// The error says why Windows can't or shouldn't give Usagii these keys everywhere: `too_simple` would take keys
    /// people type with, `reserved` belongs to Windows, `unsupported` has no fixed key.
    pub fn parse(text: &str) -> Result<Self, &'static str> {
        let parts: Vec<String> = text.split('+').map(|part| part.trim().to_ascii_lowercase()).collect();
        let (last, held) = parts.split_last().ok_or("unsupported")?;
        let mut keys = Self { ctrl: false, alt: false, shift: false, key: 0 };
        for part in held {
            match part.as_str() {
                "mod" | "ctrl" | "control" => keys.ctrl = true,
                "alt" | "option" => keys.alt = true,
                "shift" => keys.shift = true,
                "meta" | "win" | "super" | "command" | "cmd" => return Err("reserved"),
                _ => return Err("unsupported"),
            }
        }
        keys.key = match last.as_str() {
            "pause" => VK_PAUSE,
            name => key_code(name).ok_or("unsupported")?,
        };
        let is_f_key = keys.key >= VK_F1 && keys.key < VK_F1 + 24;
        let reserved = keys.key == VK_F1 + 11
            || (keys.alt && (keys.key == VK_TAB || keys.key == VK_F1 + 3))
            || (keys.alt && !keys.ctrl && (keys.key == VK_ESCAPE || keys.key == VK_SPACE))
            || (keys.ctrl && !keys.alt && keys.key == VK_ESCAPE)
            || (keys.ctrl && keys.alt && keys.key == VK_DELETE);
        if reserved {
            return Err("reserved");
        }
        let modifiers = usize::from(keys.ctrl) + usize::from(keys.alt) + usize::from(keys.shift);
        if modifiers >= 2 || (is_f_key && (keys.ctrl || keys.alt)) {
            Ok(keys)
        } else {
            Err("too_simple")
        }
    }

    /// Whether an agent's key press is this combination: it would stop itself.
    pub fn matches(&self, codes: &[u16]) -> bool {
        codes.last() == Some(&self.key) && held(codes) == (self.ctrl, self.shift, self.alt)
    }

    /// In one number, for the input hook, which must not wait for a lock. Never 0.
    pub fn pack(&self) -> u32 {
        u32::from(self.key)
            | u32::from(self.ctrl) << 16
            | u32::from(self.alt) << 17
            | u32::from(self.shift) << 18
    }

    pub fn unpack(packed: u32) -> Option<Self> {
        (packed != 0).then_some(Self {
            ctrl: packed & (1 << 16) != 0,
            alt: packed & (1 << 17) != 0,
            shift: packed & (1 << 18) != 0,
            key: (packed & 0xffff) as u16,
        })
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
    fn copying_and_pasting_are_told_from_other_keys() {
        let codes = |text: &str| parse_keys(text).expect(text);
        for text in ["ctrl+c", "ctrl+x", "ctrl+shift+c", "ctrl+insert", "shift+delete"] {
            assert!(copies(&codes(text)) && !pastes(&codes(text)), "{text}");
        }
        for text in ["ctrl+v", "ctrl+shift+v", "ctrl+alt+v", "ctrl+alt+shift+v", "shift+insert"] {
            assert!(pastes(&codes(text)) && !copies(&codes(text)), "{text}");
        }
        for text in ["c", "v", "alt+v", "delete", "insert", "ctrl+s"] {
            assert!(!pastes(&codes(text)) && !copies(&codes(text)), "{text}");
        }
    }

    #[test]
    fn the_stop_keys_follow_the_shared_rules() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../packages/shared/fixtures/computer-abort-keys.json"
        ))
        .expect("fixture");
        for case in fixture.as_array().expect("list") {
            let keys = case["keys"].as_str().expect("keys");
            let problem = case["problem"].as_str();
            assert_eq!(AbortKeys::parse(keys).err(), problem, "{keys}");
        }
    }

    #[test]
    fn the_stop_keys_survive_packing_and_know_themselves() {
        let keys = AbortKeys::parse("Mod+Alt+Escape").expect("default");
        assert_eq!(AbortKeys::unpack(keys.pack()), Some(keys));
        assert_eq!(AbortKeys::unpack(0), None);
        let other = AbortKeys::parse("Mod+Shift+F9").expect("other");
        assert!(other.matches(&parse_keys("shift+ctrl+f9").expect("keys")));
        assert!(!other.matches(&parse_keys("ctrl+f9").expect("keys")));
    }
}
