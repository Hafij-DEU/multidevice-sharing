#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --locked --release --manifest-path phone-login/Cargo.toml
install -Dm755 phone-login/target/release/meshdrop-phone-login build/phone-login/meshdrop-phone-login
install -Dm644 phone-login/meshdrop-phone-login.service build/phone-login/meshdrop-phone-login.service
install -Dm755 phone-login/target/release/libpam_meshdrop_phone.so build/phone-login/libpam_meshdrop_phone.so
