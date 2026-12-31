use crate::ssh::SshKey;
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Signer {
    OpenPgp(PathBuf),
    Ssh(SshKey),
}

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
    pub signer: Signer,
}

pub struct SigningSession<'a>(Session<'a>);

enum Session<'a> {
    OpenPgp(crate::gpg::SigningSession<'a>),
    Ssh(crate::ssh::SshSigningSession<'a>),
}

impl SigningSession<'_> {
    pub fn sign(&mut self, payload: &[u8]) -> Result<Vec<u8>, String> {
        match &mut self.0 {
            Session::OpenPgp(session) => session.sign(payload),
            Session::Ssh(session) => session.sign(payload),
        }
    }
}

impl Profile {
    pub fn gpg_program(&self) -> Result<&std::path::Path, String> {
        match &self.signer {
            Signer::OpenPgp(program) => Ok(program),
            Signer::Ssh(_) => Err("Choose a GnuPG executable or use automatic discovery.".into()),
        }
    }

    pub fn ready(mut self) -> Result<Self, String> {
        match self.signer {
            Signer::OpenPgp(program) => {
                self.signer = Signer::OpenPgp(crate::gpg::compatible_program_path(program)?);
            }
            Signer::Ssh(ref key) => key.validate(&self.fingerprint)?,
        }
        Ok(self)
    }

    pub fn display_program(&self) -> String {
        match &self.signer {
            Signer::OpenPgp(program) => program.display().to_string(),
            Signer::Ssh(key) => key.label(),
        }
    }

    pub fn sign(&self, payload: &[u8]) -> Result<Vec<u8>, String> {
        self.signing_session(1)?.sign(payload)
    }

