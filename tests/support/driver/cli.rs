use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use crate::profile::MatchField;

pub const HELP: &str = "\
git-autopen - add OpenPGP signatures to matching commits in existing history

USAGE:
    git-autopen setup --name <NAME> --email <EMAIL> --fingerprint <FPR> [OPTIONS]
    git-autopen sign-history [--apply]
    git-autopen --help
    git-autopen --version

`sign-history` previews the current branch by default. Add `--apply` to create
the rewritten history and atomically create a backup ref and move the branch.
Requires Git 2.45 or newer and GnuPG.
When installed on PATH, `git autopen ...` is equivalent to `git-autopen ...`.
";

pub const SETUP_HELP: &str = "\
git-autopen setup - configure historical commit matching and signing

USAGE:
    git-autopen setup --name <NAME> --email <EMAIL> --fingerprint <FPR> [OPTIONS]

OPTIONS:
    --name <NAME>           Exact identity name to match
    --email <EMAIL>         Exact identity email to match
    --fingerprint <FPR>     Full 40- or 64-hex OpenPGP primary-key fingerprint
    --match <FIELD>         Identity field: author, committer, or either [default: author]
    --gpg-program <PATH>    GnuPG executable; also accepts --gpg-program=<PATH>
    -h, --help              Print this help

Automatic discovery continues past unusable GnuPG executables on PATH and stops
at the first usable one. Both explicit path forms preserve native paths.
The matching secret key must already be available to GnuPG. Private keys and
passphrases are never imported, read, or stored by git-autopen.
The profile overrides GnuPG's default-key. Signing uses the exact commit bytes,
even with textmode enabled in gpg.conf. Additional local-user options can
request multiple signatures, which apply refuses before writing the commit.
Use a single signing key in the GnuPG configuration.
On Windows, verbatim paths require an equivalent ordinary executable path;
device paths and non-Unicode verbatim paths are refused. Stored profiles are
checked again before preview or apply. Use an ordinary executable path instead.
Setup writes the repository-local profile even when GIT_CONFIG names another file.
If printing the summary fails after setup, the error confirms configuration was
saved. Output errors return exit code 2 without undoing the saved configuration.
";

pub const HISTORY_HELP: &str = "\
git-autopen sign-history - sign matching commits in the current branch history

USAGE:
    git-autopen sign-history
    git-autopen sign-history --apply

OPTIONS:
    --apply                 Write rewritten commits and atomically update the branch
    --dry-run               Preview only; this is the default
    -h, --help              Print this help

Rewriting a commit changes its object ID, so unsigned descendants are recreated
with identical metadata, messages, and trees. The tool refuses to invalidate a
signature on a nonmatching descendant or change the target of a signed merge
tag. Tags for unchanged parents are preserved. Finish or abort any merge,
cherry-pick, revert, rebase, am, sequenced operation, or bisect before running,
even with a clean worktree. Each invocation recomputes its plan. Apply creates a
backup under refs/git-autopen/backups/ and updates the branch in one transaction.
HEAD and its branch are locked and checked before committing the transaction.
Failures before the commit request leave refs unchanged. If its acknowledgement
is lost, the error identifies an unconfirmed outcome and the refs and tips to
inspect before retrying; the transaction may already have completed.
If printing the summary fails after a confirmed rewrite, the error reports the
completed rewrite and backup. Output errors return exit code 2 without undoing it.
Missing objects must be fetched explicitly; preview and apply never fetch them.
Apply needs a writable system temporary directory for a private raw commit file;
normal success and failure cleanup removes it. Preview creates no such file.
Signature verification uses UTF-8 output regardless of Git's log encoding settings.
Unsupported gpgsig-prefixed headers are refused because Git treats them specially
when verifying signatures; ordinary unknown headers are preserved byte-for-byte.
Commits ending at the final header newline keep that ending through a rewrite.
Historical empty names and emails are preserved and do not match the configured
identity. Setup still requires a nonempty name and email.
Untracked files, including in submodules, are ignored. Tracked submodule changes
and changed submodule commits still block rewriting, regardless of ignore settings.
";

