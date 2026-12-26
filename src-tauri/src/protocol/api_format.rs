//! The request format of a provider endpoint: `providerApiStyleSchema` and `API_FORMAT_RE` in `packages/shared`.

use serde_json::{Map, Value};

use super::{durable_rejected, require_str, ProtocolError};

pub(super) fn require_api_style(obj: &Map<String, Value>) -> Result<&str, ProtocolError> {
    match require_str(obj, "apiStyle")? {
        style @ ("openai" | "openai-responses" | "anthropic" | "custom") => Ok(style),
        _ => Err(durable_rejected()),
    }
}

/// `custom` comes with the format's name, and only `custom` does.
pub(super) fn validate_api_format(obj: &Map<String, Value>) -> Result<(), ProtocolError> {
    let valid = match (require_api_style(obj)?, obj.get("apiFormat")) {
        ("custom", Some(Value::String(name))) => is_format_name(name),
        ("custom", _) | (_, Some(_)) => false,
        (_, None) => true,
    };
    if valid {
        Ok(())
    } else {
        Err(durable_rejected())
    }
}

fn is_format_name(name: &str) -> bool {
    (2..=64).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
