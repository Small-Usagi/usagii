//! Profile-isolated envelope secret vault (XChaCha20-Poly1305 + OS keychain master key).
//!
//! @primitive ProfileSecretVault
//! @invariants
//! - Uses a single 256-bit master key stored in the OS keychain (`keyring` on Windows); fails closed
//!   when the keychain is unavailable (never falls back to plaintext on disk).
//! - The keychain service is the app identifier and the data root comes from [`resolve_data_root`],
//!   so isolated dev builds never touch production secrets. An unresolved root fails closed with
//!   `storage_failed` before any keychain access; the shared temp directory is never used.
//! - Waits up to 5 s for the engine's (`bun:sqlite`) write lock on the same file.
//! - Encrypts every secret with RustCrypto `XChaCha20Poly1305`, a fresh 24-byte CSPRNG nonce, and
//!   AAD `"usagii:v1:<profile_id>:<secret_id>"` so ciphertext cannot be transplanted across profiles.
//! - Stores ciphertext strictly in `<data_root>/profiles/<profile_id>/profile.db` (`encrypted_secrets`
//!   table) with `PRAGMA journal_mode = WAL` and `PRAGMA secure_delete = ON`.
//! - Zeroes plaintext RAM buffers immediately after encryption (`zeroize::Zeroize`).
//! - Never returns plaintext secrets across Tauri IPC (`R4`).
//!
//! @consumers `lib.rs` (`secret_set`, `secret_delete`), `ProfileManager` (provider/MCP secret presence)

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rusqlite::{params, Connection, OptionalExtension};
use zeroize::{Zeroize, Zeroizing};

use crate::preview::sanitize_profile_id;

/// OS keychain service name for the profile envelope master key: the production app identifier.
/// Other identifiers use their own name as the service.
pub const MASTER_KEY_SERVICE: &str = "app.usagii.desktop";
/// OS keychain entry name for the single 256-bit envelope master key.
pub const MASTER_KEY_USER: &str = "profile-vault-master-key-v1";

const MAX_SECRET_ID_LEN: usize = 128;
const MAX_SECRET_BYTES: usize = 8192;
const NONCE_LEN: usize = 24;

/// Stable, secret-free error codes returned by the profile secret vault.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretVaultError {
    InvalidProfileId,
    InvalidSecretId,
    InvalidSecretValue,
    KeychainUnavailable,
    CryptoFailed,
    StorageFailed,
}

impl SecretVaultError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidProfileId => "invalid_profile_id",
            Self::InvalidSecretId => "invalid_secret_id",
            Self::InvalidSecretValue => "invalid_secret_value",
            Self::KeychainUnavailable => "keychain_unavailable",
            Self::CryptoFailed => "crypto_failed",
            Self::StorageFailed => "storage_failed",
        }
    }
}

