//! Provider key and profile secret commands. A key never passes through the webview unless the user typed it there.

use tauri::State;

use crate::commands::require_main_window;
use crate::supervisor::Supervisor;
use crate::{native_key_prompt, open_profile, preview_tabs, provider_keys, secrets};

/// Opens the native masked key input. Accepts only a locale; no key, path,
/// profile or WebView argument. Only the trusted main window may call it.
#[tauri::command]
pub(crate) async fn open_openrouter_key_input(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    locale: String,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    // OpenRouter is now a persisted built-in provider: same path as any other provider key.
    provider_key_set_inner(supervisor.pipe_name(), &vault, "openrouter", &locale, None).await
}

/// Pushes every stored provider key to the engine over the private channel (D5). Called after
/// the engine is attached or started; failures for one provider never stop the others.
pub(crate) async fn push_stored_keys(pipe_name: &str, vault: &provider_keys::SystemKeyVault) {
    let Ok(ids) = vault.ids() else {
        return;
    };
    for id in ids {
        let Ok(Some(mut secret)) = vault.get(&id) else {
            continue;
        };
        let _ = native_key_prompt::submit_provider_frame_to_pipe(
            pipe_name,
            native_key_prompt::ProviderKeyOp::Set,
            &id,
            &mut secret,
        )
        .await;
    }
}

/// Native masked prompt for one provider's API key (never a WebView field). The entered key is
/// saved in Windows Credential Manager under the provider id and installed in the engine.
/// `label` is only shown as the dialog title. Returns `true` when a key was saved, `false` on cancel.
#[tauri::command]
pub(crate) async fn provider_key_set(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
    locale: String,
    label: Option<String>,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    let title = label
        .map(|l| {
            l.chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect::<String>()
        })
        .filter(|l| !l.trim().is_empty());
    provider_key_set_inner(supervisor.pipe_name(), &vault, &provider_id, &locale, title).await
}

/// Opens native GenUI credential entry and returns only a one-shot engine reference.
#[tauri::command]
pub(crate) async fn genui_secret_prompt(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
) -> Result<Option<String>, String> {
    require_main_window(&webview)?;
    let reference = preview_tabs::random_nonce("genui:").map_err(str::to_string)?;
    let Some(mut secret) = native_key_prompt::prompt_provider_key(
        "en",
        Some("Usagii — Provide secret for this chat interaction".to_string()),
    )
    .await?
    else {
        return Ok(None);
    };
    match native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::StageGenUi,
        &reference,
        &mut secret,
    )
    .await
    {
        Ok(true) => Ok(Some(reference)),
        _ => Err(native_key_prompt::safe_failure("en").to_string()),
    }
}

/// Shared by [`provider_key_set`] and the legacy OpenRouter command.
async fn provider_key_set_inner(
    pipe_name: &str,
    vault: &provider_keys::SystemKeyVault,
    provider_id: &str,
    locale: &str,
    title: Option<String>,
) -> Result<bool, String> {
    if !native_key_prompt::is_valid_provider_id(provider_id) {
        return Err("invalid_provider".to_string());
    }
    let profile = open_profile::get();
    let Some(mut secret) = native_key_prompt::prompt_provider_key(locale, title).await? else {
        return Ok(false);
    };
    // The key was meant for the profile that asked for it.
    if open_profile::get() != profile {
        native_key_prompt::zeroize(&mut secret);
        return Ok(false);
    }
    if vault.set(provider_id, &secret).is_err() {
        native_key_prompt::zeroize(&mut secret);
        return Err(native_key_prompt::safe_failure(locale).to_string());
    }
    let accepted = native_key_prompt::submit_provider_frame_to_pipe(
        pipe_name,
        native_key_prompt::ProviderKeyOp::Set,
        provider_id,
        &mut secret,
    )
    .await
    .map_err(|_| native_key_prompt::safe_failure(locale).to_string())?;
    if accepted {
        Ok(true)
    } else {
        Err(native_key_prompt::safe_failure(locale).to_string())
    }
}

/// Saves a key from Settings without returning it to the webview.
#[tauri::command]
pub(crate) async fn provider_key_store(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
    key: String,
) -> Result<bool, String> {
    let stored = require_main_window(&webview).and_then(|()| {
        vault
            .store_input(&provider_id, &key)
            .map_err(|error| error.code().to_string())
    });
    native_key_prompt::zeroize(&mut key.into_bytes());
    let mut secret = stored?;
    match native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::Set,
        &provider_id,
        &mut secret,
    )
    .await
    {
        Ok(true) => Ok(true),
        _ => Err("key_install_failed".to_string()),
    }
}

/// Deletes the provider's credential and drops the key from the engine. Returns whether a
/// stored credential existed.
#[tauri::command]
pub(crate) async fn provider_key_remove(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    let existed = vault
        .remove(&provider_id)
        .map_err(|e| e.code().to_string())?;
    // Best effort: an unreachable engine already holds no key.
    let _ = native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::Remove,
        &provider_id,
        &mut [],
    )
    .await;
    Ok(existed)
}

/// Whether a key is stored for the provider. Never returns the key.
#[tauri::command]
pub(crate) async fn provider_key_has(
    webview: tauri::Webview,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    vault.has(&provider_id).map_err(|e| e.code().to_string())
}

/// Encrypts and stores a profile-scoped secret into `profiles/<profile_id>/profile.db`.
/// Zeroes plaintext RAM buffers immediately and never returns secret values over IPC (R4).
#[tauri::command]
pub(crate) async fn secret_set(
    webview: tauri::Webview,
    vault: State<'_, secrets::SystemProfileSecretVault>,
    profile_id: String,
    secret_id: String,
    plaintext: String,
) -> Result<(), String> {
    require_main_window(&webview)?;
    vault
        .secret_set(&profile_id, &secret_id, plaintext)
        .map_err(|e| e.code().to_string())
}

/// Deletes a profile-scoped encrypted secret from `profiles/<profile_id>/profile.db`.
#[tauri::command]
pub(crate) async fn secret_delete(
    webview: tauri::Webview,
    vault: State<'_, secrets::SystemProfileSecretVault>,
    profile_id: String,
    secret_id: String,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    vault
        .secret_delete(&profile_id, &secret_id)
        .map_err(|e| e.code().to_string())
}
