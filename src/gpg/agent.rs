use super::{key, packet::Template, sign_payload};
use crate::process::{background_command, bounded_line, probe_output, start_piped};
use crate::profile::encode_hex;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdout, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) struct SigningSession<'a> {
    program: &'a Path,
    primary: &'a str,
    first_of_many: bool,
    agent: Option<Agent>,
}

impl<'a> SigningSession<'a> {
    pub fn new(program: &'a Path, primary: &'a str, count: usize) -> Self {
        Self {
            program,
            primary,
            first_of_many: count > 1,
            agent: None,
        }
    }

    pub fn sign(&mut self, payload: &[u8]) -> Result<Vec<u8>, String> {
        if let Some(agent) = &mut self.agent {
            match agent.sign(payload) {
                Ok(signature) => return Ok(signature),
                Err(Failure::Fallback) => self.agent = None,
                Err(Failure::Error(message)) => return Err(message),
            }
        }
        // Let GnuPG validate configuration, choose a subkey and unlock it.
        let signature = sign_payload(self.program, self.primary, payload)?;
        if std::mem::take(&mut self.first_of_many) {
            self.agent = Agent::connect(self.program, self.primary, &signature);
        }
        Ok(signature)
    }
}

struct Agent {
    child: Child,
    output: BufReader<ChildStdout>,
    template: Template,
    started: bool,
}

#[derive(Debug)]
enum Failure {
    Fallback,
    Error(String),
}

impl Agent {
    fn connect(program: &Path, primary: &str, signature: &[u8]) -> Option<Self> {
        let template = Template::from_signature(signature)?;
        let helper =
            program.with_file_name(format!("gpg-connect-agent{}", std::env::consts::EXE_SUFFIX));
        if !helper.is_absolute() || !helper.is_file() {
            return None;
        }
        let listing = probe_output(
            background_command(program).args([
                "--batch",
                "--no-tty",
                "--with-colons",
                "--with-fingerprint",
                "--with-subkey-fingerprint",
                "--with-keygrip",
                "--list-secret-keys",
                "--",
                primary,
            ]),
            "GnuPG signing key lookup",
            5,
        )
        .ok()?;
        if !listing.status.success() {
            return None;
        }
        let grip = key::signing_grip(
            &listing.stdout,
            primary,
            &encode_hex(&template.fingerprint),
            template.algorithm,
            template.hash,
        )?;
        // Without --unbuffered the helper can wait for another command
        // before flushing its previous response to our pipe.
        let (child, output) = start_piped(
            background_command(helper)
                .arg("--unbuffered")
                .stderr(Stdio::null()),
            "gpg-connect-agent",
        )
        .ok()?;
        let mut agent = Self {
            child,
            output,
            template,
            started: false,
        };
        agent.command(&format!("SIGKEY {grip}")).ok()?;
        Some(agent)
    }

    fn send(&mut self, lines: &str) -> Result<(), Failure> {
        let input = self.child.stdin.as_mut().ok_or_else(disconnected)?;
        input
            .write_all(lines.as_bytes())
            .and_then(|()| input.flush())
            .map_err(|_| disconnected())
    }

    fn command(&mut self, line: &str) -> Result<Vec<u8>, Failure> {
        self.send(&format!("{line}\n"))?;
        response(&mut self.output)
    }

    fn sign(&mut self, payload: &[u8]) -> Result<Vec<u8>, Failure> {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .and_then(|d| u32::try_from(d.as_secs()).ok())
            .ok_or(Failure::Fallback)?;
        let pending = self.template.prepare(payload, time);
        let hash = format!(
            "SETHASH {} {}",
            self.template.hash,
            encode_hex(&pending.digest)
        );
        if self.started {
            // The agent accepted this key and hash before. Save a round trip.
            self.send(&format!("{hash}\nPKSIGN\n"))?;
            response(&mut self.output)?;
        } else {
            self.command(&hash).map_err(|_| Failure::Fallback)?;
            // Never retry an ambiguous signing result or a rejected device prompt.
            self.started = true;
            self.send("PKSIGN\n")?;
        }
        let signature = response(&mut self.output)?;
        pending
            .finish(&signature)
            .ok_or_else(|| Failure::Error("gpg-agent returned a malformed signature.".into()))
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        if let Some(mut input) = self.child.stdin.take() {
            let _ = input.write_all(b"BYE\n");
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn disconnected() -> Failure {
    Failure::Error(
        "Lost the gpg-agent connection while signing. Check the agent and signing device.".into(),
    )
}

fn response(reader: &mut impl BufRead) -> Result<Vec<u8>, Failure> {
    let mut data = Vec::new();
    for _ in 0..128 {
        let line = bounded_line(reader, 4096).map_err(|_| disconnected())?;
        let line = line.strip_suffix(b"\n").ok_or_else(disconnected)?;
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if line == b"OK" || line.starts_with(b"OK ") {
            return Ok(data);
        }
        if line == b"INQUIRE" || line.starts_with(b"INQUIRE ") {
            // Leave inquiry handling (including any PIN) entirely to GnuPG.
            return Err(Failure::Fallback);
        }
        if line == b"ERR" || line.starts_with(b"ERR ") {
            return Err(Failure::Error(format!(
                "gpg-agent refused signing: {}. Check your key, card and pinentry.",
                String::from_utf8_lossy(line)
            )));
        }
        if let Some(bytes) = line.strip_prefix(b"D ") {
            decode(bytes, &mut data).ok_or_else(disconnected)?;
            if data.len() > 8192 {
                return Err(disconnected());
            }
        } else if !line.starts_with(b"S ") && !line.starts_with(b"#") {
            return Err(disconnected());
        }
    }
    Err(disconnected())
}

fn decode(mut bytes: &[u8], out: &mut Vec<u8>) -> Option<()> {
    while let Some((&byte, tail)) = bytes.split_first() {
        bytes = tail;
        if byte == b'%' {
            let (pair, tail) = bytes.split_at_checked(2)?;
            if !pair.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?);
            bytes = tail;
        } else {
            out.push(byte);
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn response_preserves_binary_data_and_stops_at_one_reply() {
        let mut input = &b"S PINENTRY_LAUNCHED 1\r\nD %00+%25%0D%0a \nD \xFF%FF\nOK done\nOK\n"[..];
        assert_eq!(response(&mut input).unwrap(), b"\0+%\r\n \xff\xff");
        assert_eq!(response(&mut input).unwrap(), b"");
    }

    #[test]
    fn inquiry_is_distinct_from_refusal_corruption_or_disconnect() {
        assert!(matches!(
            response(&mut &b"INQUIRE PIN\n"[..]),
            Err(Failure::Fallback)
        ));
        assert!(
            matches!(response(&mut &b"ERR 123 Canceled\n"[..]), Err(Failure::Error(e)) if e.contains("Canceled"))
        );
        for mut input in [
            &b""[..],
            b"OK",
            b"OKAY\n",
            b"D %\nOK\n",
            b"D %2\nOK\n",
            b"D %+1\nOK\n",
            b"D %gx\nOK\n",
            b"D incomplete\n",
        ] {
            assert!(matches!(response(&mut input), Err(Failure::Error(_))));
        }
        assert!(response(&mut &[b'x'; 4097][..]).is_err());
    }
}