/// Validates a secret identifier (`^[a-zA-Z0-9._:-]{1,128}$`).
pub fn is_valid_secret_id(secret_id: &str) -> bool {
    if secret_id.is_empty() || secret_id.len() > MAX_SECRET_ID_LEN {
        return false;
    }
    secret_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

/// Abstraction over the single 256-bit OS-keychain master key so unit tests can inject a memory backend.
pub trait MasterKeyBackend: Send + Sync {
    fn get_master_key(&self) -> Result<Option<Zeroizing<[u8; 32]>>, SecretVaultError>;
    fn set_master_key(&self, key: &[u8; 32]) -> Result<(), SecretVaultError>;
}

/// Production OS keychain backend (`keyring` on Windows; fails closed on unsupported hosts).
///
/// The service name is the app identifier, so an isolated dev build never reads or replaces the
/// production master key.
pub struct OsKeychainMasterKeyBackend {
    service: String,
}

impl OsKeychainMasterKeyBackend {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    pub fn service(&self) -> &str {
        &self.service
    }
}

impl Default for OsKeychainMasterKeyBackend {
    fn default() -> Self {
        Self::new(MASTER_KEY_SERVICE)
    }
}

#[cfg(windows)]
impl MasterKeyBackend for OsKeychainMasterKeyBackend {
    fn get_master_key(&self) -> Result<Option<Zeroizing<[u8; 32]>>, SecretVaultError> {
        let entry = keyring::Entry::new(&self.service, MASTER_KEY_USER)
            .map_err(|_| SecretVaultError::KeychainUnavailable)?;
        match entry.get_password() {
            Ok(mut hex_str) => {
                let decoded = decode_hex_32(&hex_str);
                hex_str.zeroize();
                decoded.map(Some)
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(SecretVaultError::KeychainUnavailable),
        }
    }

    fn set_master_key(&self, key: &[u8; 32]) -> Result<(), SecretVaultError> {
        let entry = keyring::Entry::new(&self.service, MASTER_KEY_USER)
            .map_err(|_| SecretVaultError::KeychainUnavailable)?;
        let mut hex_str = encode_hex_32(key);
        let res = entry
            .set_password(&hex_str)
            .map_err(|_| SecretVaultError::KeychainUnavailable);
        hex_str.zeroize();
        res
    }
}

#[cfg(not(windows))]
impl MasterKeyBackend for OsKeychainMasterKeyBackend {
    fn get_master_key(&self) -> Result<Option<Zeroizing<[u8; 32]>>, SecretVaultError> {
        Err(SecretVaultError::KeychainUnavailable)
    }

    fn set_master_key(&self, _key: &[u8; 32]) -> Result<(), SecretVaultError> {
        Err(SecretVaultError::KeychainUnavailable)
    }
}

/// In-memory master key backend for deterministic tests (never used in production).
#[derive(Default)]
pub struct InMemoryMasterKeyBackend {
    key: Mutex<Option<Zeroizing<[u8; 32]>>>,
}

impl MasterKeyBackend for InMemoryMasterKeyBackend {
    fn get_master_key(&self) -> Result<Option<Zeroizing<[u8; 32]>>, SecretVaultError> {
        let guard = self
            .key
            .lock()
            .map_err(|_| SecretVaultError::KeychainUnavailable)?;
        Ok(guard.clone())
    }

    fn set_master_key(&self, key: &[u8; 32]) -> Result<(), SecretVaultError> {
        let mut guard = self
            .key
            .lock()
            .map_err(|_| SecretVaultError::KeychainUnavailable)?;
        *guard = Some(Zeroizing::new(*key));
        Ok(())
    }
}

#[cfg(any(windows, test))]
fn encode_hex_32(bytes: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(any(windows, test))]
fn decode_hex_32(hex: &str) -> Result<Zeroizing<[u8; 32]>, SecretVaultError> {
    let raw = hex.as_bytes();
    if raw.len() != 64 {
        return Err(SecretVaultError::KeychainUnavailable);
    }
    let mut out = Zeroizing::new([0u8; 32]);
    for i in 0..32 {
        let hi = from_hex_nibble(raw[i * 2]).ok_or(SecretVaultError::KeychainUnavailable)?;
        let lo = from_hex_nibble(raw[i * 2 + 1]).ok_or(SecretVaultError::KeychainUnavailable)?;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

#[cfg(any(windows, test))]
fn from_hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn build_aad(profile_id: &str, secret_id: &str) -> Vec<u8> {
    format!("usagii:v1:{profile_id}:{secret_id}").into_bytes()
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Resolves `<data_root>/profiles/<profile_id>/profile.db` after validating `profile_id`.
pub fn profile_db_path(data_root: &Path, profile_id: &str) -> Result<PathBuf, SecretVaultError> {
    let safe = sanitize_profile_id(profile_id).map_err(|_| SecretVaultError::InvalidProfileId)?;
    Ok(data_root.join("profiles").join(safe).join("profile.db"))
}

/// Picks the vault's data root for an app `identifier`.
///
/// Production uses `<local_data_dir>/Usagii`, the root whose `profile.db` files the engine opens.
/// Any other identifier (`tauri:dev:isolated`) uses its own `app_local_data_dir`. `None` when the
/// needed directory did not resolve; there is no fallback location.
pub fn resolve_data_root(
    identifier: &str,
    local_data_dir: Option<PathBuf>,
    app_local_data_dir: Option<PathBuf>,
) -> Option<PathBuf> {
    if identifier == MASTER_KEY_SERVICE {
        local_data_dir.map(|dir| dir.join("Usagii"))
    } else {
        app_local_data_dir
    }
}

/// Envelope-encrypted per-profile secret vault backed by 1 OS-keychain master key and SQLite.
pub struct ProfileSecretVault<B: MasterKeyBackend> {
    /// `None` when no data directory resolved: every operation then fails with `StorageFailed`.
    data_root: Option<PathBuf>,
    backend: B,
    lock: Mutex<()>,
}

/// Default production vault state managed by Tauri.
pub type SystemProfileSecretVault = ProfileSecretVault<OsKeychainMasterKeyBackend>;

impl<B: MasterKeyBackend> ProfileSecretVault<B> {
    pub fn new(data_root: impl Into<Option<PathBuf>>, backend: B) -> Self {
        Self {
            data_root: data_root.into(),
            backend,
            lock: Mutex::new(()),
        }
    }

    fn db_path(&self, profile_id: &str) -> Result<PathBuf, SecretVaultError> {
        let root = self
            .data_root
            .as_deref()
            .ok_or(SecretVaultError::StorageFailed)?;
        profile_db_path(root, profile_id)
    }

    fn get_or_create_master_key(&self) -> Result<Zeroizing<[u8; 32]>, SecretVaultError> {
        if let Some(existing) = self.backend.get_master_key()? {
            return Ok(existing);
        }
        let mut generated = Zeroizing::new([0u8; 32]);
        getrandom::fill(&mut *generated).map_err(|_| SecretVaultError::CryptoFailed)?;
        self.backend.set_master_key(&generated)?;
        // Another app process may have raced us to first use; whichever key the keychain kept
        // is the one every process must encrypt with, so read it back instead of trusting ours.
        match self.backend.get_master_key()? {
            Some(stored) => Ok(stored),
            None => Ok(generated),
        }
    }

    fn open_profile_db(&self, profile_id: &str) -> Result<Connection, SecretVaultError> {
        let db_path = self.db_path(profile_id)?;
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|_| SecretVaultError::StorageFailed)?;
        }
        let conn = Connection::open(&db_path).map_err(|_| SecretVaultError::StorageFailed)?;
        // The engine (`bun:sqlite`) writes this same file; wait for its write lock instead of
        // failing at once with SQLITE_BUSY.
        conn.busy_timeout(std::time::Duration::from_millis(5_000))
            .map_err(|_| SecretVaultError::StorageFailed)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS encrypted_secrets (
               secret_id TEXT PRIMARY KEY,
               nonce BLOB NOT NULL,
               ciphertext BLOB NOT NULL,
               updated_at INTEGER NOT NULL
             );",
        )
        .map_err(|_| SecretVaultError::StorageFailed)?;
        Ok(conn)
    }

    /// Encrypts `plaintext` with XChaCha20-Poly1305 and stores ciphertext in `profiles/<profile_id>/profile.db`.
    /// Immediately zeroes the plaintext buffer in RAM before returning.
    pub fn secret_set(
        &self,
        profile_id: &str,
        secret_id: &str,
        mut plaintext: String,
    ) -> Result<(), SecretVaultError> {
        let result = (|| -> Result<(), SecretVaultError> {
            let safe_profile =
                sanitize_profile_id(profile_id).map_err(|_| SecretVaultError::InvalidProfileId)?;
            if !is_valid_secret_id(secret_id) {
                return Err(SecretVaultError::InvalidSecretId);
            }
            let trimmed = plaintext.trim();
            if trimmed.is_empty() || trimmed.len() > MAX_SECRET_BYTES {
                return Err(SecretVaultError::InvalidSecretValue);
            }

            let _guard = self
                .lock
                .lock()
                .map_err(|_| SecretVaultError::StorageFailed)?;
            // Before touching the keychain: an unresolved root must not create a master key.
            self.db_path(&safe_profile)?;
            let master_key = self.get_or_create_master_key()?;
            let cipher = XChaCha20Poly1305::new((&*master_key).into());

            let mut nonce_bytes = [0u8; NONCE_LEN];
            getrandom::fill(&mut nonce_bytes).map_err(|_| SecretVaultError::CryptoFailed)?;
            let nonce = XNonce::from_slice(&nonce_bytes);
            let aad = build_aad(&safe_profile, secret_id);

            let ciphertext = cipher
                .encrypt(
                    nonce,
                    Payload {
                        msg: trimmed.as_bytes(),
                        aad: &aad,
                    },
                )
                .map_err(|_| SecretVaultError::CryptoFailed)?;

            let conn = self.open_profile_db(&safe_profile)?;
            conn.execute(
                "INSERT INTO encrypted_secrets (secret_id, nonce, ciphertext, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(secret_id) DO UPDATE SET
                   nonce = excluded.nonce,
                   ciphertext = excluded.ciphertext,
                   updated_at = excluded.updated_at",
                params![secret_id, nonce_bytes.as_slice(), ciphertext, now_epoch_ms()],
            )
            .map_err(|_| SecretVaultError::StorageFailed)?;
            Ok(())
        })();

        // Zeroize plaintext RAM buffer unconditionally.
        plaintext.zeroize();
        result
    }

    /// Removes `secret_id` from `profiles/<profile_id>/profile.db` (`PRAGMA secure_delete = ON`).
    pub fn secret_delete(
        &self,
        profile_id: &str,
        secret_id: &str,
    ) -> Result<bool, SecretVaultError> {
        let safe_profile =
            sanitize_profile_id(profile_id).map_err(|_| SecretVaultError::InvalidProfileId)?;
        if !is_valid_secret_id(secret_id) {
            return Err(SecretVaultError::InvalidSecretId);
        }
        let _guard = self
            .lock
            .lock()
            .map_err(|_| SecretVaultError::StorageFailed)?;
        let db_path = self.db_path(&safe_profile)?;
        if !db_path.exists() {
            return Ok(false);
        }
        let conn = self.open_profile_db(&safe_profile)?;
        let affected = conn
            .execute(
                "DELETE FROM encrypted_secrets WHERE secret_id = ?1",
                params![secret_id],
            )
            .map_err(|_| SecretVaultError::StorageFailed)?;
        Ok(affected > 0)
    }

    /// Returns whether an encrypted secret exists for `(profile_id, secret_id)` without decrypting it.
    pub fn secret_has(
        &self,
        profile_id: &str,
        secret_id: &str,
    ) -> Result<bool, SecretVaultError> {
        let safe_profile =
            sanitize_profile_id(profile_id).map_err(|_| SecretVaultError::InvalidProfileId)?;
        if !is_valid_secret_id(secret_id) {
            return Err(SecretVaultError::InvalidSecretId);
        }
        let _guard = self
            .lock
            .lock()
            .map_err(|_| SecretVaultError::StorageFailed)?;
        let db_path = self.db_path(&safe_profile)?;
        if !db_path.exists() {
            return Ok(false);
        }
        let conn = self.open_profile_db(&safe_profile)?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM encrypted_secrets WHERE secret_id = ?1",
                params![secret_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| SecretVaultError::StorageFailed)?;
        Ok(found.is_some())
    }

    /// Internal-only decryption for Rust-to-Engine private pipe delivery. Never exposed to UI IPC.
    pub fn decrypt_for_engine(
        &self,
        profile_id: &str,
        secret_id: &str,
    ) -> Result<Option<Zeroizing<String>>, SecretVaultError> {
        let safe_profile =
            sanitize_profile_id(profile_id).map_err(|_| SecretVaultError::InvalidProfileId)?;
        if !is_valid_secret_id(secret_id) {
            return Err(SecretVaultError::InvalidSecretId);
        }
        let _guard = self
            .lock
            .lock()
            .map_err(|_| SecretVaultError::StorageFailed)?;
        let db_path = self.db_path(&safe_profile)?;
        if !db_path.exists() {
            return Ok(None);
        }
        let conn = self.open_profile_db(&safe_profile)?;
        let row: Option<(Vec<u8>, Vec<u8>)> = conn
            .query_row(
                "SELECT nonce, ciphertext FROM encrypted_secrets WHERE secret_id = ?1",
                params![secret_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| SecretVaultError::StorageFailed)?;
        let Some((nonce_bytes, ciphertext)) = row else {
            return Ok(None);
        };
        if nonce_bytes.len() != NONCE_LEN {
            return Err(SecretVaultError::CryptoFailed);
        }
        let master_key = self
            .backend
            .get_master_key()?
            .ok_or(SecretVaultError::KeychainUnavailable)?;
        let cipher = XChaCha20Poly1305::new((&*master_key).into());
        let aad = build_aad(&safe_profile, secret_id);
        let mut plaintext_bytes = cipher
            .decrypt(
                XNonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| SecretVaultError::CryptoFailed)?;
        let text = String::from_utf8(std::mem::take(&mut plaintext_bytes))
            .map_err(|_| SecretVaultError::CryptoFailed)?;
        plaintext_bytes.zeroize();
        Ok(Some(Zeroizing::new(text)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "usagii-secrets-test-{label}-{}-{}",
            std::process::id(),
            now_epoch_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn round_trips_encrypted_secret_and_never_stores_plaintext_in_sqlite() {
        let root = temp_root("roundtrip");
        let vault = ProfileSecretVault::new(root.clone(), InMemoryMasterKeyBackend::default());
        let secret = "sk-ant-api03-super-secret-value-123456".to_string();

        vault
            .secret_set("work", "provider:anthropic", secret.clone())
            .expect("secret_set");
        assert!(vault.secret_has("work", "provider:anthropic").expect("has"));
        assert!(!vault
            .secret_has("personal", "provider:anthropic")
            .expect("isolated across profiles"));

        // Verify raw SQLite file does not contain plaintext.
        let db_bytes =
            fs::read(profile_db_path(&root, "work").expect("path")).expect("read db file");
        assert!(
            !db_bytes
                .windows(secret.len())
                .any(|w| w == secret.as_bytes()),
            "plaintext must never appear in profile.db"
        );

        let decrypted = vault
            .decrypt_for_engine("work", "provider:anthropic")
            .expect("decrypt")
            .expect("present");
        assert_eq!(decrypted.as_str(), secret);

        assert!(vault
            .secret_delete("work", "provider:anthropic")
            .expect("delete"));
        assert!(!vault.secret_has("work", "provider:anthropic").expect("gone"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_cross_profile_ciphertext_transplant_via_aad() {
        let root = temp_root("aad");
        let vault = ProfileSecretVault::new(root.clone(), InMemoryMasterKeyBackend::default());

        vault
            .secret_set("profile-a", "provider:openai", "sk-live-secret-A".to_string())
            .expect("set A");
        vault
            .secret_set("profile-b", "provider:openai", "sk-live-secret-B".to_string())
            .expect("set B");

        // Copy raw (nonce, ciphertext) from profile-a into profile-b's DB.
        let conn_a = Connection::open(profile_db_path(&root, "profile-a").unwrap()).unwrap();
        let (nonce, ct): (Vec<u8>, Vec<u8>) = conn_a
            .query_row(
                "SELECT nonce, ciphertext FROM encrypted_secrets WHERE secret_id = 'provider:openai'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let conn_b = Connection::open(profile_db_path(&root, "profile-b").unwrap()).unwrap();
        conn_b
            .execute(
                "UPDATE encrypted_secrets SET nonce = ?1, ciphertext = ?2 WHERE secret_id = 'provider:openai'",
                params![nonce, ct],
            )
            .unwrap();

        let err = vault
            .decrypt_for_engine("profile-b", "provider:openai")
            .expect_err("transplanted ciphertext must fail AAD check");
        assert_eq!(err, SecretVaultError::CryptoFailed);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fails_closed_on_invalid_ids_or_missing_keychain() {
        let root = temp_root("fail-closed");
        let vault = ProfileSecretVault::new(root.clone(), InMemoryMasterKeyBackend::default());
        assert_eq!(
            vault.secret_set("../escape", "k", "val".to_string()),
            Err(SecretVaultError::InvalidProfileId)
        );
        assert_eq!(
            vault.secret_set("CON", "k", "val".to_string()),
            Err(SecretVaultError::InvalidProfileId)
        );
        assert_eq!(
            vault.secret_set("work", "bad id!", "val".to_string()),
            Err(SecretVaultError::InvalidSecretId)
        );
        assert_eq!(
            vault.secret_set("work", "provider:x", "   ".to_string()),
            Err(SecretVaultError::InvalidSecretValue)
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn keychain_service_and_data_root_are_isolated_per_identifier() {
        const DEV: &str = "app.usagii.desktop.dev.wt";
        assert_eq!(
            OsKeychainMasterKeyBackend::default().service(),
            MASTER_KEY_SERVICE
        );
        assert_eq!(OsKeychainMasterKeyBackend::new(DEV).service(), DEV);

        let local = PathBuf::from("local");
        let prod = resolve_data_root(
            MASTER_KEY_SERVICE,
            Some(local.clone()),
            Some(local.join(MASTER_KEY_SERVICE)),
        );
        let dev = resolve_data_root(DEV, Some(local.clone()), Some(local.join(DEV)));
        assert_eq!(prod, Some(local.join("Usagii")));
        assert_eq!(dev, Some(local.join(DEV)));
        // Never falls back to the other directory.
        assert_eq!(
            resolve_data_root(MASTER_KEY_SERVICE, None, Some(local.clone())),
            None
        );
        assert_eq!(resolve_data_root(DEV, Some(local), None), None);
    }

    #[test]
    fn unresolved_data_root_fails_closed_without_creating_a_master_key() {
        let vault = ProfileSecretVault::new(None::<PathBuf>, InMemoryMasterKeyBackend::default());
        assert_eq!(
            vault.secret_set("work", "provider:x", "value".to_string()),
            Err(SecretVaultError::StorageFailed)
        );
        assert_eq!(
            vault.secret_has("work", "provider:x"),
            Err(SecretVaultError::StorageFailed)
        );
        assert_eq!(
            vault.secret_delete("work", "provider:x"),
            Err(SecretVaultError::StorageFailed)
        );
        assert!(vault.backend.get_master_key().expect("backend").is_none());
    }

    #[test]
    fn open_profile_db_waits_for_a_concurrent_writer() {
        let root = temp_root("busy");
        let vault = ProfileSecretVault::new(root.clone(), InMemoryMasterKeyBackend::default());
        let conn = vault.open_profile_db("work").expect("open");
        let timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .expect("pragma");
        assert_eq!(timeout, 5_000);

        conn.execute_batch("BEGIN IMMEDIATE").expect("take lock");
        let writer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            conn.execute_batch("COMMIT").expect("release lock");
        });
        vault
            .secret_set("work", "provider:x", "value".to_string())
            .expect("waits instead of failing with SQLITE_BUSY");
        writer.join().expect("writer");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn hex_round_trip() {
        let key = [0xab_u8; 32];
        let encoded = encode_hex_32(&key);
        let decoded = decode_hex_32(&encoded).expect("decode");
        assert_eq!(*decoded, key);
    }
}
