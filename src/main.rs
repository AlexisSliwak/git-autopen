mod cli;
mod git;
mod gpg;
mod profile;

use std::env;
use std::process;

use cli::{Action, SetupArgs};
use git::Git;

fn main() {
    match run() {
        Ok(code) => process::exit(code),
        Err(error) => {
            eprintln!("git-autopen: {error}");
            process::exit(2);
        }
    }
}

fn run() -> Result<i32, String> {
    let action = cli::parse(env::args_os().skip(1).collect())?;

    match action {
        Action::Help => {
            print!("{}", cli::HELP);
            Ok(0)
        }
        Action::SetupHelp => {
            print!("{}", cli::SETUP_HELP);
            Ok(0)
        }
        Action::Version => {
            println!("git-autopen {}", env!("CARGO_PKG_VERSION"));
            Ok(0)
        }
        Action::Setup(args) => setup(args),
        Action::Proxy(args) => Git::discover()?.proxy(&args),
    }
}

fn setup(args: SetupArgs) -> Result<i32, String> {
    profile::validate_identity(&args.name, &args.email)?;
    let fingerprint = profile::normalize_fingerprint(&args.fingerprint)?;
    let git = Git::discover()?;

    git.require_repository()?;
    let gpg_program = gpg::discover(&git, args.gpg_program.as_deref())?;
    gpg::validate_secret_signing_key(&gpg_program, &fingerprint)?;

    let profile = profile::Profile {
        name: args.name,
        email: args.email,
        fingerprint,
        gpg_program,
    };

    git.store_profile(&profile)?;

    println!("Configured git-autopen for this repository.");
    println!("  Committer: {} <{}>", profile.name, profile.email);
    println!("  OpenPGP fingerprint: {}", profile.fingerprint);
    println!("  GnuPG program: {}", profile.gpg_program.display());
    println!();
    println!("Use `git autopen <git arguments...>` for policy-controlled commits.");
    Ok(0)
}