#[derive(Debug, Eq, PartialEq)]
pub enum Action {
    Help,
    SetupHelp,
    HistoryHelp,
    Version,
    Setup(SetupArgs),
    SignHistory { apply: bool },
}

#[derive(Debug, Eq, PartialEq)]
pub struct SetupArgs {
    pub name: String,
    pub email: String,
    pub fingerprint: String,
    pub match_field: MatchField,
    pub gpg_program: Option<PathBuf>,
}

pub fn parse(args: Vec<OsString>) -> Result<Action, String> {
    let Some(first) = args.first() else {
        return Ok(Action::Help);
    };

    let options = &args[1..];
    let wants_help = || {
        options
            .iter()
            .any(|arg| matches!(arg.to_str(), Some("-h" | "--help")))
    };
    match first.to_str() {
        Some("-h" | "--help" | "help") if args.len() == 1 => Ok(Action::Help),
        Some("-V" | "--version" | "version") if args.len() == 1 => Ok(Action::Version),
        Some("setup") if wants_setup_help(options) => Ok(Action::SetupHelp),
        Some("sign-history" | "rewrite") if wants_help() => Ok(Action::HistoryHelp),
        Some("setup") => parse_setup(options),
        Some("sign-history" | "rewrite") => parse_history(options),
        Some(command) => Err(format!(
            "unknown command {command:?}; use `git-autopen --help`"
        )),
        None => Err("command names must be valid Unicode".to_owned()),
    }
}

fn wants_setup_help(args: &[OsString]) -> bool {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("-h" | "--help") => return true,
            Some("--name" | "--email" | "--fingerprint" | "--match" | "--gpg-program") => {
                args.next();
            }
            _ => {}
        }
    }
    false
}

fn parse_setup(args: &[OsString]) -> Result<Action, String> {
    let mut name = None;
    let mut email = None;
    let mut fingerprint = None;
    let mut match_field = None;
    let mut gpg_program = None;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if let Some(value) = native_gpg_value(arg) {
            set_once(&mut gpg_program, PathBuf::from(value), "--gpg-program")?;
            continue;
        }
        let argument = arg
            .to_str()
            .ok_or("setup option names must be valid Unicode")?;
        if argument == "--gpg-program" {
            let value = args.next().ok_or("--gpg-program requires a value")?;
            set_once(&mut gpg_program, PathBuf::from(value), argument)?;
            continue;
        }
        let (option, inline) = match argument.split_once('=') {
            Some((option, value)) => (option, Some(value)),
            None => (argument, None),
        };
        let mut value = || match inline {
            Some(value) => Ok(value),
            None => args
                .next()
                .ok_or_else(|| format!("{option} requires a value"))?
                .to_str()
                .ok_or_else(|| format!("{option} must be valid Unicode")),
        };
        match option {
            "--name" => set_once(&mut name, value()?.to_owned(), option)?,
            "--email" => set_once(&mut email, value()?.to_owned(), option)?,
            "--fingerprint" => set_once(&mut fingerprint, value()?.to_owned(), option)?,
            "--match" => set_once(&mut match_field, MatchField::parse(value()?)?, option)?,
            _ => return Err(format!("unknown setup option: {argument}")),
        }
    }

    Ok(Action::Setup(SetupArgs {
        name: required(name, "--name")?,
        email: required(email, "--email")?,
        fingerprint: required(fingerprint, "--fingerprint")?,
        match_field: match_field.unwrap_or(MatchField::Author),
        gpg_program,
    }))
}

fn native_gpg_value(argument: &OsStr) -> Option<OsString> {
    const PREFIX: &str = "--gpg-program=";
    if !argument.as_encoded_bytes().starts_with(PREFIX.as_bytes()) {
        return None;
    }
    // Split only the ASCII option prefix; the executable path need not be Unicode.
    #[cfg(unix)]
    {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        Some(OsString::from_vec(
            argument.as_bytes()[PREFIX.len()..].to_vec(),
        ))
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let value: Vec<_> = argument.encode_wide().skip(PREFIX.len()).collect();
        Some(OsString::from_wide(&value))
    }
    #[cfg(not(any(unix, windows)))]
    {
        argument.to_str()?.strip_prefix(PREFIX).map(OsString::from)
    }
}

