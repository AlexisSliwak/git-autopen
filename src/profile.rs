use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

pub const CONFIG_KEY: &str = "autopen.profile";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MatchField {
    Author,
    Committer,
    Either,
}

impl MatchField {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "author" => Ok(Self::Author),
            "committer" => Ok(Self::Committer),
            "either" => Ok(Self::Either),
            _ => Err("--match must be author, committer, or either".to_owned()),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Author => "author",
            Self::Committer => "committer",
            Self::Either => "either",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Profile {
    pub name: String,
    pub email: String,
    pub fingerprint: String,
    pub match_field: MatchField,
    pub gpg_program: PathBuf,
}

impl Profile {
    pub fn encode(&self) -> Result<String, String> {
        let (path_encoding, path) = encode_os_path(self.gpg_program.as_os_str())?;
        Ok(format!(
            "v2:{}:{}:{}:{}:{}:{}",
            encode_hex(self.name.as_bytes()),
            encode_hex(self.email.as_bytes()),
            self.fingerprint,
            self.match_field.as_str(),
            path_encoding,
            path
        ))
    }

    pub fn decode(encoded: &str) -> Result<Self, String> {
        let fields: Vec<_> = encoded.split(':').collect();
        let (name_field, email_field, fingerprint_field, match_field, encoding_field, path_field) =
            match fields.as_slice() {
                ["v1", name, email, fingerprint, encoding, path] => (
                    *name,
                    *email,
                    *fingerprint,
                    MatchField::Committer,
                    *encoding,
                    *path,
                ),
                ["v2", name, email, fingerprint, match_field, encoding, path] => (
                    *name,
                    *email,
                    *fingerprint,
                    MatchField::parse(match_field)
                        .map_err(|_| "stored match field is invalid".to_owned())?,
                    *encoding,
                    *path,
                ),
                _ => return Err("unsupported or malformed autopen.profile".to_owned()),
            };

        let name = decode_utf8(name_field, "name")?;
        let email = decode_utf8(email_field, "email")?;
        validate_identity(&name, &email)?;
        let fingerprint = normalize_fingerprint(fingerprint_field)?;
        let gpg_program = PathBuf::from(decode_os_path(encoding_field, path_field)?);
        if gpg_program.as_os_str().is_empty() {
            return Err("stored GnuPG path is empty".to_owned());
        }

        Ok(Self {
            name,
            email,
            fingerprint,
            match_field,
            gpg_program,
        })
    }
}

pub fn validate_identity(name: &str, email: &str) -> Result<(), String> {
    validate_identity_field(name, "name")?;
    validate_identity_field(email, "email")?;
    if !email.contains('@') {
        return Err("email must contain '@'".to_owned());
    }
    Ok(())
}

fn validate_identity_field(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("{label} must not be empty"));
    }
    if value != value.trim() {
        return Err(format!("{label} must not start or end with whitespace"));
    }
    if value
        .chars()
        .any(|character| character.is_control() || matches!(character, '<' | '>'))
    {
        return Err(format!(
            "{label} must not contain control characters, '<', or '>'"
        ));
    }
    Ok(())
}

pub fn normalize_fingerprint(value: &str) -> Result<String, String> {
    let compact: String = value
        .chars()
        .filter(|character| !character.is_ascii_whitespace())
        .collect();
    let compact = compact
        .strip_prefix("0x")
        .or_else(|| compact.strip_prefix("0X"))
        .unwrap_or(&compact);

    if !matches!(compact.len(), 40 | 64) {
        return Err("fingerprint must contain exactly 40 or 64 hexadecimal digits".to_owned());
    }
    if !compact.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("fingerprint contains a non-hexadecimal character".to_owned());
    }
    Ok(compact.to_ascii_uppercase())
}

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(char::from(HEX[usize::from(byte >> 4)]));
        encoded.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    encoded
}

fn decode_utf8(encoded: &str, label: &str) -> Result<String, String> {
    String::from_utf8(decode_hex(encoded, label)?)
        .map_err(|_| format!("stored {label} is not valid UTF-8"))
}

fn decode_hex(encoded: &str, label: &str) -> Result<Vec<u8>, String> {
    if encoded.len() % 2 != 0 {
        return Err(format!("stored {label} has malformed hexadecimal encoding"));
    }

    let mut decoded = Vec::with_capacity(encoded.len() / 2);
    for pair in encoded.as_bytes().chunks_exact(2) {
        let high = decode_nibble(pair[0])
            .ok_or_else(|| format!("stored {label} has malformed hexadecimal encoding"))?;
        let low = decode_nibble(pair[1])
            .ok_or_else(|| format!("stored {label} has malformed hexadecimal encoding"))?;
        decoded.push((high << 4) | low);
    }
    Ok(decoded)
}

fn decode_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(unix)]
fn encode_os_path(path: &OsStr) -> Result<(&'static str, String), String> {
    use std::os::unix::ffi::OsStrExt;
    Ok(("unix", encode_hex(path.as_bytes())))
}

#[cfg(windows)]
fn encode_os_path(path: &OsStr) -> Result<(&'static str, String), String> {
    use std::os::windows::ffi::OsStrExt;
    let bytes: Vec<_> = path.encode_wide().flat_map(u16::to_le_bytes).collect();
    Ok(("windows", encode_hex(&bytes)))
}

#[cfg(not(any(unix, windows)))]
fn encode_os_path(path: &OsStr) -> Result<(&'static str, String), String> {
    path.to_str()
        .map(|path| ("utf8", encode_hex(path.as_bytes())))
        .ok_or_else(|| "the GnuPG path cannot be stored on this platform".to_owned())
}

