//! Injectable native masked prompt port (S2.22). No WebView, no credential in
//! arguments, logs or status. Owned buffers are zeroed on every exit path.

use std::sync::Mutex;

use zeroize::Zeroizing;

use crate::private_key::{BrokerCode, PromptCatalog, PromptPort};

const PRIVATE_PIPE_SUFFIX: &str = "-private-v1";
const PRIVATE_VERSION: u8 = 1;
const MAX_FRAME_BYTES: usize = 512;

/// A masked, native key entry boundary. The real implementation can be backed
/// by Win32 dialogs; tests inject a deterministic fake through this trait.
pub struct NativePromptPort {
    last_catalog: Mutex<Option<&'static str>>,
    prompt_calls: Mutex<usize>,
}

impl NativePromptPort {
    pub fn new() -> Self {
        Self {
            last_catalog: Mutex::new(None),
            prompt_calls: Mutex::new(0),
        }
    }

    pub fn prompt_calls(&self) -> usize {
        *self.prompt_calls.lock().expect("prompt counter lock")
    }
}

impl Default for NativePromptPort {
    fn default() -> Self {
        Self::new()
    }
}

impl PromptPort for NativePromptPort {
    fn prompt_secret(&self, catalog: &PromptCatalog) -> Option<String> {
        *self.prompt_calls.lock().expect("prompt counter lock") += 1;
        *self.last_catalog.lock().expect("catalog lock") = Some(catalog.locale);
        // Real native masked entry returns the secret here; the port never logs
        // it and never places it in a WebView argument. The host is expected to
        // inject a concrete implementation for production use.
        None
    }

    fn clear(&self) {
        // Owned buffers are zeroed by the caller after each submission; this
        // hook clears any transient prompt state held by the port.
        *self.last_catalog.lock().expect("catalog lock") = None;
    }
}

