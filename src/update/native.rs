//! Native installation is the only privileged step. The supervisor and
//! relaunched app stay with the original user.
use super::{Package, STEP};
use std::fs;
use std::io;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub(super) fn supported(kind: &str, executable: &Path) -> bool {
    #[cfg(windows)]
    return kind == "exe"
        && executable
            .file_name()
            .is_some_and(|n| n == "Git Autopen.exe");
    #[cfg(target_os = "linux")]
    return matches!(kind, "deb" | "rpm")
        && executable == Path::new("/opt/git-autopen-desktop/git-autopen-desktop");
    #[cfg(target_os = "macos")]
    return kind == "pkg"
        && executable == Path::new("/Applications/Git Autopen.app/Contents/MacOS/Git Autopen");
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    return false;
}

pub(super) fn wait_for_exit(_parent: u32, _executable: &Path) -> bool {
    let until = Instant::now() + Duration::from_secs(45);
    while Instant::now() < until {
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // The main process and Chromium children all map this image.
            if fs::OpenOptions::new()
                .write(true)
                .share_mode(0)
                .open(_executable)
                .is_ok()
            {
                return true;
            }
        }
        #[cfg(target_os = "linux")]
        if !Path::new("/proc").join(_parent.to_string()).exists() {
            return true;
        }
        #[cfg(target_os = "macos")]
        if Command::new("/bin/kill")
            .arg("-0")
            .arg(_parent.to_string())
            .status()
            .is_ok_and(|s| !s.success())
        {
            return true;
        }
        thread::sleep(STEP);
    }
    false
}

#[cfg(windows)]
fn installer(executable: &Path, package: &Package) -> io::Result<Command> {
    use std::os::windows::process::CommandExt;
    let mut run = Command::new(&package.file);
    // NSIS requires /D to be last and unquoted, even for paths with spaces.
    let mut directory = std::ffi::OsString::from("/D=");
    directory.push(executable.parent().ok_or_else(super::invalid)?);
    run.args(["/S", "--updated", "/currentuser"])
        .raw_arg(directory)
        .creation_flags(0x0800_0000);
    Ok(run)
}

// Authorization may take minutes. Hash a private copy again after approval,
// before handing it to the package manager. All inputs are positional.
#[cfg(unix)]
const INSTALL: &str = r#"set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 077
case "$3" in deb|rpm|pkg) ;; *) exit 1 ;; esac
dir=$(mktemp -d /tmp/git-autopen.XXXXXXXX)
file="$dir/update.$3"
trap 'rm -f "$file" && rmdir "$dir"' EXIT
cp "$1" "$file"
if [ "$3" = pkg ]; then
    sum=$(shasum -a 256 "$file")
else
    sum=$(sha256sum "$file")
fi
test "${sum%% *}" = "$2"
umask 022
case "$3" in
    deb) dpkg --install "$file" ;;
    rpm) rpm --upgrade --oldpackage --replacepkgs "$file" ;;
    pkg) /usr/sbin/installer -pkg "$file" -target / ;;
esac"#;

#[cfg(unix)]
fn installer(_: &Path, package: &Package) -> io::Result<Command> {
    let kind = package.file.extension().ok_or_else(super::invalid)?;
    #[cfg(target_os = "macos")]
    let mut run = {
        let mut run = Command::new("/usr/bin/osascript");
        run.arg("-e").arg(r#"on run argv
    set cmd to "/bin/bash -c " & quoted form of (item 1 of argv) & " -- " & quoted form of (item 2 of argv) & " " & quoted form of (item 3 of argv) & " " & quoted form of (item 4 of argv)
    do shell script cmd with administrator privileges
end run"#);
        run
    };
    #[cfg(not(target_os = "macos"))]
    let mut run = {
        let mut run = Command::new("/usr/bin/pkexec");
        run.args(["--disable-internal-agent", "/bin/bash", "-c"]);
        run
    };
    run.arg(INSTALL);
    #[cfg(not(target_os = "macos"))]
    run.arg("--");
    run.arg(&package.file).arg(&package.hash).arg(kind);
    Ok(run)
}

pub(super) fn replace(executable: &Path, package: &Package) -> io::Result<()> {
    // The parent has closed the readiness pipe. Inheriting it would make
    // dpkg fail with a broken pipe between unpacking and configuration.
    if installer(executable, package)?
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success()
    {
        Ok(())
    } else {
        Err(io::Error::other("Installation did not complete"))
    }
}

pub(super) fn recovery_notice(stage: &Path) {
    let file = stage.join("Git Autopen recovery.txt");
    let message = "Git Autopen could not restart after the update or confirm automatic recovery.\n\
        Your repositories, preferences and drafts were kept. The previous package is in this folder.\n\
        Try opening Git Autopen again. If it cannot start, use the matching Git Autopen recovery package for your system.\n";
    use std::io::Write;
    if fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&file)
        .and_then(|mut f| f.write_all(message.as_bytes()))
        .is_err()
    {
        return;
    }
    #[cfg(windows)]
    let viewer =
        std::env::var_os("SystemRoot").map(|root| Path::new(&root).join("System32/notepad.exe"));
    #[cfg(target_os = "macos")]
    let viewer = Some(Path::new("/usr/bin/open").to_owned());
    #[cfg(not(any(windows, target_os = "macos")))]
    let viewer = Some(Path::new("/usr/bin/xdg-open").to_owned());
    if let Some(program) = viewer {
        let _ = Command::new(program).arg(file).spawn();
    }
}