fn parse_history(args: &[OsString]) -> Result<Action, String> {
    let mut apply = false;
    let mut dry_run = false;
    for argument in args {
        match argument.to_str() {
            Some("--apply") if !apply => apply = true,
            Some("--dry-run") if !dry_run => dry_run = true,
            Some("--apply") => return Err("--apply may only be specified once".to_owned()),
            Some("--dry-run") => return Err("--dry-run may only be specified once".to_owned()),
            Some(value) => return Err(format!("unknown sign-history option: {value}")),
            None => return Err("sign-history options must be valid Unicode".to_owned()),
        }
    }
    if apply && dry_run {
        return Err("--apply and --dry-run cannot be used together".to_owned());
    }
    Ok(Action::SignHistory { apply })
}

fn set_once<T>(slot: &mut Option<T>, value: T, option: &str) -> Result<(), String> {
    if slot.is_some() {
        return Err(format!("{option} may only be specified once"));
    }
    *slot = Some(value);
    Ok(())
}

fn required<T>(value: Option<T>, option: &str) -> Result<T, String> {
    value.ok_or_else(|| format!("missing required option {option}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FINGERPRINT: &str = "0123456789012345678901234567890123456789";

    fn args(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    fn assert_error(values: &[&str], expected: &str) {
        assert_eq!(parse(args(values)).unwrap_err(), expected, "{values:?}");
    }

    const SETUP_OPTIONS: [(&str, &str); 5] = [
        ("--name", "Public Test"),
        ("--email", "test@example.test"),
        ("--fingerprint", FINGERPRINT),
        ("--match", "committer"),
        ("--gpg-program", "gpg2"),
    ];

    fn setup_args(options: &[(&str, &str)], inline: usize) -> Vec<OsString> {
        let mut result = args(&["setup"]);
        for (index, &(option, value)) in options.iter().enumerate() {
            if inline & (1 << index) != 0 {
                result.push(format!("{option}={value}").into());
            } else {
                result.extend(args(&[option, value]));
            }
        }
        result
    }

    #[cfg(unix)]
    fn non_unicode() -> OsString {
        use std::os::unix::ffi::OsStringExt;

        OsString::from_vec(vec![0xff])
    }

    #[cfg(windows)]
    fn non_unicode() -> OsString {
        use std::os::windows::ffi::OsStringExt;

        OsString::from_wide(&[0xd800])
    }

    #[test]
    fn commands_and_help_aliases() {
        assert_eq!(parse(vec![]).unwrap(), Action::Help);
        for flag in ["-h", "--help", "help"] {
            assert_eq!(parse(args(&[flag])).unwrap(), Action::Help);
        }
        for flag in ["-V", "--version", "version"] {
            assert_eq!(parse(args(&[flag])).unwrap(), Action::Version);
        }
        for command in ["setup", "sign-history", "rewrite"] {
            for flag in ["-h", "--help"] {
                let expected = if command == "setup" {
                    Action::SetupHelp
                } else {
                    Action::HistoryHelp
                };
                assert_eq!(parse(args(&[command, flag])).unwrap(), expected);
                assert_eq!(
                    parse(args(&[command, "--unknown", flag])).unwrap(),
                    expected
                );
            }
        }
        for (command, extra) in [("commit", "-S"), ("--help", "setup"), ("version", "extra")] {
            assert_error(
                &[command, extra],
                &format!("unknown command {command:?}; use `git-autopen --help`"),
            );
        }
    }

    #[test]
    fn help_in_a_setup_value_is_literal() {
        let mut input = setup_args(&SETUP_OPTIONS[..3], 0);
        input[2] = "--help".into();
        input.extend(args(&["--gpg-program", "-h"]));
        let Action::Setup(setup) = parse(input.clone()).unwrap() else {
            panic!("expected setup");
        };
        assert_eq!(setup.name, "--help");
        assert_eq!(
            setup.gpg_program.as_deref(),
            Some(std::path::Path::new("-h"))
        );
        input.push("--help".into());
        assert_eq!(parse(input).unwrap(), Action::SetupHelp);
    }

    #[test]
    fn setup_accepts_mixed_option_forms_and_defaults() {
        let expected = SetupArgs {
            name: "Public Test".into(),
            email: "test@example.test".into(),
            fingerprint: FINGERPRINT.into(),
            match_field: MatchField::Committer,
            gpg_program: Some("gpg2".into()),
        };
        for inline in 0..1 << SETUP_OPTIONS.len() {
            let action = parse(setup_args(&SETUP_OPTIONS, inline)).unwrap();
            assert!(
                matches!(action, Action::Setup(ref setup) if setup == &expected),
                "{action:?}"
            );
        }
        let required = || setup_args(&SETUP_OPTIONS[..3], 2);
        assert_eq!(
            parse(required()).unwrap(),
            Action::Setup(SetupArgs {
                match_field: MatchField::Author,
                gpg_program: None,
                ..expected
            })
        );
        let mut either = required();
        either.extend(args(&["--match=either", "--gpg-program", "gpg2"]));
        assert!(matches!(parse(either).unwrap(), Action::Setup(setup)
            if setup.match_field == MatchField::Either && setup.gpg_program == Some("gpg2".into())));
    }

    #[test]
    fn setup_reports_missing_and_duplicate_options() {
        for (index, &(option, first)) in SETUP_OPTIONS.iter().enumerate() {
            let mut missing_value = setup_args(&SETUP_OPTIONS[..index.min(3)], usize::MAX);
            missing_value.push(option.into());
            assert_eq!(
                parse(missing_value).unwrap_err(),
                format!("{option} requires a value")
            );
            let second = if option == "--match" {
                "either"
            } else {
                "second"
            };
            assert_error(
                &["setup", &format!("{option}={first}"), option, second],
                &format!("{option} may only be specified once"),
            );
            if index < 3 {
                let mut rest = SETUP_OPTIONS[..3].to_vec();
                rest.remove(index);
                assert_eq!(
                    parse(setup_args(&rest, usize::MAX)).unwrap_err(),
                    format!("missing required option {option}")
                );
            }
        }
        for flags in [
            &["setup", "--match=both"][..],
            &["setup", "--match", "AUTHOR"],
        ] {
            assert_error(flags, "--match must be author, committer, or either");
        }
        assert_error(&["setup", "--unknown"], "unknown setup option: --unknown");
    }

    #[test]
    fn history_modes_and_conflicts() {
        for command in ["sign-history", "rewrite"] {
            assert_eq!(
                parse(args(&[command])).unwrap(),
                Action::SignHistory { apply: false }
            );
            for (flag, apply, opposite) in [
                ("--apply", true, "--dry-run"),
                ("--dry-run", false, "--apply"),
            ] {
                assert_eq!(
                    parse(args(&[command, flag])).unwrap(),
                    Action::SignHistory { apply }
                );
                assert_error(
                    &[command, flag, flag],
                    &format!("{flag} may only be specified once"),
                );
                assert_error(
                    &[command, flag, opposite],
                    "--apply and --dry-run cannot be used together",
                );
            }
            assert_error(
                &[command, "--unknown"],
                "unknown sign-history option: --unknown",
            );
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn non_unicode_inputs_preserve_native_paths_and_reject_invalid_text() {
        let invalid = non_unicode();
        for (prefix, error) in [
            (&[][..], "command names must be valid Unicode"),
            (&["setup"], "setup option names must be valid Unicode"),
            (&["setup", "--name"], "--name must be valid Unicode"),
            (
                &["sign-history"],
                "sign-history options must be valid Unicode",
            ),
        ] {
            let mut input = args(prefix);
            input.push(invalid.clone());
            assert_eq!(parse(input).unwrap_err(), error);
        }
        let mut inline = OsString::from("--gpg-program=");
        inline.push(&invalid);
        for suffix in [vec![inline], vec!["--gpg-program".into(), invalid.clone()]] {
            let mut input = setup_args(&SETUP_OPTIONS[..3], usize::MAX);
            input.extend(suffix);
            let Action::Setup(setup) = parse(input).unwrap() else {
                panic!("expected setup")
            };
            assert_eq!(
                setup.gpg_program.as_deref(),
                Some(std::path::Path::new(&invalid))
            );
        }
    }
}
