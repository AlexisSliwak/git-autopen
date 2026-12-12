mod cli;
use autopen_core::{git, gpg, history, profile};

use std::env;
use std::io::{self, Write};

use cli::{Action, SetupArgs};
use git::Git;

fn main() -> std::process::ExitCode {
    if let Err(error) = run(&mut io::stdout().lock()) {
        // A closed diagnostic sink must not turn a handled error into a panic.
        let _ = writeln!(io::stderr().lock(), "git-autopen: {error}");
        return std::process::ExitCode::from(2);
    }
    std::process::ExitCode::SUCCESS
}

fn run(output: &mut impl Write) -> Result<(), String> {
    let action = cli::parse(env::args_os().skip(1).collect())?;

    match action {
        Action::Help => write_text(output, cli::HELP),
        Action::SetupHelp => write_text(output, cli::SETUP_HELP),
        Action::HistoryHelp => write_text(output, cli::HISTORY_HELP),
        Action::Version => write_text(
            output,
            concat!("git-autopen ", env!("CARGO_PKG_VERSION"), "\n"),
        ),
        Action::Setup(args) => setup(args, output),
        Action::SignHistory { apply } => sign_history(apply, output),
    }
}

fn write_text(output: &mut impl Write, text: &str) -> Result<(), String> {
    output
        .write_all(text.as_bytes())
        .and_then(|()| output.flush())
        .map_err(|error| format!("could not write command output: {error}"))
}

fn setup(args: SetupArgs, output: &mut impl Write) -> Result<(), String> {
    let git = Git::discover()?;
    git.require_repository()?;
    let profile = autopen_core::configure(
        &git,
        args.name,
        args.email,
        &args.fingerprint,
        args.match_field,
        args.gpg_program.as_deref(),
    )?;

    write_setup_summary(&profile, output).map_err(|error| {
        format!("configuration was saved, but could not write setup summary: {error}")
    })
}

fn write_setup_summary(profile: &profile::Profile, output: &mut impl Write) -> io::Result<()> {
    writeln!(output, "Configured historical signing for this repository.")?;
    writeln!(output, "  Identity: {} <{}>", profile.name, profile.email)?;
    writeln!(output, "  Match: {}", profile.match_field.as_str())?;
    writeln!(output, "  OpenPGP fingerprint: {}", profile.fingerprint)?;
    writeln!(output, "  GnuPG program: {}", profile.gpg_program.display())?;
    writeln!(output)?;
    writeln!(output, "Preview with `git autopen sign-history`.")?;
    writeln!(output, "Apply with `git autopen sign-history --apply`.")?;
    output.flush()
}

fn sign_history(apply: bool, output: &mut impl Write) -> Result<(), String> {
    let git = Git::discover()?;
    git.require_repository()?;
    let mut profile = git.load_profile()?;
    profile.gpg_program = gpg::compatible_program_path(profile.gpg_program)?;
    let result = history::run(&git, &profile, apply)?;
    result
        .write_to(&profile, output)
        .and_then(|()| output.flush())
        .map_err(|error| result.output_error(error))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FailingOutput {
        fail_on_flush: bool,
    }

    impl Write for FailingOutput {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.fail_on_flush {
                Ok(bytes.len())
            } else {
                Err(io::ErrorKind::BrokenPipe.into())
            }
        }

        fn flush(&mut self) -> io::Result<()> {
            Err(io::ErrorKind::BrokenPipe.into())
        }
    }

    fn profile() -> profile::Profile {
        profile::Profile {
            name: "Test".to_owned(),
            email: "test@example.test".to_owned(),
            fingerprint: "A".repeat(40),
            match_field: profile::MatchField::Author,
            gpg_program: "gpg".into(),
        }
    }

    #[test]
    fn output_write_and_flush_failures_are_returned_without_panicking() {
        for fail_on_flush in [false, true] {
            let mut output = FailingOutput { fail_on_flush };
            assert!(
                write_text(&mut output, "help\n")
                    .unwrap_err()
                    .contains("could not write")
            );
            assert_eq!(
                write_setup_summary(&profile(), &mut output)
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::BrokenPipe
            );
        }
    }

    #[test]
    fn setup_summary_preserves_success_output() {
        let mut output = Vec::new();
        write_setup_summary(&profile(), &mut output).unwrap();
        assert_eq!(
            String::from_utf8(output).unwrap(),
            format!(
                "Configured historical signing for this repository.\n  Identity: Test <test@example.test>\n  Match: author\n  OpenPGP fingerprint: {}\n  GnuPG program: gpg\n\nPreview with `git autopen sign-history`.\nApply with `git autopen sign-history --apply`.\n",
                "A".repeat(40)
            )
        );
    }
}
