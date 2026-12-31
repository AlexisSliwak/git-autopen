//! OpenSSH agent protocol and PROTOCOL.sshsig, version 1.
use super::wire_string;
use crate::crypto::{base64_encode, sha512};
use std::io::{Read, Write};
use std::sync::mpsc;
use std::time::Duration;

#[cfg(unix)]
mod private;

// A stalled agent must not hold up a key pair that can sign without it.
const LISTING_DEADLINE: Duration = Duration::from_secs(3);

#[cfg(unix)]
type Connection = std::os::unix::net::UnixStream;
#[cfg(windows)]
type Connection = std::fs::File;

#[cfg(unix)]
fn connect() -> Option<Connection> {
    Connection::connect(super::agent_socket()?).ok()
}

#[cfg(windows)]
fn connect() -> Option<Connection> {
    use std::os::windows::fs::OpenOptionsExt;
    let path =
        std::env::var_os("SSH_AUTH_SOCK").unwrap_or_else(|| r"\\.\pipe\openssh-ssh-agent".into());
    if !path.to_str()?.starts_with(r"\\.\pipe\") {
        return None;
    }
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(0) // SECURITY_ANONYMOUS: no pipe server impersonation.
        .open(path)
        .ok()
}

pub(crate) struct Agent {
    connection: Connection,
    key: Vec<u8>,
    flags: u32,
    // Stops our own agent after the connection above closes.
    #[cfg(unix)]
    _owned: Option<private::PrivateAgent>,
}

impl Agent {
    fn new(connection: Connection, key: Vec<u8>, algorithm: &str) -> Self {
        Self {
            connection,
            key,
            flags: flags(algorithm),
            #[cfg(unix)]
            _owned: None,
        }
    }

    pub fn connect(key: Vec<u8>, algorithm: &str) -> Option<Self> {
        Some(Self::new(connect()?, key, algorithm))
    }

    /// Connect only when the agent already lists this exact public key.
    pub fn connect_if_loaded(key: &[u8], algorithm: &str) -> Option<Self> {
        let connection = holds_key(connect, key)?;
        Some(Self::new(connection, key.to_vec(), algorithm))
    }

    /// Load a key pair into an agent that lives as long as this session.
    #[cfg(unix)]
    pub fn private(
        ssh_add: &std::path::Path,
        file: &std::path::Path,
        key: Vec<u8>,
        algorithm: &str,
    ) -> Option<Self> {
        let owned = private::PrivateAgent::start(ssh_add, file)?;
        let socket = owned.socket();
        // The companion file could hold a different key. Use only the pin.
        let connection = holds_key(move || Connection::connect(socket).ok(), &key)?;
        Some(Self {
            _owned: Some(owned),
            ..Self::new(connection, key, algorithm)
        })
    }

    pub fn sign(&mut self, payload: &[u8]) -> Result<Vec<u8>, String> {
        let request = request(&self.key, payload, self.flags);
        self.connection
            .write_all(&request)
            .map_err(connection_error)?;
        let signature = response(&mut self.connection)?;
        Ok(armor(&envelope(&self.key, &signature)))
    }
}

// Windows named pipes have no read timeout. On a timeout the abandoned thread
// keeps its own connection, so a late reply can never reach a signing request.
fn holds_key(
    open: impl FnOnce() -> Option<Connection> + Send + 'static,
    key: &[u8],
) -> Option<Connection> {
    let key = key.to_vec();
    let (send, receive) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .spawn(move || {
            let connection = open().filter(|mut connection| {
                // SSH_AGENTC_REQUEST_IDENTITIES
                connection.write_all(&[0, 0, 0, 1, 11]).is_ok()
                    && lists_key(&mut connection, &key) == Some(true)
            });
            let _ = send.send(connection);
        })
        .ok()?;
    receive.recv_timeout(LISTING_DEADLINE).ok()?
}

