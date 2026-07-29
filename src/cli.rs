use std::ffi::OsString;
use std::path::PathBuf;

pub const HELP: &str = "\
git-autopen - conditionally sign Git commits by committer identity

USAGE:
    git-autopen setup --name <NAME> --email <EMAIL> --fingerprint <FPR> [--gpg-program <PATH>]
    git-autopen <git arguments...>
    git-autopen -- <git arguments beginning with a reserved word>
    git-autopen --help
    git-autopen --version

When installed on PATH, `git autopen ...` is equivalent to `git-autopen ...`.
Run `git-autopen setup --help` for setup details.
";

pub const SETUP_HELP: &str = "\
git-autopen setup - configure the current repository

USAGE:
    git-autopen setup --name <NAME> --email <EMAIL> --fingerprint <FPR> [--gpg-program <PATH>]

OPTIONS:
    --name <NAME>           Default committer name and exact signing-policy match
    --email <EMAIL>         Default committer email and exact signing-policy match
    --fingerprint <FPR>     Full 40- or 64-hex OpenPGP primary-key fingerprint
    --gpg-program <PATH>    GnuPG executable; discovered automatically when omitted
    -h, --help              Print this help

The matching secret key must already be available to GnuPG. Private keys and
passphrases are never imported, read, or stored by git-autopen. Key unlock and
hardware-token availability are checked by GnuPG when a commit is signed.
";

#[derive(Debug, Eq, PartialEq)]
pub enum Action {
    Help,
    SetupHelp,
    Version,
    Setup(SetupArgs),
    Proxy(Vec<OsString>),
}

#[derive(Debug, Eq, PartialEq)]
pub struct SetupArgs {
    pub name: String,
    pub email: String,
    pub fingerprint: String,
    pub gpg_program: Option<PathBuf>,
}

pub fn parse(mut args: Vec<OsString>) -> Result<Action, String> {
    let Some(first) = args.first() else {
        return Ok(Action::Help);
    };

    match first.to_str() {
        Some("-h" | "--help" | "help") => Ok(Action::Help),
        Some("-V" | "--version" | "version") => Ok(Action::Version),
        Some("setup") => parse_setup(args.drain(1..).collect()),
        Some("--") => {
            args.remove(0);
            Ok(Action::Proxy(args))
        }
        _ => Ok(Action::Proxy(args)),
    }
}

fn parse_setup(args: Vec<OsString>) -> Result<Action, String> {
    if args
        .iter()
        .any(|arg| matches!(arg.to_str(), Some("-h" | "--help")))
    {
        return Ok(Action::SetupHelp);
    }

    let mut name = None;
    let mut email = None;
    let mut fingerprint = None;
    let mut gpg_program = None;
    let mut index = 0;

    while index < args.len() {
        let argument = args[index]
            .to_str()
            .ok_or_else(|| "setup option names must be valid Unicode".to_owned())?;

        if let Some(value) = argument.strip_prefix("--name=") {
            set_once(&mut name, value.to_owned(), "--name")?;
            index += 1;
        } else if argument == "--name" {
            let value = next_unicode_value(&args, index, "--name")?;
            set_once(&mut name, value, "--name")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--email=") {
            set_once(&mut email, value.to_owned(), "--email")?;
            index += 1;
        } else if argument == "--email" {
            let value = next_unicode_value(&args, index, "--email")?;
            set_once(&mut email, value, "--email")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--fingerprint=") {
            set_once(&mut fingerprint, value.to_owned(), "--fingerprint")?;
            index += 1;
        } else if argument == "--fingerprint" {
            let value = next_unicode_value(&args, index, "--fingerprint")?;
            set_once(&mut fingerprint, value, "--fingerprint")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--gpg-program=") {
            set_once(&mut gpg_program, PathBuf::from(value), "--gpg-program")?;
            index += 1;
        } else if argument == "--gpg-program" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "--gpg-program requires a value".to_owned())?;
            set_once(&mut gpg_program, PathBuf::from(value), "--gpg-program")?;
            index += 2;
        } else {
            return Err(format!("unknown setup option: {argument}"));
        }
    }

    Ok(Action::Setup(SetupArgs {
        name: required(name, "--name")?,
        email: required(email, "--email")?,
        fingerprint: required(fingerprint, "--fingerprint")?,
        gpg_program,
    }))
}

fn next_unicode_value(args: &[OsString], index: usize, option: &str) -> Result<String, String> {
    args.get(index + 1)
        .ok_or_else(|| format!("{option} requires a value"))?
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("{option} must be valid Unicode"))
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

    fn os(value: &str) -> OsString {
        OsString::from(value)
    }

    #[test]
    fn no_arguments_prints_help() {
        assert_eq!(parse(Vec::new()).unwrap(), Action::Help);
    }

    #[test]
    fn unknown_words_proxy_to_git() {
        assert_eq!(
            parse(vec![os("status"), os("--short")]).unwrap(),
            Action::Proxy(vec![os("status"), os("--short")])
        );
    }

    #[test]
    fn proxy_escape_allows_reserved_word() {
        assert_eq!(
            parse(vec![os("--"), os("setup"), os("--help")]).unwrap(),
            Action::Proxy(vec![os("setup"), os("--help")])
        );
    }

    #[test]
    fn parses_complete_setup() {
        let action = parse(vec![
            os("setup"),
            os("--name"),
            os("Public Test"),
            os("--email=test@example.test"),
            os("--fingerprint"),
            os("0123456789012345678901234567890123456789"),
            os("--gpg-program"),
            os("C:\\Program Files\\Git\\usr\\bin\\gpg.exe"),
        ])
        .unwrap();

        assert_eq!(
            action,
            Action::Setup(SetupArgs {
                name: "Public Test".to_owned(),
                email: "test@example.test".to_owned(),
                fingerprint: "0123456789012345678901234567890123456789".to_owned(),
                gpg_program: Some(PathBuf::from("C:\\Program Files\\Git\\usr\\bin\\gpg.exe")),
            })
        );
    }

    #[test]
    fn rejects_missing_and_duplicate_setup_options() {
        let missing = parse(vec![os("setup"), os("--name"), os("Test")]).unwrap_err();
        assert!(missing.contains("--email"));

        let duplicate = parse(vec![
            os("setup"),
            os("--name=A"),
            os("--name=B"),
            os("--email=a@example.test"),
            os("--fingerprint=0123456789012345678901234567890123456789"),
        ])
        .unwrap_err();
        assert!(duplicate.contains("only be specified once"));
    }

    #[test]
    fn setup_help_does_not_require_options() {
        assert_eq!(
            parse(vec![os("setup"), os("--help")]).unwrap(),
            Action::SetupHelp
        );
    }
}