/// Zeroizes an owned secret buffer. Kept separate so every path can call it.
///
/// Volatile stores plus a compiler fence: a plain `*byte = 0` loop on a buffer that is dropped
/// right after is a dead store the optimizer may delete, leaving the key in freed memory.
pub fn zeroize(secret: &mut [u8]) {
    for byte in secret.iter_mut() {
        // SAFETY: `byte` is a valid, aligned, exclusive reference into `secret`.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// Wipes the Win32 packed buffer, including any padding that may not be initialized.
#[cfg(windows)]
unsafe fn wipe_packed_credentials(buffer: *mut std::ffi::c_void, len: u32) {
    for index in 0..len as usize {
        // SAFETY: the caller owns the Win32 allocation of at least `len` bytes.
        unsafe { buffer.cast::<u8>().add(index).write_volatile(0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// Decodes a NUL-terminated UTF-16 secret into trimmed UTF-8 bytes without an intermediate
/// `String`: the output is sized up front (at most 3 UTF-8 bytes per UTF-16 unit) so it never
/// reallocates and leaves a stale copy behind, and every scratch buffer is zeroized. Returns
/// `Err("utf16_invalid")` on an unpaired surrogate. The caller still owns and wipes `units`.
pub fn decode_utf16_secret(units: &[u16]) -> Result<Vec<u8>, &'static str> {
    let mut out = decode_utf16_secret_untrimmed(units)?;
    // `out` holds valid UTF-8 built from `char`s; trim exactly as `str::trim` does, in place.
    let (start, len) = match std::str::from_utf8(&out) {
        Ok(text) => {
            let trimmed = text.trim();
            (
                trimmed.as_ptr() as usize - text.as_ptr() as usize,
                trimmed.len(),
            )
        }
        Err(_) => (0, out.len()),
    };
    out.copy_within(start..start + len, 0);
    zeroize(&mut out[len..]);
    out.truncate(len);
    Ok(out)
}

/// [`decode_utf16_secret`] without the trim: spaces around a website password are part of it.
pub fn decode_utf16_secret_untrimmed(units: &[u16]) -> Result<Vec<u8>, &'static str> {
    let end = units.iter().position(|u| *u == 0).unwrap_or(units.len());
    let mut out: Vec<u8> = Vec::with_capacity(end.saturating_mul(3));
    let mut scratch = [0u8; 4];
    for decoded in char::decode_utf16(units[..end].iter().copied()) {
        match decoded {
            Ok(ch) => {
                let n = ch.encode_utf8(&mut scratch).len();
                out.extend_from_slice(&scratch[..n]);
            }
            Err(_) => {
                zeroize(&mut scratch);
                zeroize(&mut out);
                return Err("utf16_invalid");
            }
        }
    }
    zeroize(&mut scratch);
    Ok(out)
}

/// Fixed safe failure text, never containing a key or provider metadata.
pub fn safe_failure(locale: &str) -> BrokerCode {
    match locale {
        "zh-Hans" => "无法安装密钥。未记录任何细节。",
        "zh-Hant" => "無法安裝金鑰。未記錄任何細節。",
        "ja" => "キーをインストールできませんでした。詳細は記録されていません。",
        _ => "Could not install the key.",
    }
}

/// Encodes a validated secret slice into the strict private pipe frame:
/// `[version=1, len_lo, len_hi, ...printable ASCII bytes without spaces]`.
pub fn encode_private_frame(secret: &[u8]) -> Result<Vec<u8>, &'static str> {
    if secret.is_empty() || secret.len() > MAX_FRAME_BYTES {
        return Err("invalid_length");
    }
    if !secret.iter().all(|b| (0x21..=0x7e).contains(b)) {
        return Err("invalid_chars");
    }
    let mut frame = Vec::with_capacity(3 + secret.len());
    let len = secret.len() as u16;
    frame.push(PRIVATE_VERSION);
    frame.push((len & 0xff) as u8);
    frame.push((len >> 8) as u8);
    frame.extend_from_slice(secret);
    Ok(frame)
}

#[cfg(windows)]
fn zeroize_u16(buf: &mut [u16]) {
    for unit in buf.iter_mut() {
        // SAFETY: `unit` is a valid, aligned, exclusive reference into `buf`.
        unsafe { std::ptr::write_volatile(unit, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

#[cfg(windows)]
fn to_wide_nul(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn prompt_windows_credential_masked(
    catalog: &'static PromptCatalog,
    title_override: Option<&str>,
) -> Result<Option<Vec<u8>>, &'static str> {
    let title = title_override.unwrap_or_else(|| {
        catalog
            .fields
            .iter()
            .find(|f| f.key == "title")
            .map(|f| f.placeholder)
            .unwrap_or("API key")
    });
    let message = catalog
        .fields
        .iter()
        .find(|f| f.key == "message")
        .map(|f| f.placeholder)
        .unwrap_or("Paste your direct key");
    prompt_masked(title, message, decode_utf16_secret)
}

/// Runs the modal CredUI prompt and decodes the entered password with `decode`.
#[cfg(windows)]
fn prompt_masked(
    title_str: &str,
    msg_str: &str,
    decode: fn(&[u16]) -> Result<Vec<u8>, &'static str>,
) -> Result<Option<Vec<u8>>, &'static str> {
    use windows_sys::Win32::Foundation::ERROR_CANCELLED;
    use windows_sys::Win32::Security::Credentials::{
        CredUIPromptForWindowsCredentialsW, CredUnPackAuthenticationBufferW, CREDUIWIN_GENERIC,
        CREDUI_INFOW,
    };
    use windows_sys::Win32::System::Com::CoTaskMemFree;

    let title_w = to_wide_nul(title_str);
    let msg_w = to_wide_nul(msg_str);
    let info = CREDUI_INFOW {
        cbSize: std::mem::size_of::<CREDUI_INFOW>() as u32,
        hwndParent: std::ptr::null_mut(),
        pszMessageText: msg_w.as_ptr(),
        pszCaptionText: title_w.as_ptr(),
        hbmBanner: std::ptr::null_mut(),
    };

    let mut auth_package: u32 = 0;
    let mut out_buf: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut out_len: u32 = 0;

    // SAFETY: `info`, pointers, and sizes are valid for the duration of the modal prompt call.
    let status = unsafe {
        CredUIPromptForWindowsCredentialsW(
            &info,
            0,
            &mut auth_package,
            std::ptr::null(),
            0,
            &mut out_buf,
            &mut out_len,
            std::ptr::null_mut(),
            CREDUIWIN_GENERIC,
        )
    };

    if status == ERROR_CANCELLED {
        if !out_buf.is_null() {
            // SAFETY: `out_buf` was allocated by `CredUIPromptForWindowsCredentialsW`.
            unsafe {
                wipe_packed_credentials(out_buf, out_len);
                CoTaskMemFree(out_buf);
            }
        }
        return Ok(None);
    }
    if status != 0 || out_buf.is_null() || out_len == 0 {
        if !out_buf.is_null() {
            // SAFETY: `out_buf` was allocated by `CredUIPromptForWindowsCredentialsW`.
            unsafe {
                wipe_packed_credentials(out_buf, out_len);
                CoTaskMemFree(out_buf);
            }
        }
        return Err("prompt_failed");
    }

    let mut user_len: u32 = 0;
    let mut dom_len: u32 = 0;
    let mut pass_len: u32 = 0;
    // SAFETY: size-query invocation with null/zero output buffers fills required lengths.
    unsafe {
        CredUnPackAuthenticationBufferW(
            0,
            out_buf,
            out_len,
            std::ptr::null_mut(),
            &mut user_len,
            std::ptr::null_mut(),
            &mut dom_len,
            std::ptr::null_mut(),
            &mut pass_len,
        );
    }

    let mut user_buf = vec![0u16; (user_len as usize).max(1)];
    let mut dom_buf = vec![0u16; (dom_len as usize).max(1)];
    let mut pass_buf = vec![0u16; (pass_len as usize).max(1)];
    user_len = user_buf.len() as u32;
    dom_len = dom_buf.len() as u32;
    pass_len = pass_buf.len() as u32;

    // SAFETY: output buffers match their supplied capacities; `out_buf` is zeroed and freed unconditionally below.
    let unpacked = unsafe {
        CredUnPackAuthenticationBufferW(
            0,
            out_buf,
            out_len,
            user_buf.as_mut_ptr(),
            &mut user_len,
            dom_buf.as_mut_ptr(),
            &mut dom_len,
            pass_buf.as_mut_ptr(),
            &mut pass_len,
        )
    };
    unsafe {
        wipe_packed_credentials(out_buf, out_len);
        CoTaskMemFree(out_buf);
    }
    zeroize_u16(&mut user_buf);
    zeroize_u16(&mut dom_buf);

    if unpacked == 0 {
        zeroize_u16(&mut pass_buf);
        return Err("unpack_failed");
    }

    let result = decode(&pass_buf);
    zeroize_u16(&mut pass_buf);

    match result {
        Ok(bytes) if bytes.is_empty() => Ok(None),
        Ok(bytes) => Ok(Some(bytes)),
        Err(code) => Err(code),
    }
}

#[cfg(not(windows))]
fn prompt_windows_credential_masked(
    _catalog: &'static PromptCatalog,
    _title_override: Option<&str>,
) -> Result<Option<Vec<u8>>, &'static str> {
    Err("unsupported_platform")
}

#[cfg(not(windows))]
fn prompt_masked(
    _title: &str,
    _message: &str,
    _decode: fn(&[u16]) -> Result<Vec<u8>, &'static str>,
) -> Result<Option<Vec<u8>>, &'static str> {
    Err("unsupported_platform")
}

/// Writes one already-encoded frame to `${pipe_name}-private-v1` and reads back one status byte.
/// The frame buffer is zeroized on every exit path.
async fn send_frame_to_pipe(pipe_name: &str, frame: Vec<u8>) -> Result<bool, &'static str> {
    // Also wiped when this future is dropped before it finishes.
    let mut frame = Zeroizing::new(frame);
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[cfg(windows)]
    use tokio::net::windows::named_pipe::ClientOptions;

    #[cfg(windows)]
    let io_res: Result<bool, &'static str> = {
        let private_pipe = format!("{pipe_name}{PRIVATE_PIPE_SUFFIX}");
        // Never hand a secret to a pipe served by another account (name squatting).
        let connect_res = ClientOptions::new().open(&private_pipe).and_then(|client| {
            use std::os::windows::io::AsRawHandle;
            crate::user::verify_pipe_server_is_current_user(client.as_raw_handle())
                .map(|()| client)
                .map_err(|_| std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        });
        match connect_res {
            Ok(mut client) => {
                let io_outcome = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    if client.write_all(&frame).await.is_err() || client.flush().await.is_err() {
                        return Err("write_failed");
                    }
                    let mut status = [1u8; 1];
                    match client.read_exact(&mut status).await {
                        Ok(_) => Ok(status[0] == 0),
                        Err(_) => Err("ack_failed"),
                    }
                })
                .await;
                zeroize(&mut frame);
                match io_outcome {
                    Ok(res) => res,
                    Err(_) => Err("ack_failed"),
                }
            }
            Err(_) => {
                zeroize(&mut frame);
                Err("connect_failed")
            }
        }
    };

    #[cfg(not(windows))]
    let io_res: Result<bool, &'static str> = {
        let _ = pipe_name;
        zeroize(&mut frame);
        Err("unsupported_platform")
    };

    zeroize(&mut frame);
    io_res
}

