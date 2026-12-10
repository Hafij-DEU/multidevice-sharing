//! Wired transport for the Second screen activity already inside MeshDrop Android.
use std::collections::HashSet;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::state::Shared;

const RECEIVER: &str =
    "io.github.hafijbge.meshdrop/io.github.hafijbge.secondmonitor.UsbConnectActivity";

pub fn spawn(shared: Arc<Shared>, port: u16) {
    thread::spawn(move || {
        let mut opened = HashSet::new();
        let port = port.to_string();
        let mapping = format!("tcp:{port}");
        while !shared.is_stopped() {
            let result = Command::new("adb").args(["devices", "-l"]).output();
            let Ok(result) = result else { return };
            let output = String::from_utf8_lossy(&result.stdout);
            let serials: Vec<_> = output
                .lines()
                .skip(1)
                .filter_map(|line| {
                    let mut fields = line.split_whitespace();
                    let serial = fields.next()?;
                    (fields.next()? == "device"
                        && !serial.contains(':')
                        && !serial.contains("_adb-tls-connect")
                        && !serial.starts_with("emulator-"))
                    .then(|| serial.to_string())
                })
                .collect();
            shared.update_status(|status| status.cabled_serials = serials.clone());
            opened.retain(|serial| serials.contains(serial));
            for serial in serials {
                if shared.is_stopped() {
                    return;
                }
                let mut adb = Command::new("adb");
                adb.args(["-s", &serial])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                let reversed = adb
                    .args(["reverse", &mapping, &mapping])
                    .status()
                    .is_ok_and(|s| s.success());
                if reversed
                    && !shared.is_stopped()
                    && opened.insert(serial.clone())
                    && shared.settings().autostarts(&serial)
                    && shared.status().viewer.is_none()
                {
                    let _ = Command::new("adb")
                        .args([
                            "-s", &serial, "shell", "am", "start", "-n", RECEIVER, "--ei", "port",
                            &port,
                        ])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                }
            }
            thread::sleep(Duration::from_secs(2));
        }
    });
}