    pub fn signing_session(&self, expected_commits: usize) -> Result<SigningSession<'_>, String> {
        Ok(SigningSession(match &self.signer {
            Signer::OpenPgp(program) => Session::OpenPgp(crate::gpg::SigningSession::new(
                program,
                &self.fingerprint,
                expected_commits,
            )),
            Signer::Ssh(key) => {
                Session::Ssh(crate::ssh::SshSigningSession::new(key, expected_commits)?)
            }
        }))
    }

    /// A lossless hint for profile transfers. The display path may contain
    /// replacement characters, so it must never be used to select a program.
    pub fn encoded_program(&self) -> Result<String, String> {
        if let Signer::Ssh(key) = &self.signer {
            return Ok(format!("ssh:{}", key.mode()));
        }
        let (path_encoding, path) = encode_os_path(self.gpg_program()?.as_os_str())?;
        Ok(format!("{path_encoding}:{path}"))
    }

    pub fn encode(&self) -> Result<String, String> {
        if let Signer::Ssh(key) = &self.signer {
            let source = match &key.file {
                None => "agent".to_string(),
                Some(path) => {
                    let (encoding, bytes) = encode_os_path(path.as_os_str())?;
                    format!("{encoding}:{bytes}")
                }
            };
            let fingerprint = self
                .fingerprint
                .strip_prefix("SHA256:")
                .ok_or("Invalid SSH fingerprint")?;
            return Ok(format!(
                "v3:{}:{}:{}:{}:{}:{}",
                encode_hex(self.name.as_bytes()),
                encode_hex(self.email.as_bytes()),
                fingerprint,
                self.match_field.as_str(),
                encode_hex(key.public.as_bytes()),
                source
            ));
        }
        Ok(format!(
            "v2:{}:{}:{}:{}:{}",
            encode_hex(self.name.as_bytes()),
            encode_hex(self.email.as_bytes()),
            self.fingerprint,
            self.match_field.as_str(),
            self.encoded_program()?
        ))
    }

    pub fn decode(encoded: &str) -> Result<Self, String> {
        let fields: Vec<_> = encoded.split(':').collect();
        let malformed = "unsupported or malformed autopen.profile";
        let [version, name, email, fingerprint, rest @ ..] = fields.as_slice() else {
            return Err(malformed.to_owned());
        };
        if *version == "v3" {
            let [field, public, source @ ..] = rest else {
                return Err(malformed.into());
            };
            let name = decode_utf8(name, "name")?;
            let email = decode_utf8(email, "email")?;
            validate_identity(&name, &email)?;
            let file = match source {
                ["agent"] => None,
                [encoding, path] => Some(PathBuf::from(decode_os_path(encoding, path)?)),
                _ => return Err(malformed.into()),
            };
            let key = SshKey::new(decode_utf8(public, "SSH public key")?, file)?;
            let fingerprint = format!("SHA256:{fingerprint}");
            if !crate::ssh::valid_fingerprint(fingerprint.as_bytes()) {
                return Err("Invalid SSH fingerprint".into());
            }
            return Ok(Self {
                name,
                email,
                fingerprint,
                match_field: MatchField::parse(field)?,
                signer: Signer::Ssh(key),
            });
        }
        let (match_field, encoding, path) = match (*version, rest) {
            ("v1", [encoding, path]) => (MatchField::Committer, encoding, path),
            ("v2", [field, encoding, path]) => (
                MatchField::parse(field).map_err(|_| "stored match field is invalid")?,
                encoding,
                path,
            ),
            _ => return Err(malformed.to_owned()),
        };
        let name = decode_utf8(name, "name")?;
        let email = decode_utf8(email, "email")?;
        validate_identity(&name, &email)?;
        let fingerprint = normalize_fingerprint(fingerprint)?;
        let gpg_program = PathBuf::from(decode_os_path(encoding, path)?);
        if gpg_program.as_os_str().is_empty() {
            return Err("stored GnuPG path is empty".to_owned());
        }

        Ok(Self {
            name,
            email,
            fingerprint,
            match_field,
            signer: Signer::OpenPgp(gpg_program),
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

pub fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(char::from(HEX[usize::from(byte >> 4)]));
        encoded.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    encoded
}

pub fn decode_utf8(encoded: &str, label: &str) -> Result<String, String> {
    String::from_utf8(decode_hex(encoded, label)?)
        .map_err(|_| format!("stored {label} is not valid UTF-8"))
}

pub(crate) fn decode_hex(encoded: &str, label: &str) -> Result<Vec<u8>, String> {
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
        Err(
            "autopen.profile was created on another platform; save the signing profile again"
                .to_owned(),
        )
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
            signer: Signer::OpenPgp(PathBuf::from("C:\\Program Files\\Git\\usr\\bin\\gpg.exe")),
        }
    }

    #[test]
    fn ssh_profiles_preserve_case_and_require_a_public_line_and_unambiguous_source() {
        let mut profile = sample_profile();
        profile.fingerprint = format!("SHA256:{}", "Aa0/+".repeat(8) + "aBa");
        let file = std::env::temp_dir()
            .join("testing 部門")
            .join("git identity.pub");
        for source in [None, Some(file.clone())] {
            let key = SshKey::new("ssh-ed25519 AQIDBA==".into(), source).unwrap();
            profile.signer = Signer::Ssh(key);
            let encoded = profile.encode().unwrap();
            assert!(encoded.starts_with("v3:"));
            assert_eq!(Profile::decode(&encoded).unwrap(), profile);
            assert!(Profile::decode(&format!("{encoded}:agent")).is_err());
            assert!(Profile::decode(&encoded.replace("aBa", "aB")).is_err());
        }
        for public in [
            "ssh-ed25519 AQIDBA== comment",
            "ssh-ed25519 abc\nssh-rsa abc",
            "-----BEGIN PRIVATE KEY-----",
            "ssh-rsa \\\"bad\\\"",
        ] {
            assert!(SshKey::new(public.into(), None).is_err());
        }
        for path in [file.with_extension(""), PathBuf::from("id_ed25519.pub")] {
            assert!(SshKey::new("ssh-rsa AQIDBA==".into(), Some(path)).is_err());
        }
    }

    // v2 fields follow version, name, email, fingerprint, match mode, path encoding, path.
    fn assert_invalid_field(index: usize, values: impl IntoIterator<Item = impl AsRef<str>>) {
        let valid = sample_profile().encode().unwrap();
        for value in values {
            let mut fields: Vec<_> = valid.split(':').collect();
            fields[index] = value.as_ref();
            let encoded = fields.join(":");
            assert!(Profile::decode(&encoded).is_err(), "accepted {encoded:?}");
        }
    }

    #[test]
    fn match_fields_parse_and_profile_round_trip() {
        for field in [
            MatchField::Author,
            MatchField::Committer,
            MatchField::Either,
        ] {
            assert_eq!(MatchField::parse(field.as_str()).unwrap(), field);

            let mut profile = sample_profile();
            profile.match_field = field;
            assert_eq!(
                Profile::decode(&profile.encode().unwrap())
                    .unwrap()
                    .match_field,
                field
            );
        }
    }

    #[test]
    fn match_field_rejects_noncanonical_values() {
        for value in ["", "Author", "AUTHOR", "both", " author", "author "] {
            assert!(MatchField::parse(value).is_err(), "accepted {value:?}");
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
        profile.signer = Signer::OpenPgp(PathBuf::from(OsString::from_vec(vec![
            b'/', b't', b'm', b'p', b'/', b'g', b'p', b'g', 0xff,
        ])));
        assert_eq!(
            profile.encoded_program().unwrap(),
            "unix:2F746D702F677067FF"
        );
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
        profile.signer = Signer::OpenPgp(PathBuf::from(OsString::from_wide(&[
            b'C' as u16,
            b':' as u16,
            b'\\' as u16,
            0xd800,
            b'.' as u16,
            b'e' as u16,
            b'x' as u16,
            b'e' as u16,
        ])));
        assert_eq!(
            profile.encoded_program().unwrap(),
            "windows:43003A005C0000D82E00650078006500"
        );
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
    fn fingerprint_accepts_prefix_ascii_whitespace_and_supported_lengths() {
        let fingerprint_40 = "abcdef0123456789abcdef0123456789abcdef01";
        let decorated_40 = format!(
            " \t0 x{}\r\n",
            fingerprint_40
                .as_bytes()
                .chunks(4)
                .map(|chunk| format!("{}\n", String::from_utf8_lossy(chunk)))
                .collect::<String>()
        );
        assert_eq!(
            normalize_fingerprint(&decorated_40).unwrap(),
            fingerprint_40.to_ascii_uppercase()
        );

        let fingerprint_64 = "a".repeat(64);
        assert_eq!(
            normalize_fingerprint(&format!("0X{fingerprint_64}")).unwrap(),
            fingerprint_64.to_ascii_uppercase()
        );
    }

    #[test]
    fn fingerprint_rejects_unsupported_lengths_and_non_ascii_noise() {
        for length in [0, 1, 39, 41, 63, 65] {
            let value = "A".repeat(length);
            assert!(
                normalize_fingerprint(&value).is_err(),
                "accepted {length}-digit fingerprint"
            );
            assert!(
                normalize_fingerprint(&format!("0x{value}")).is_err(),
                "accepted prefixed {length}-digit fingerprint"
            );
        }
        assert!(normalize_fingerprint(&format!("{}Z", "A".repeat(39))).is_err());
        assert!(normalize_fingerprint(&format!("{} {}", "A".repeat(20), "A".repeat(20))).is_err());
    }

    #[test]
    fn identity_rejects_ambiguous_git_ident_characters() {
        assert!(validate_identity("", "test@example.test").is_err());
        assert!(validate_identity("Test <Admin>", "test@example.test").is_err());
        assert!(validate_identity("Test", "not-an-email").is_err());
        assert!(validate_identity(" Test", "test@example.test").is_err());
    }

    #[test]
    fn identity_accepts_minimal_email_boundaries() {
        for email in ["@", "local@", "@domain", "local@domain"] {
            assert!(validate_identity("A", email).is_ok(), "rejected {email:?}");
        }
    }

    #[test]
    fn identity_rejects_empty_and_boundary_whitespace() {
        for name in ["", " ", " Test", "Test ", "\u{2003}Test", "Test\u{00a0}"] {
            assert!(
                validate_identity(name, "test@example.test").is_err(),
                "accepted name {name:?}"
            );
        }
        for email in [
            "",
            " ",
            " test@example.test",
            "test@example.test ",
            "\u{2003}test@example.test",
            "test@example.test\u{00a0}",
        ] {
            assert!(
                validate_identity("Test", email).is_err(),
                "accepted email {email:?}"
            );
        }
        assert!(validate_identity("Test", "missing-at.example.test").is_err());
    }

    #[test]
    fn identity_rejects_control_and_angle_characters_in_either_field() {
        for name in [
            "Te\nst",
            "Te\tst",
            "Te\0st",
            "Te\u{007f}st",
            "Te<st",
            "Te>st",
        ] {
            assert!(
                validate_identity(name, "test@example.test").is_err(),
                "accepted name {name:?}"
            );
        }
        for email in [
            "te\nst@example.test",
            "te\tst@example.test",
            "te\0st@example.test",
            "te\u{007f}st@example.test",
            "te<st@example.test",
            "te>st@example.test",
        ] {
            assert!(
                validate_identity("Test", email).is_err(),
                "accepted email {email:?}"
            );
        }
    }

    #[test]
    fn profile_decode_rejects_wrong_field_counts_versions_and_matches() {
        let encoded = sample_profile().encode().unwrap();
        for malformed in [
            String::new(),
            "v2".to_owned(),
            encoded.replacen("v2:", "v3:", 1),
            format!("{encoded}:extra"),
            encoded.rsplit_once(':').unwrap().0.to_owned(),
            encoded.replacen(":author:", "::", 1),
            encoded.replacen(":author:", ":AUTHOR:", 1),
            encoded.replacen(":author:", ":both:", 1),
        ] {
            assert!(
                Profile::decode(&malformed).is_err(),
                "accepted {malformed:?}"
            );
        }
    }

    #[test]
    fn profile_decode_rejects_malformed_or_invalid_identity_fields() {
        assert_invalid_field(1, ["", "0", "GG", "FF"]);
        assert_invalid_field(2, ["", "0", "GG", "FF"]);
        assert_invalid_field(
            1,
            [" Test", "Test ", "Te\nst", "Test <Admin>"].map(|s| encode_hex(s.as_bytes())),
        );
        assert_invalid_field(
            2,
            [
                " test@example.test",
                "test@example.test ",
                "te\nst@example.test",
                "test<admin>@example.test",
                "missing-at.example.test",
            ]
            .map(|s| encode_hex(s.as_bytes())),
        );
    }

    #[test]
    fn profile_decode_rejects_invalid_fingerprint_fields() {
        assert_invalid_field(3, [0, 39, 41, 63, 65].map(|len| "A".repeat(len)));
        assert_invalid_field(3, [format!("{}Z", "A".repeat(39))]);
    }

    #[test]
    fn profile_decode_rejects_empty_malformed_or_foreign_paths() {
        assert_invalid_field(6, ["", "0", "GG"]);
        let foreign = if cfg!(windows) { "unix" } else { "windows" };
        assert_invalid_field(5, ["", "unknown", foreign]);
    }

    #[cfg(windows)]
    #[test]
    fn profile_decode_rejects_odd_length_windows_wide_paths() {
        assert_invalid_field(6, ["00"]);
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
        let (encoding, path) = encode_os_path(profile.gpg_program().unwrap().as_os_str()).unwrap();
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
