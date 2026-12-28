//! Telling programs apart, and the ones agents never get.

/// Where people prove who they are, or decide what may run as administrator: consent and sign-in dialogs, the lock
/// screen, Windows Security and Task Manager.
const SYSTEM: [&str; 15] = [
    "consent",
    "credentialuibroker",
    "credentialenrollmentmanager",
    "logonui",
    "lockapp",
    "winlogon",
    "sechealthui",
    "securityhealthhost",
    "securityhealthservice",
    "securityhealthsystray",
    "useraccountcontrolsettings",
    "taskmgr",
    "wininit",
    "csrss",
    "lsass",
];

/// Whether agents never get this program, whatever the rules say. `name` is the file name without `.exe`.
///
/// Usagii itself, also a second copy, its engine, and web views: one can be Usagii's own menu.
pub fn is_off_limits(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("usagii") || name == "msedgewebview2" || SYSTEM.contains(&name.as_str())
}

/// What a program is known by: its whole path in lower case. Folders that only carry a version count as the same
/// one, so an app that updates itself stays the same app.
pub fn program_key(path: &str) -> String {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path).replace('/', r"\").to_lowercase();
    let parts: Vec<&str> = path.split('\\').collect();
    let folders = parts.len().saturating_sub(1);
    parts
        .iter()
        .enumerate()
        .map(|(index, part)| if index < folders { without_version(part) } else { (*part).to_string() })
        .collect::<Vec<_>>()
        .join(r"\")
}

fn is_version(text: &str) -> bool {
    text.contains('.') && text.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

fn without_version(folder: &str) -> String {
    if is_version(folder) {
        return "*".to_string();
    }
    if folder.strip_prefix("app-").is_some_and(is_version) {
        return "app-*".to_string();
    }
    // Store apps: `Name_1.2.3.4_x64__publisher`.
    let mut parts: Vec<&str> = folder.split('_').collect();
    if parts.len() >= 4 && is_version(parts[1]) {
        parts[1] = "*";
        return parts.join("_");
    }
    folder.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_file_name_somewhere_else_is_another_program() {
        let real = program_key(r"C:\Windows\System32\notepad.exe");
        assert_eq!(real, program_key(r"\\?\c:\windows\system32\NOTEPAD.EXE"));
        assert_ne!(real, program_key(r"C:\Users\me\Downloads\notepad.exe"));
    }

    #[test]
    fn an_update_keeps_the_program_the_same() {
        for (before, after) in [
            (r"C:\Users\me\AppData\Local\slack\app-4.40.1\slack.exe", r"C:\Users\me\AppData\Local\slack\app-4.41.0\slack.exe"),
            (
                r"C:\Program Files\WindowsApps\Microsoft.WindowsNotepad_11.1.2.0_x64__8wekyb3d8bbwe\Notepad\Notepad.exe",
                r"C:\Program Files\WindowsApps\Microsoft.WindowsNotepad_11.9.0.0_x64__8wekyb3d8bbwe\Notepad\Notepad.exe",
            ),
            (r"C:\Tools\1.2.3\tool.exe", r"C:\Tools\1.3\tool.exe"),
        ] {
            assert_eq!(program_key(before), program_key(after));
        }
        // Another publisher, a plain number, and the file itself still count.
        for (one, other) in [
            (r"C:\W\Notepad_1.0_x64__aaa\n.exe", r"C:\W\Notepad_1.0_x64__bbb\n.exe"),
            (r"C:\Python312\python.exe", r"C:\Python313\python.exe"),
            (r"C:\Tools\1.2.exe", r"C:\Tools\1.3.exe"),
        ] {
            assert_ne!(program_key(one), program_key(other));
        }
    }

    #[test]
    fn sign_in_windows_and_usagii_are_off_limits() {
        for name in ["Consent", "CredentialUIBroker", "SecHealthUI", "Taskmgr", "usagii", "usagii-engine", "msedgewebview2"] {
            assert!(is_off_limits(name), "{name}");
        }
        for name in ["notepad", "explorer", "msedge", "WindowsTerminal"] {
            assert!(!is_off_limits(name), "{name}");
        }
    }
}
