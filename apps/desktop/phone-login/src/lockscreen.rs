//! Click-free phone unlock on the GNOME lock screen: the user's own GNOME Shell gets a patched
//! unlockDialog.js (resource overlay, like the GDM login screen in greeter.rs) that lifts the
//! curtain and starts the normal PAM check as soon as the phone approves.

use super::{write_atomic, Result};
use std::{fs, path::Path, process::Command};

const RESOURCE: &str = "/org/gnome/shell/ui/unlockDialog.js";
/// User GNOME Shell units: Ubuntu's session and the plain GNOME session.
const DROP_INS: [&str; 2] = [
    "/etc/systemd/user/org.gnome.Shell@ubuntu.service.d",
    "/etc/systemd/user/org.gnome.Shell@wayland.service.d",
];
const DROP_IN_NAME: &str = "60-meshdrop-phone.conf";
const START: &str = "        this.allowCancel = false;\n";
const DESTROY: &str = "    _onDestroy() {\n        this.popModal();\n";

fn patch(source: &str) -> Option<String> {
    for anchor in [START, DESTROY] {
        if source.matches(anchor).count() != 1 {
            return None;
        }
    }
    if !source.contains("    _showPrompt() {") || !source.contains("this._userName") {
        return None;
    }
    Some(
        source
            .replacen(
                START,
                &format!("{START}        this._startMeshDropApprovalWatch();\n"),
                1,
            )
            .replacen(
                DESTROY,
                &format!(
                    "{}{DESTROY}        this._stopMeshDropApprovalWatch();\n",
                    include_str!("unlock-watch.js")
                ),
                1,
            ),
    )
}

fn overlay() -> Result<String> {
    for entry in fs::read_dir("/usr/lib/gnome-shell")? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !name.starts_with("libshell-") || !name.ends_with(".so") {
            continue;
        }
        let output = Command::new("/usr/bin/gresource")
            .arg("extract")
            .arg(&path)
            .arg(RESOURCE)
            .output()?;
        if output.status.success() {
            if let Some(source) = patch(&String::from_utf8(output.stdout)?) {
                return Ok(source);
            }
        }
    }
    Err("This version of the GNOME lock screen does not support click-free phone unlock.".into())
}

pub fn install() -> Result<()> {
    overlay()?;
    let content = concat!(
        "[Service]\n",
        "RuntimeDirectory=meshdrop-shell\n",
        "RuntimeDirectoryMode=0700\n",
        "ExecStartPre=-/opt/MeshDrop/resources/phone-login/meshdrop-phone-login unlock-prepare %t/meshdrop-shell\n",
        "Environment=G_RESOURCE_OVERLAYS=/org/gnome/shell/ui=%t/meshdrop-shell\n",
    );
    for drop_in in DROP_INS {
        let dir = Path::new(drop_in);
        super::greeter::root_dir(dir)?;
        write_atomic(&dir.join(DROP_IN_NAME), content.as_bytes(), 0o644)?;
    }
    Ok(())
}

pub fn prepare(dir: &Path) -> Result<()> {
    if unsafe { libc::geteuid() } == 0 {
        return Err("The lock screen overlay must run as the signed-in user.".into());
    }
    let file = dir.join("unlockDialog.js");
    match fs::remove_file(&file) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    write_atomic(&file, overlay()?.as_bytes(), 0o600)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_or_duplicated_lock_screen_hooks_are_left_alone() {
        assert!(patch("stock unlock dialog").is_none());
        let compatible = format!("{START}{DESTROY}    _showPrompt() {{\n this._userName");
        let patched = patch(&compatible).unwrap();
        assert!(patched.contains("this._startMeshDropApprovalWatch();"));
        assert!(patched.contains("this._stopMeshDropApprovalWatch();"));
        assert!(patch(&format!("{compatible}{START}")).is_none());
    }
}
