//! Settings and state shared by the MeshDrop second-screen threads.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::backend::Mode;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Trust {
    tablets: Vec<TrustedDevice>,
    usb_autostart: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct TrustedDevice {
    id: String,
    name: String,
}

#[derive(Debug, Clone)]
pub struct Settings {
    pub mode: Mode,
    pub monitor: Option<String>,
    pub fps: u32,
    pub bitrate_mbps: u32,
    pub scale: f32,
    pub usb: bool,
    pub wifi: bool,
    pub clipboard: bool,
    pub save_dir: PathBuf,
    trust_path: PathBuf,
    trust: Trust,
}

impl Settings {
    pub fn load(home: &Path) -> Result<Self> {
        let trust_path = home.join("trusted-tablets.json");
        let trust = match fs::read(&trust_path) {
            Ok(data) => {
                serde_json::from_slice(&data).context("invalid second-screen trust file")?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Trust::default(),
            Err(e) => return Err(e).context("read second-screen trust file"),
        };
        Ok(Self {
            mode: Mode::Extend,
            monitor: None,
            fps: 60,
            bitrate_mbps: 12,
            scale: 1.0,
            usb: true,
            wifi: true,
            clipboard: true,
            save_dir: dirs::download_dir()
                .or_else(dirs::home_dir)
                .unwrap_or_else(|| home.to_owned())
                .join("MeshDrop")
                .join("Second screen"),
            trust_path,
            trust,
        })
    }

    pub fn is_trusted(&self, id: &str) -> bool {
        self.trust.tablets.iter().any(|device| device.id == id)
    }

    pub fn remember_trust(&mut self, id: &str, name: &str) -> Result<()> {
        if self.is_trusted(id) {
            return Ok(());
        }
        let mut trust = self.trust.clone();
        trust.tablets.push(TrustedDevice {
            id: id.into(),
            name: name.into(),
        });
        self.save_trust(trust)
    }

    pub fn autostarts(&self, serial: &str) -> bool {
        self.trust.usb_autostart.iter().any(|saved| saved == serial)
    }

    pub fn remember_usb(&mut self, serial: &str) -> Result<()> {
        if self.autostarts(serial) {
            return Ok(());
        }
        let mut trust = self.trust.clone();
        trust.usb_autostart.push(serial.into());
        self.save_trust(trust)
    }

    fn save_trust(&mut self, trust: Trust) -> Result<()> {
        let temp = self.trust_path.with_extension("tmp");
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(&serde_json::to_vec(&trust)?)?;
        file.sync_all()?;
        fs::rename(&temp, &self.trust_path)?;
        self.trust = trust;
        Ok(())
    }
}

#[derive(Debug, Clone, Default)]
pub struct Viewer {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: f32,
    pub mbps: f32,
    pub encode_ms: f32,
    pub device_status: Option<crate::protocol::DeviceStatus>,
    pub pen: PenSupport,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PenSupport {
    #[default]
    Unsupported,
    Ready,
    NeedsSetup,
}

#[derive(Debug, Clone, PartialEq)]
pub enum TransferState {
    Running,
    Done,
    Failed(String),
}

#[derive(Debug, Clone)]
pub struct Transfer {
    pub id: u32,
    pub name: String,
    pub incoming: bool,
    pub size: u64,
    pub done: u64,
    pub state: TransferState,
    pub path: Option<PathBuf>,
}

#[derive(Debug, Default)]
pub struct Status {
    pub error: Option<String>,
    pub pairing: Option<PairingRequest>,
    pub viewer: Option<Viewer>,
    pub transfers: Vec<Transfer>,
    pub cabled_serials: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairingRequest {
    pub id: String,
    pub name: String,
    pub address: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PairingDecision {
    Deny,
    AllowOnce,
    AlwaysAllow,
}

struct PendingPairing {
    id: String,
    reply: Sender<PairingDecision>,
}

pub struct Shared {
    pub settings: Mutex<Settings>,
    status: Mutex<Status>,
    listener: Mutex<Option<TcpListener>>,
    pub discovery: Mutex<Option<std::thread::JoinHandle<()>>>,
    connection: Mutex<Option<TcpStream>>,
    pairing_reply: Mutex<Option<PendingPairing>>,
    pub code: String,
    stopped: AtomicBool,
}

static REQUEST_ID: AtomicU64 = AtomicU64::new(1);

impl Shared {
    pub fn new(settings: Settings, listener: TcpListener, code: String) -> Arc<Self> {
        Arc::new(Self {
            settings: Mutex::new(settings),
            status: Mutex::default(),
            listener: Mutex::new(Some(listener)),
            discovery: Mutex::default(),
            connection: Mutex::default(),
            pairing_reply: Mutex::default(),
            code,
            stopped: AtomicBool::new(false),
        })
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    pub fn status(&self) -> MutexGuard<'_, Status> {
        self.status.lock().unwrap()
    }

    pub fn update_status(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status());
    }

    pub fn update_transfer(&self, id: u32, incoming: bool, f: impl FnOnce(&mut Transfer)) {
        if let Some(t) = self
            .status()
            .transfers
            .iter_mut()
            .find(|t| t.id == id && t.incoming == incoming)
        {
            f(t);
        }
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    pub fn accept(&self) -> std::io::Result<Option<TcpStream>> {
        let listener = self.listener.lock().unwrap();
        listener
            .as_ref()
            .map(|l| l.accept().map(|(stream, _)| stream))
            .transpose()
    }

    pub fn register_connection(&self, stream: &TcpStream) -> Result<bool> {
        let mut connection = self.connection.lock().unwrap();
        if self.is_stopped() {
            return Ok(false);
        }
        *connection = Some(stream.try_clone()?);
        Ok(true)
    }

    pub fn clear_connection(&self) {
        self.connection.lock().unwrap().take();
        let mut status = self.status();
        status.viewer = None;
        status.transfers.clear();
    }

    pub fn disconnect(&self) {
        if let Some(stream) = self.connection.lock().unwrap().as_ref() {
            let _ = stream.shutdown(Shutdown::Both);
        }
        self.cancel_pairing();
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        self.listener.lock().unwrap().take();
        self.disconnect();
        if let Some(worker) = self.discovery.lock().unwrap().take() {
            let _ = worker.join();
        }
    }

    pub fn request_pairing(
        &self,
        name: &str,
        address: String,
    ) -> Option<Receiver<PairingDecision>> {
        let mut pending = self.pairing_reply.lock().unwrap();
        if self.is_stopped() {
            return None;
        }
        let id = REQUEST_ID.fetch_add(1, Ordering::Relaxed).to_string();
        let (reply, receiver) = mpsc::channel();
        *pending = Some(PendingPairing {
            id: id.clone(),
            reply,
        });
        self.status().pairing = Some(PairingRequest {
            id,
            name: name.into(),
            address,
        });
        Some(receiver)
    }

    pub fn answer_pairing(&self, id: &str, decision: PairingDecision) -> bool {
        let mut pending = self.pairing_reply.lock().unwrap();
        if pending.as_ref().is_none_or(|request| request.id != id) {
            return false;
        }
        let sent = pending.take().unwrap().reply.send(decision).is_ok();
        self.status().pairing = None;
        sent
    }

    pub fn cancel_pairing(&self) {
        let mut pending = self.pairing_reply.lock().unwrap();
        pending.take();
        self.status().pairing = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mismatched_or_stale_pairing_request_cannot_approve_a_tablet() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let settings =
            Settings::load(&std::env::temp_dir().join("meshdrop-nonexistent-trust")).unwrap();
        let shared = Shared::new(settings, listener, "123456".into());
        let first = shared
            .request_pairing("Tablet", "192.168.1.3".into())
            .unwrap();
        let stale = shared.status().pairing.as_ref().unwrap().id.clone();
        shared.cancel_pairing();
        assert!(first.try_recv().is_err());
        let second = shared
            .request_pairing("Other tablet", "192.168.1.4".into())
            .unwrap();
        assert!(!shared.answer_pairing(&stale, PairingDecision::AlwaysAllow));
        assert!(second.try_recv().is_err());
        let current = shared.status().pairing.as_ref().unwrap().id.clone();
        assert!(shared.answer_pairing(&current, PairingDecision::AllowOnce));
        assert_eq!(second.try_recv(), Ok(PairingDecision::AllowOnce));
        assert!(!shared.answer_pairing(&current, PairingDecision::AlwaysAllow));
    }
}
