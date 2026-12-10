//! Answers WiFi discovery broadcasts from the Android app.

use std::net::UdpSocket;
use std::sync::Arc;
use std::thread;

use crate::protocol::{DISCOVERY_PORT, DISCOVERY_QUERY};
use crate::state::Shared;

pub fn bind() -> std::io::Result<UdpSocket> {
    let socket = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT))?;
    socket.set_read_timeout(Some(std::time::Duration::from_millis(160)))?;
    Ok(socket)
}

pub fn spawn(
    shared: Arc<Shared>,
    socket: UdpSocket,
    tcp_port: u16,
) -> std::io::Result<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name("discovery".into())
        .spawn(move || {
            let reply = format!("SMON_HOST {tcp_port} {}", host_name());
            log::info!("WiFi discovery listening on UDP {DISCOVERY_PORT}");
            let mut buf = [0u8; 64];
            while !shared.is_stopped() {
                match socket.recv_from(&mut buf) {
                    Ok((n, from))
                        if buf[..n].starts_with(DISCOVERY_QUERY) && !shared.is_stopped() =>
                    {
                        log::debug!("discovery query from {from}");
                        let _ = socket.send_to(reply.as_bytes(), from);
                    }
                    Ok(_) => {}
                    Err(e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) => {}
                    Err(e) => {
                        log::warn!("discovery socket error: {e}");
                        break;
                    }
                }
            }
        })
}

pub fn host_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "MeshDrop".into())
        .replace(char::is_whitespace, "-")
}
