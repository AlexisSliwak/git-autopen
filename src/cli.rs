use std::ffi::OsString;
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
the rewritten history and atomically move the branch after making a backup ref.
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
    --gpg-program <PATH>    GnuPG executable; discovered automatically when omitted
    -h, --help              Print this help

The matching secret key must already be available to GnuPG. Private keys and
passphrases are never imported, read, or stored by git-autopen.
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
signature on a nonmatching descendant or an affected signed merge tag. Apply
creates a backup under refs/git-autopen/backups/ before updating the branch.
";

#[derive(Debug, Eq, PartialEq)]
pub enum Action {
    Help,
    SetupHelp,
    HistoryHelp,
    Version,
    Setup(SetupArgs),
    SignHistory(HistoryArgs),
}

#[derive(Debug, Eq, PartialEq)]
pub struct SetupArgs {
    pub name: String,
    pub email: String,
    pub fingerprint: String,
    pub match_field: MatchField,
    pub gpg_program: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HistoryArgs {
    pub apply: bool,
}

pub fn parse(args: Vec<OsString>) -> Result<Action, String> {
    let Some(first) = args.first() else {
        return Ok(Action::Help);
    };

    match first.to_str() {
        Some("-h" | "--help" | "help") if args.len() == 1 => Ok(Action::Help),
        Some("-V" | "--version" | "version") if args.len() == 1 => Ok(Action::Version),
        Some("setup") => parse_setup(&args[1..]),
        Some("sign-history" | "rewrite") => parse_history(&args[1..]),
        Some(command) => Err(format!(
            "unknown command {command:?}; use `git-autopen --help`"
        )),
        None => Err("command names must be valid Unicode".to_owned()),
    }
}

fn parse_setup(args: &[OsString]) -> Result<Action, String> {
    if args
        .iter()
        .any(|arg| matches!(arg.to_str(), Some("-h" | "--help")))
    {
        return Ok(Action::SetupHelp);
    }

    let mut name = None;
    let mut email = None;
    let mut fingerprint = None;
    let mut match_field = None;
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
            let value = next_unicode_value(args, index, "--name")?;
            set_once(&mut name, value, "--name")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--email=") {
            set_once(&mut email, value.to_owned(), "--email")?;
            index += 1;
        } else if argument == "--email" {
            let value = next_unicode_value(args, index, "--email")?;
            set_once(&mut email, value, "--email")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--fingerprint=") {
            set_once(&mut fingerprint, value.to_owned(), "--fingerprint")?;
            index += 1;
        } else if argument == "--fingerprint" {
            let value = next_unicode_value(args, index, "--fingerprint")?;
            set_once(&mut fingerprint, value, "--fingerprint")?;
            index += 2;
        } else if let Some(value) = argument.strip_prefix("--match=") {
            set_once(&mut match_field, MatchField::parse(value)?, "--match")?;
            index += 1;
        } else if argument == "--match" {
            let value = next_unicode_value(args, index, "--match")?;
            set_once(&mut match_field, MatchField::parse(&value)?, "--match")?;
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
        match_field: match_field.unwrap_or(MatchField::Author),
        gpg_program,
    }))
}

fn parse_history(args: &[OsString]) -> Result<Action, String> {
    if args
        .iter()
        .any(|arg| matches!(arg.to_str(), Some("-h" | "--help")))
    {
        return Ok(Action::HistoryHelp);
    }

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
    Ok(Action::SignHistory(HistoryArgs { apply }))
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
    fn normal_git_commands_are_not_proxied() {
        let error = parse(vec![os("commit"), os("-S")]).unwrap_err();
        assert!(error.contains("unknown command"));
    }

    #[test]
    fn setup_defaults_to_author_matching() {
        let action = parse(vec![
            os("setup"),
            os("--name"),
            os("Public Test"),
            os("--email=test@example.test"),
            os("--fingerprint"),
            os("0123456789012345678901234567890123456789"),
        ])
        .unwrap();

        let Action::Setup(setup) = action else {
            panic!("expected setup");
        };
        assert_eq!(setup.match_field, MatchField::Author);
    }

    #[test]
    fn setup_parses_explicit_matching_field_and_program() {
        let action = parse(vec![
            os("setup"),
            os("--name=Public Test"),
            os("--email=test@example.test"),
            os("--fingerprint=0123456789012345678901234567890123456789"),
            os("--match=either"),
            os("--gpg-program"),
            os("gpg2"),
        ])
        .unwrap();

        let Action::Setup(setup) = action else {
            panic!("expected setup");
        };
        assert_eq!(setup.match_field, MatchField::Either);
        assert_eq!(setup.gpg_program, Some(PathBuf::from("gpg2")));
    }

    #[test]
    fn history_is_preview_only_unless_apply_is_explicit() {
        assert_eq!(
            parse(vec![os("sign-history")]).unwrap(),
            Action::SignHistory(HistoryArgs { apply: false })
        );
        assert_eq!(
            parse(vec![os("rewrite"), os("--apply")]).unwrap(),
            Action::SignHistory(HistoryArgs { apply: true })
        );
        assert!(parse(vec![os("sign-history"), os("--apply"), os("--dry-run")]).is_err());
    }

    #[test]
    fn help_does_not_require_setup_options() {
        assert_eq!(
            parse(vec![os("setup"), os("--help")]).unwrap(),
            Action::SetupHelp
        );
        assert_eq!(
            parse(vec![os("sign-history"), os("--help")]).unwrap(),
            Action::HistoryHelp
        );
    }
}