#[cfg(unix)]
fn decode_os_path(encoding: &str, encoded: &str) -> Result<OsString, String> {
    use std::os::unix::ffi::OsStringExt;
    require_path_encoding(encoding, "unix")?;
    Ok(OsString::from_vec(decode_hex(encoded, "GnuPG path")?))
}

#[cfg(windows)]
fn decode_os_path(encoding: &str, encoded: &str) -> Result<OsString, String> {
    use std::os::windows::ffi::OsStringExt;
    require_path_encoding(encoding, "windows")?;
    let bytes = decode_hex(encoded, "GnuPG path")?;
    if bytes.len() % 2 != 0 {
        return Err("stored GnuPG path has malformed Windows encoding".to_owned());
    }
    let wide: Vec<_> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Ok(OsString::from_wide(&wide))
}

#[cfg(not(any(unix, windows)))]
fn decode_os_path(encoding: &str, encoded: &str) -> Result<OsString, String> {
    require_path_encoding(encoding, "utf8")?;
    decode_utf8(encoded, "GnuPG path").map(OsString::from)
}

fn require_path_encoding(actual: &str, expected: &str) -> Result<(), String> {
    if actual == expected {
        Ok(())
    } else {
        Err("autopen.profile was created on another platform; run setup again".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_profile() -> Profile {
        Profile {
            name: "Tëst User".to_owned(),
            email: "test+公開@example.test".to_owned(),
            fingerprint: "0123456789012345678901234567890123456789".to_owned(),
            match_field: MatchField::Author,
            gpg_program: PathBuf::from("C:\\Program Files\\Git\\usr\\bin\\gpg.exe"),
        }
    }

    #[test]
    fn profile_round_trips_unicode_and_windows_paths() {
        let profile = sample_profile();
        assert_eq!(
            Profile::decode(&profile.encode().unwrap()).unwrap(),
            profile
        );
    }

    #[cfg(unix)]
    #[test]
    fn profile_round_trips_non_utf8_unix_paths() {
        use std::os::unix::ffi::OsStringExt;

        let mut profile = sample_profile();
        profile.gpg_program = PathBuf::from(OsString::from_vec(vec![
            b'/', b't', b'm', b'p', b'/', b'g', b'p', b'g', 0xff,
        ]));
        assert_eq!(
            Profile::decode(&profile.encode().unwrap()).unwrap(),
            profile
        );
    }

    #[cfg(windows)]
    #[test]
    fn profile_round_trips_windows_os_strings_losslessly() {
        use std::os::windows::ffi::OsStringExt;

        let mut profile = sample_profile();
        profile.gpg_program = PathBuf::from(OsString::from_wide(&[
            b'C' as u16,
            b':' as u16,
            b'\\' as u16,
            0xd800,
            b'.' as u16,
            b'e' as u16,
            b'x' as u16,
            b'e' as u16,
        ]));
        assert_eq!(
            Profile::decode(&profile.encode().unwrap()).unwrap(),
            profile
        );
    }

    #[test]
    fn fingerprint_accepts_spacing_prefix_and_case() {
        let normalized =
            normalize_fingerprint("0x0123 4567 8901 2345 6789 abcd ef01 2345 6789 abcd").unwrap();
        assert_eq!(normalized, "01234567890123456789ABCDEF0123456789ABCD");
    }

    #[test]
    fn fingerprint_accepts_64_hex_digits() {
        let value = "A".repeat(64);
        assert_eq!(normalize_fingerprint(&value).unwrap(), value);
    }

    #[test]
    fn fingerprint_rejects_short_or_non_hex_values() {
        assert!(normalize_fingerprint("DEADBEEF").is_err());
        assert!(normalize_fingerprint("Z123456789012345678901234567890123456789").is_err());
    }

    #[test]
    fn identity_rejects_ambiguous_git_ident_characters() {
        assert!(validate_identity("", "test@example.test").is_err());
        assert!(validate_identity("Test <Admin>", "test@example.test").is_err());
        assert!(validate_identity("Test", "not-an-email").is_err());
        assert!(validate_identity(" Test", "test@example.test").is_err());
    }

    #[test]
    fn profile_rejects_unknown_versions_and_bad_hex() {
        let encoded = sample_profile().encode().unwrap();
        assert!(Profile::decode(&encoded.replacen("v2:", "v3:", 1)).is_err());
        assert!(
            Profile::decode("v1:GG:00:0123456789012345678901234567890123456789:windows:00")
                .is_err()
        );
        let wrong_platform = if cfg!(windows) { "unix" } else { "windows" };
        let incompatible = encoded.replacen(
            if cfg!(windows) { ":windows:" } else { ":unix:" },
            &format!(":{wrong_platform}:"),
            1,
        );
        assert!(Profile::decode(&incompatible).is_err());
    }

    #[test]
    fn legacy_profiles_retain_committer_matching() {
        let profile = sample_profile();
        let (encoding, path) = encode_os_path(profile.gpg_program.as_os_str()).unwrap();
        let encoded = format!(
            "v1:{}:{}:{}:{}:{}",
            encode_hex(profile.name.as_bytes()),
            encode_hex(profile.email.as_bytes()),
            profile.fingerprint,
            encoding,
            path
        );
        assert_eq!(
            Profile::decode(&encoded).unwrap().match_field,
            MatchField::Committer
        );
    }
}
