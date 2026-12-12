use super::{trusted, write_atomic, Result};
use std::{
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::Path,
    process::Command,
};

const RESOURCE: &str = "/org/gnome/shell/gdm/loginDialog.js";
pub const DROP_IN: &str = "/etc/systemd/user/org.gnome.Shell@gdm.service.d";
const DROP_IN_NAME: &str = "60-meshdrop-phone.conf";
const OPEN: &str = "        this._grab = Main.pushModal(global.stage, {actionMode: Shell.ActionMode.LOGIN_SCREEN});";
const CLOSE: &str = "        Main.popModal(this._grab);";
const DESTROY: &str = "    _onDestroy() {";

fn patch(source: &str) -> Option<String> {
    for anchor in [OPEN, CLOSE, DESTROY] {
        if source.matches(anchor).count() != 1 {
            return None;
        }
    }
    if !source.contains("    _onUserListActivated(activatedItem) {")
        || !source.contains("    getItemFromUserName(userName) {")
    {
        return None;
    }
    Some(
        source
            .replacen(
                OPEN,
                &format!("{OPEN}\n        this._startMeshDropApprovalWatch();"),
                1,
            )
            .replacen(
                CLOSE,
                &format!("        this._stopMeshDropApprovalWatch();\n{CLOSE}"),
                1,
            )
            .replacen(
                DESTROY,
                &format!(
                    "{}\n{DESTROY}\n        this._stopMeshDropApprovalWatch();",
                    include_str!("greeter-watch.js")
                ),
                1,
            ),
    )
}

fn overlay() -> Result<String> {
    let dir = Path::new("/usr/lib/gnome-shell");
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !name.starts_with("libshell-") || !name.ends_with(".so") {
            continue;
        }
        let output = Command::new("/usr/bin/gresource")
            .args(["extract"])
            .arg(&path)
            .arg(RESOURCE)
            .output()?;
        if output.status.success() {
            if let Some(source) = patch(&String::from_utf8(output.stdout)?) {
                return Ok(source);
            }
        }
    }
    Err(
        "This version of the GNOME sign-in screen does not support click-free phone sign-in."
            .into(),
    )
}

pub fn install() -> Result<()> {
    overlay()?;
    let dir = Path::new(DROP_IN);
    root_dir(dir)?;
    let file = dir.join(DROP_IN_NAME);
    let content = concat!(
        "[Service]\n",
        "RuntimeDirectory=meshdrop-greeter\n",
        "RuntimeDirectoryMode=0700\n",
        "ExecStartPre=-/opt/MeshDrop/resources/phone-login/meshdrop-phone-login greeter-prepare %t/meshdrop-greeter\n",
        "Environment=G_RESOURCE_OVERLAYS=/org/gnome/shell/gdm=%t/meshdrop-greeter\n",
    );
    write_atomic(&file, content.as_bytes(), 0o644)
}

/// Makes a root-owned systemd drop-in folder under /etc/systemd/user that only root can write.
pub fn root_dir(dir: &Path) -> Result<()> {
    for path in [Path::new("/etc/systemd"), dir.parent().ok_or("Missing parent")?] {
        trusted(path)?;
    }
    match fs::create_dir(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    // pkexec keeps the caller's umask (often 002): a root-owned folder we just made can come out
    // group-writable, which trusted() rightly refuses. Tighten it to 0755 first (never loosens).
    let metadata = fs::symlink_metadata(dir)?;
    if metadata.uid() == 0 && metadata.file_type().is_dir() && metadata.mode() & 0o022 != 0 {
        fs::set_permissions(dir, fs::Permissions::from_mode(metadata.mode() & 0o7755))?;
    }
    trusted(dir)
}

pub fn prepare(dir: &Path) -> Result<()> {
    if unsafe { libc::geteuid() } == 0 {
        return Err("The greeter overlay must run as the GNOME greeter user.".into());
    }
    let file = dir.join("loginDialog.js");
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
    fn unknown_or_duplicated_greeter_hooks_are_left_alone() {
        assert!(patch("stock login dialog").is_none());
        let compatible = format!(
            "{OPEN}\n{CLOSE}\n{DESTROY}\n    _onUserListActivated(activatedItem) {{\n    getItemFromUserName(userName) {{"
        );
        let patched = patch(&compatible).unwrap();
        assert!(patched.contains("this._onUserListActivated(item)"));
        assert!(patch(&format!("{compatible}\n{OPEN}")).is_none());
    }
}