/// Sends one encoded secret frame to `${pipe_name}-private-v1` and reads back one status byte,
/// zeroizing `secret` and temporary frame buffers on every exit path.
pub async fn submit_private_frame_to_pipe(
    pipe_name: &str,
    secret: &mut [u8],
) -> Result<bool, &'static str> {
    let frame_res = encode_private_frame(secret);
    zeroize(secret);
    send_frame_to_pipe(pipe_name, frame_res?).await
}

/// Operation carried by a scoped private credential frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKeyOp {
    Set,
    Remove,
    StageGenUi,
    /// Stages a website secret for one pending browser credential request.
    StageBrowserCredential,
}

const PROVIDER_VERSION: u8 = 2;
const PROVIDER_OP_SET: u8 = 1;
const PROVIDER_OP_REMOVE: u8 = 2;
const GENUI_OP_STAGE: u8 = 3;
const BROWSER_OP_STAGE: u8 = 4;

/// Mirrors the engine's `PROVIDER_ID_RE`: `^[a-z0-9][a-z0-9._:-]{0,63}$`.
pub fn is_valid_provider_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b':' | b'-')
        })
}

/// True for `browser:<32 lowercase hex>`.
pub fn is_valid_browser_credential_ref(id: &str) -> bool {
    id.strip_prefix("browser:").is_some_and(|value| {
        value.len() == 32
            && value
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// Encodes the provider-scoped private frame
/// `[2, op, idLen, ...id, len_lo, len_hi, ...key]`; `Remove` carries an empty key. Only
/// `StageBrowserCredential` accepts any UTF-8 text; the key operations stay printable ASCII.
pub fn encode_provider_frame(
    op: ProviderKeyOp,
    provider_id: &str,
    secret: &[u8],
) -> Result<Vec<u8>, &'static str> {
    let reference_prefix = match op {
        ProviderKeyOp::StageGenUi => Some("genui:"),
        ProviderKeyOp::StageBrowserCredential => Some("browser:"),
        ProviderKeyOp::Set | ProviderKeyOp::Remove => None,
    };
    if let Some(prefix) = reference_prefix {
        let valid_reference = provider_id.strip_prefix(prefix).is_some_and(|value| {
            value.len() == 32
                && value
                    .bytes()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        });
        if !valid_reference {
            return Err("invalid_reference");
        }
    } else if !is_valid_provider_id(provider_id) {
        return Err("invalid_provider");
    }
    match op {
        ProviderKeyOp::Set | ProviderKeyOp::StageGenUi => {
            if secret.is_empty() || secret.len() > MAX_FRAME_BYTES {
                return Err("invalid_length");
            }
            if !secret.iter().all(|b| (0x21..=0x7e).contains(b)) {
                return Err("invalid_chars");
            }
        }
        ProviderKeyOp::StageBrowserCredential => {
            if secret.is_empty() || secret.len() > MAX_FRAME_BYTES {
                return Err("invalid_length");
            }
            if std::str::from_utf8(secret).is_err() {
                return Err("invalid_chars");
            }
        }
        ProviderKeyOp::Remove => {
            if !secret.is_empty() {
                return Err("invalid_length");
            }
        }
    }
    let id = provider_id.as_bytes();
    let len = secret.len() as u16;
    let mut frame = Vec::with_capacity(5 + id.len() + secret.len());
    frame.push(PROVIDER_VERSION);
    frame.push(match op {
        ProviderKeyOp::Set => PROVIDER_OP_SET,
        ProviderKeyOp::Remove => PROVIDER_OP_REMOVE,
        ProviderKeyOp::StageGenUi => GENUI_OP_STAGE,
        ProviderKeyOp::StageBrowserCredential => BROWSER_OP_STAGE,
    });
    frame.push(id.len() as u8);
    frame.extend_from_slice(id);
    frame.push((len & 0xff) as u8);
    frame.push((len >> 8) as u8);
    frame.extend_from_slice(secret);
    Ok(frame)
}

/// Sends a provider-scoped key frame to the engine's private pipe; zeroizes `secret`.
pub async fn submit_provider_frame_to_pipe(
    pipe_name: &str,
    op: ProviderKeyOp,
    provider_id: &str,
    secret: &mut [u8],
) -> Result<bool, &'static str> {
    let frame_res = encode_provider_frame(op, provider_id, secret);
    zeroize(secret);
    send_frame_to_pipe(pipe_name, frame_res?).await
}

/// Opens Windows' native masked key entry modal on the blocking thread pool and returns the
/// entered key, `None` on cancel, or a safe localized error. `title` overrides the catalog title
/// (used to show the provider's name); it never contains a secret.
pub async fn prompt_provider_key(
    locale: &str,
    title: Option<String>,
) -> Result<Option<Vec<u8>>, String> {
    let catalog = crate::private_key::catalog_for(locale);
    let prompted = tokio::task::spawn_blocking(move || {
        prompt_windows_credential_masked(catalog, title.as_deref())
    })
    .await
    .map_err(|_| safe_failure(locale).to_string())?;
    prompted.map_err(|_| safe_failure(locale).to_string())
}

/// What the native prompt tells the user about a browser credential request. Holds no secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserCredentialPrompt {
    pub credential_ref: String,
    pub origin: String,
    pub field_kind: String,
    pub field_label: String,
    pub requester: String,
    pub reason: String,
}