// None means that the reply was malformed and the stream cannot be reused.
fn lists_key(input: &mut impl Read, key: &[u8]) -> Option<bool> {
    let mut size = [0; 4];
    input.read_exact(&mut size).ok()?;
    let size = u32::from_be_bytes(size) as usize;
    if !(5..=1024 * 1024).contains(&size) {
        return None;
    }
    let mut body = vec![0; size];
    input.read_exact(&mut body).ok()?;
    // SSH_AGENT_IDENTITIES_ANSWER, then a blob and comment for each key.
    let (12, rest) = (body[0], &body[1..]) else {
        return None;
    };
    let (count, mut rest) = rest.split_at_checked(4)?;
    let count = u32::from_be_bytes(count.try_into().ok()?);
    let mut found = false;
    for _ in 0..count {
        found |= wire_string(&mut rest)? == key;
        wire_string(&mut rest)?;
    }
    rest.is_empty().then_some(found)
}

fn flags(algorithm: &str) -> u32 {
    if algorithm == "ssh-rsa" { 4 } else { 0 } // SSH_AGENT_RSA_SHA2_512
}

// All fields are bounded by MAX_PUBLIC, the reply limit or fixed-size hashes.
fn string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend((bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

fn fields(out: &mut Vec<u8>) {
    string(out, b"git");
    string(out, b"");
    string(out, b"sha512");
}

fn request(key: &[u8], payload: &[u8], flags: u32) -> Vec<u8> {
    let mut message = b"SSHSIG".to_vec();
    fields(&mut message);
    string(&mut message, &sha512(payload));

    let mut frame = vec![0, 0, 0, 0, 13]; // SSH_AGENTC_SIGN_REQUEST
    string(&mut frame, key);
    string(&mut frame, &message);
    frame.extend(flags.to_be_bytes());
    let length = (frame.len() - 4) as u32;
    frame[..4].copy_from_slice(&length.to_be_bytes());
    frame
}

fn connection_error(error: std::io::Error) -> String {
    format!("Lost the SSH agent connection while signing: {error}")
}

fn response(input: &mut impl Read) -> Result<Vec<u8>, String> {
    let malformed = "Malformed signature response from the SSH agent.";
    let mut size = [0; 4];
    input.read_exact(&mut size).map_err(connection_error)?;
    let size = u32::from_be_bytes(size) as usize;
    if !(1..=1024 * 1024).contains(&size) {
        return Err(malformed.into());
    }
    let mut body = vec![0; size];
    input.read_exact(&mut body).map_err(connection_error)?;
    if body[0] != 14 {
        // SSH_AGENT_SIGN_RESPONSE
        return Err("The SSH agent refused to sign. Unlock the agent, load the selected key and approve any device prompt.".into());
    }
    let mut rest = &body[1..];
    let signature = wire_string(&mut rest).ok_or(malformed)?;
    if signature.is_empty() || !rest.is_empty() {
        return Err(malformed.into());
    }
    Ok(signature.to_vec())
}

fn envelope(key: &[u8], signature: &[u8]) -> Vec<u8> {
    let mut out = b"SSHSIG".to_vec();
    out.extend(1u32.to_be_bytes());
    string(&mut out, key);
    fields(&mut out);
    string(&mut out, signature);
    out
}

fn armor(blob: &[u8]) -> Vec<u8> {
    let mut out = b"-----BEGIN SSH SIGNATURE-----\n".to_vec();
    for line in base64_encode(blob, true).as_bytes().chunks(70) {
        out.extend_from_slice(line);
        out.push(b'\n');
    }
    out.extend_from_slice(b"-----END SSH SIGNATURE-----\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::base64_decode;

    #[test]
    fn request_frames_the_git_namespace_and_only_rsa_needs_flags() {
        let frame = request(b"key", b"message", flags("ssh-rsa"));
        assert_eq!(flags("ssh-ed25519"), 0);
        assert_eq!(flags("ecdsa-sha2-nistp256"), 0);
        assert_eq!(frame[..4], ((frame.len() - 4) as u32).to_be_bytes());
        assert_eq!(frame[4], 13);
        let mut rest = &frame[5..];
        assert_eq!(wire_string(&mut rest).unwrap(), b"key");
        let message = wire_string(&mut rest).unwrap();
        assert_eq!(rest, [0, 0, 0, 4]);
        let mut data = message.strip_prefix(b"SSHSIG").unwrap();
        assert_eq!(wire_string(&mut data).unwrap(), b"git");
        assert_eq!(wire_string(&mut data).unwrap(), b"");
        assert_eq!(wire_string(&mut data).unwrap(), b"sha512");
        assert_eq!(wire_string(&mut data).unwrap(), sha512(b"message"));
        assert!(data.is_empty());
    }

    #[test]
    fn signature_armor_wraps_the_versioned_envelope() {
        let signature = [1; 64];
        let encoded = String::from_utf8(armor(&envelope(b"key", &signature))).unwrap();
        let body = encoded
            .strip_prefix("-----BEGIN SSH SIGNATURE-----\n")
            .unwrap()
            .strip_suffix("-----END SSH SIGNATURE-----\n")
            .unwrap();
        assert_eq!(body.lines().next().unwrap().len(), 70);
        let blob = base64_decode(&body.replace('\n', "")).unwrap();
        let mut rest = blob.strip_prefix(b"SSHSIG\0\0\0\x01").unwrap();
        for field in [&b"key"[..], b"git", b"", b"sha512", &signature] {
            assert_eq!(wire_string(&mut rest).unwrap(), field);
        }
        assert!(rest.is_empty());
    }

    fn listing(keys: &[&[u8]]) -> Vec<u8> {
        let mut body = vec![12];
        body.extend((keys.len() as u32).to_be_bytes());
        for key in keys {
            string(&mut body, key);
            string(&mut body, b"comment");
        }
        let mut reply = (body.len() as u32).to_be_bytes().to_vec();
        reply.extend(body);
        reply
    }

    #[test]
    fn identity_listings_match_whole_keys_and_leave_the_stream_reusable() {
        let reply = listing(&[b"other", b"key", b"last"]);
        for (key, expected) in [
            (&b"key"[..], true),
            (b"other", true),
            (b"last", true),
            (b"ke", false),
            (b"keys", false),
            (b"comment", false),
            (b"", false),
        ] {
            let stream = [&reply[..], b"next reply"].concat();
            let mut stream = &stream[..];
            assert_eq!(lists_key(&mut stream, key), Some(expected));
            assert_eq!(stream, b"next reply");
        }
        assert_eq!(lists_key(&mut &listing(&[])[..], b"key"), Some(false));
        for end in 0..reply.len() {
            assert_eq!(lists_key(&mut &reply[..end], b"key"), None);
        }
        let framed = |body: &[u8]| [&(body.len() as u32).to_be_bytes()[..], body].concat();
        for bad in [
            // An agent failure, another reply type and empty or huge frames.
            framed(&[5]),
            framed(&[14, 0, 0, 0, 0]),
            framed(&[12]),
            framed(&[]),
            (1024 * 1024 + 1u32).to_be_bytes().to_vec(),
            // A count that disagrees with the identities that follow.
            framed(&[&[12, 0, 0, 0, 1][..], &reply[9..]].concat()),
            framed(&[&[12, 0xff, 0xff, 0xff, 0xff][..], &reply[9..]].concat()),
            framed(&[&reply[4..], &[0]].concat()),
        ] {
            assert_eq!(lists_key(&mut &bad[..], b"key"), None, "{bad:?}");
        }
    }

    #[test]
    fn agent_replies_are_bounded_and_consumed_one_at_a_time() {
        let reply = [0, 0, 0, 6, 14, 0, 0, 0, 1, 42];
        for n in 0..reply.len() {
            assert!(response(&mut &reply[..n]).is_err());
        }
        let two = [reply, reply].concat();
        let mut stream = &two[..];
        assert_eq!(response(&mut stream).unwrap(), [42]);
        assert_eq!(response(&mut stream).unwrap(), [42]);
        for mut bad in [
            &[0, 0, 0, 0][..],
            &[0, 16, 0, 1],
            &[0, 0, 0, 1, 5],
            &[0, 0, 0, 5, 14, 0, 0, 0, 0],
            &[0, 0, 0, 6, 14, 0, 0, 0, 2, 42],
            &[0, 0, 0, 7, 14, 0, 0, 0, 1, 42, 43],
        ] {
            assert!(response(&mut bad).is_err());
        }
    }
}