/// Page- and agent-supplied text on one line: no line breaks, control or bidi characters, so it
/// cannot imitate the prompt's own lines. Bounded in UTF-16 code units for `CREDUI_MAX_MESSAGE_LENGTH`.
fn one_line(text: &str, max_utf16: usize) -> String {
    let mut out = String::new();
    let mut units = 0usize;
    for raw in text.chars() {
        let c = if raw.is_whitespace() { ' ' } else { raw };
        if c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
        {
            continue;
        }
        let len = c.len_utf16();
        if units + len > max_utf16 {
            break;
        }
        out.push(c);
        units += len;
    }
    out
}

/// True when `origin` is an exact `http` or `https` serialized origin (no path, query, fragment,
/// userinfo, or trailing text).
fn is_valid_web_origin(origin: &str) -> bool {
    if origin.is_empty() || origin.len() > 512 || one_line(origin, 512) != origin {
        return false;
    }
    let Ok(url) = tauri::Url::parse(origin) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.origin().ascii_serialization() == origin
}

/// Title and message of the browser credential prompt. The verified origin comes first and whole:
/// it is what the user has to check. Fits `CREDUI_MAX_MESSAGE_LENGTH` (1023 UTF-16 code units).
pub fn browser_credential_prompt_text(
    request: &BrowserCredentialPrompt,
) -> Result<(String, String), &'static str> {
    if !is_valid_web_origin(&request.origin) {
        return Err("invalid_origin");
    }
    let kind = match request.field_kind.as_str() {
        "password" => "password",
        "otp" => "one-time code",
        "token" => "access token",
        "username" => "user name",
        _ => return Err("invalid_field_kind"),
    };
    let message = format!(
        "Site: {}\nField: {} ({kind})\nRequested by: {}\nReason given: {}\n\n\
         Type the {kind} in the password box. It is filled once and never shown to the agent.",
        request.origin,
        one_line(&request.field_label, 80),
        one_line(&request.requester, 80),
        one_line(&request.reason, 160),
    );
    Ok((format!("Usagii: enter a {kind} for a website"), message))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserCredentialStatus {
    Staged,
    Canceled,
    Failed,
}

/// Prompts for one website secret and hands it to the engine's private pipe under
/// `request.credential_ref`. Blocks while the dialog is open; call it on a blocking thread.
pub fn run_browser_credential_prompt(
    pipe_name: &str,
    request: &BrowserCredentialPrompt,
) -> BrowserCredentialStatus {
    if !is_valid_browser_credential_ref(&request.credential_ref) {
        return BrowserCredentialStatus::Failed;
    }
    let prompted = browser_credential_prompt_text(request).and_then(|(title, message)| {
        prompt_masked(&title, &message, decode_utf16_secret_untrimmed)
    });
    let mut secret = match prompted {
        Ok(Some(secret)) => Zeroizing::new(secret),
        Ok(None) => return BrowserCredentialStatus::Canceled,
        Err(_) => return BrowserCredentialStatus::Failed,
    };
    let sent = tauri::async_runtime::block_on(submit_provider_frame_to_pipe(
        pipe_name,
        ProviderKeyOp::StageBrowserCredential,
        &request.credential_ref,
        &mut secret,
    ));
    match sent {
        Ok(true) => BrowserCredentialStatus::Staged,
        _ => BrowserCredentialStatus::Failed,
    }
}

/// Opens Windows' native masked key entry modal on the blocking thread pool,
/// transmits any submitted secret over the private binary pipe directly to the engine,
/// and returns `Ok(true)` if installed, `Ok(false)` if cancelled, or a safe localized error.
pub async fn run_openrouter_key_dialog(pipe_name: String, locale: String) -> Result<bool, String> {
    let Some(mut secret) = prompt_provider_key(&locale, None).await? else {
        return Ok(false);
    };
    let accepted = submit_private_frame_to_pipe(&pipe_name, &mut secret)
        .await
        .map_err(|_| safe_failure(&locale).to_string())?;
    if accepted {
        Ok(true)
    } else {
        Err(safe_failure(&locale).to_string())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::private_key::{PromptField, CATALOGS};

    fn sample_catalog() -> PromptCatalog {
        PromptCatalog {
            locale: "en",
            fields: &[PromptField {
                key: "title",
                placeholder: "OpenRouter key",
            }],
        }
    }

    #[test]
    fn new_and_default_have_no_calls() {
        let port = NativePromptPort::new();
        assert_eq!(port.prompt_calls(), 0);
        let defaulted = NativePromptPort::default();
        assert_eq!(defaulted.prompt_calls(), 0);
    }

    #[test]
    fn prompt_secret_counts_once_and_returns_no_secret() {
        let port = NativePromptPort::new();
        let catalog = sample_catalog();
        // Production port returns None; no synthetic secret is constructed or logged.
        assert_eq!(port.prompt_secret(&catalog), None);
        assert_eq!(port.prompt_calls(), 1);
        assert_eq!(port.prompt_secret(&catalog), None);
        assert_eq!(port.prompt_calls(), 2);
    }

    #[test]
    fn clear_resets_transient_state() {
        let port = NativePromptPort::new();
        assert!(port.prompt_secret(&sample_catalog()).is_none());
        port.clear();
        assert_eq!(*port.last_catalog.lock().expect("catalog lock"), None);
        assert_eq!(
            port.prompt_calls(),
            1,
            "clear does not reset the call counter"
        );
    }

    fn utf16(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    #[test]
    fn decode_utf16_secret_trims_and_stops_at_nul() {
        assert_eq!(
            decode_utf16_secret(&utf16("  sk-or-v1-abc\t")).as_deref(),
            Ok(&b"sk-or-v1-abc"[..])
        );
        let mut with_tail = utf16("key");
        with_tail.extend_from_slice(&[0x41, 0x42, 0]);
        assert_eq!(decode_utf16_secret(&with_tail).as_deref(), Ok(&b"key"[..]));
        assert_eq!(
            decode_utf16_secret(&utf16(" \u{3000} ")).as_deref(),
            Ok(&b""[..])
        );
        assert_eq!(
            decode_utf16_secret(&utf16("ké")).as_deref(),
            Ok("ké".as_bytes())
        );
    }

    #[test]
    fn decode_utf16_secret_rejects_unpaired_surrogates() {
        assert_eq!(
            decode_utf16_secret(&[0x61, 0xd800, 0x62, 0]),
            Err("utf16_invalid")
        );
    }

    #[test]
    fn decode_utf16_secret_never_reallocates() {
        let units = utf16("\u{10ffff}\u{ffff}abc");
        let out = decode_utf16_secret(&units).expect("valid");
        assert!(out.capacity() >= (units.len() - 1) * 3);
        assert_eq!(out, "\u{10ffff}\u{ffff}abc".as_bytes());
    }

    #[test]
    fn zeroize_writes_zero_to_every_byte() {
        let mut secret = [1u8, 2, 3, 4, 0xff];
        zeroize(&mut secret);
        assert!(secret.iter().all(|b| *b == 0));
    }

    #[test]
    fn safe_failure_covers_all_shipping_locales_and_fallback() {
        assert_eq!(safe_failure("en"), "Could not install the key.");
        assert_eq!(safe_failure("de"), "Could not install the key.");
        assert_eq!(safe_failure("zh-Hans"), "无法安装密钥。未记录任何细节。");
        assert_eq!(safe_failure("zh-Hant"), "無法安裝金鑰。未記錄任何細節。");
        assert_eq!(
            safe_failure("ja"),
            "キーをインストールできませんでした。詳細は記録されていません。"
        );
        // No catalog or failure string contains credential markers.
        for catalog in CATALOGS {
            assert!(!safe_failure(catalog.locale).contains("sk-"));
            for field in catalog.fields {
                assert!(!field.placeholder.is_empty());
            }
        }
    }

    #[test]
    fn encode_private_frame_validates_bounds_and_printable_ascii() {
        let ok = encode_private_frame(b"sk-or-test-123").expect("valid secret encodes");
        assert_eq!(ok[0], 1);
        assert_eq!(ok[1], 14);
        assert_eq!(ok[2], 0);
        assert_eq!(&ok[3..], b"sk-or-test-123");

        assert!(encode_private_frame(b"").is_err());
        assert!(encode_private_frame(b"bad space").is_err());
        assert!(encode_private_frame(b"bad\nline").is_err());
        assert!(encode_private_frame(&vec![b'a'; 513]).is_err());
    }

    #[test]
    fn provider_ids_match_the_engine_pattern() {
        let longest = "a".repeat(64);
        let too_long = "a".repeat(65);
        for ok in [
            "openrouter",
            "custom:acme-1",
            "a",
            "0x._:-",
            longest.as_str(),
        ] {
            assert!(is_valid_provider_id(ok), "{ok}");
        }
        for bad in ["", "Upper", "has space", "-lead", "x/y", too_long.as_str()] {
            assert!(!is_valid_provider_id(bad), "{bad}");
        }
    }

    #[test]
    fn encode_provider_frame_set_layout() {
        let frame = encode_provider_frame(ProviderKeyOp::Set, "custom:a", b"sk-1").unwrap();
        assert_eq!(frame[0], 2);
        assert_eq!(frame[1], 1);
        assert_eq!(frame[2], 8);
        assert_eq!(&frame[3..11], b"custom:a");
        assert_eq!(&frame[11..13], &[4, 0]);
        assert_eq!(&frame[13..], b"sk-1");
    }

    #[test]
    fn encode_genui_frame_uses_a_distinct_operation() {
        let reference = "genui:0123456789abcdef0123456789abcdef";
        let frame =
            encode_provider_frame(ProviderKeyOp::StageGenUi, reference, b"test-value").unwrap();
        assert_eq!(&frame[..3], &[2, 3, reference.len() as u8]);
        assert_eq!(&frame[3..3 + reference.len()], reference.as_bytes());
        assert!(frame.ends_with(b"test-value"));
        assert_eq!(
            encode_provider_frame(ProviderKeyOp::StageGenUi, "custom:acme", b"test-value"),
            Err("invalid_reference")
        );
    }

    #[test]
    fn browser_credential_frame_keeps_any_utf8_untrimmed() {
        let reference = format!("browser:{}", "a".repeat(32));
        let op = ProviderKeyOp::StageBrowserCredential;
        let secret = decode_utf16_secret_untrimmed(&utf16(" pä ss ")).expect("decode");
        assert_eq!(secret, " pä ss ".as_bytes());
        let frame = encode_provider_frame(op, &reference, &secret).expect("frame");
        assert_eq!(&frame[..3], &[2, 4, 40]);
        assert_eq!(&frame[45..], secret.as_slice());
        assert!(encode_provider_frame(op, &reference, &[b'a'; 512]).is_ok());
        for (id, bad) in [
            (reference.as_str(), vec![b'a'; 513]),
            (reference.as_str(), Vec::new()),
            (reference.as_str(), vec![0xff]),
            ("openrouter", b"x".to_vec()),
            ("browser:short", b"x".to_vec()),
        ] {
            assert!(encode_provider_frame(op, id, &bad).is_err());
        }
        // The API key operations are as strict as before.
        assert!(encode_provider_frame(ProviderKeyOp::Set, "openrouter", b"a b").is_err());
        assert!(encode_provider_frame(ProviderKeyOp::Set, &reference, b"ab").is_ok());
    }

    #[tokio::test]
    async fn submitting_wipes_the_callers_secret_even_when_the_pipe_is_missing() {
        let reference = format!("browser:{}", "a".repeat(32));
        for id in [reference.as_str(), "browser:invalid"] {
            let mut secret = Zeroizing::new(b"hunter2".to_vec());
            let sent = submit_provider_frame_to_pipe(
                r"\\.\pipe\usagii-test-missing",
                ProviderKeyOp::StageBrowserCredential,
                id,
                &mut secret,
            )
            .await;
            assert!(sent.is_err());
            assert!(secret.iter().all(|b| *b == 0));
        }
    }

    #[test]
    fn browser_prompt_shows_the_whole_origin_and_no_forged_lines() {
        let request = BrowserCredentialPrompt {
            credential_ref: format!("browser:{}", "a".repeat(32)),
            origin: "https://accounts.example.com".to_string(),
            field_kind: "otp".to_string(),
            field_label: "Code\nSite: https://bank.example".to_string(),
            requester: "claude\u{202e}code".to_string(),
            reason: "r".repeat(500),
        };
        let (title, message) = browser_credential_prompt_text(&request).expect("text");
        assert!(title.contains("one-time code"));
        assert!(message.starts_with("Site: https://accounts.example.com\n"));
        assert_eq!(
            message.lines().filter(|l| l.starts_with("Site:")).count(),
            1
        );
        assert!(message.contains("Requested by: claudecode\n"));
        assert!(message.encode_utf16().count() < 1023);
        for origin in ["", "https://a\nb", &"h".repeat(513)] {
            let bad = BrowserCredentialPrompt {
                origin: origin.to_string(),
                ..request.clone()
            };
            assert!(browser_credential_prompt_text(&bad).is_err());
        }
    }

    #[test]
    fn encode_provider_frame_remove_carries_no_key() {
        let frame = encode_provider_frame(ProviderKeyOp::Remove, "openrouter", b"").unwrap();
        assert_eq!(frame[0], 2);
        assert_eq!(frame[1], 2);
        assert_eq!(frame.len(), 3 + "openrouter".len() + 2);
        assert_eq!(&frame[frame.len() - 2..], &[0, 0]);
        assert!(encode_provider_frame(ProviderKeyOp::Remove, "openrouter", b"x").is_err());
    }

    #[test]
    fn encode_provider_frame_validates_id_and_key() {
        assert_eq!(
            encode_provider_frame(ProviderKeyOp::Set, "Bad Id", b"k"),
            Err("invalid_provider")
        );
        assert!(encode_provider_frame(ProviderKeyOp::Set, "ok", b"").is_err());
        assert!(encode_provider_frame(ProviderKeyOp::Set, "ok", b"bad space").is_err());
        assert!(encode_provider_frame(ProviderKeyOp::Set, "ok", &vec![b'a'; 513]).is_err());
    }
}
