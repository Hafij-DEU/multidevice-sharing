#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

native=./native/second-screen
target=${CARGO_TARGET_DIR:-"$PWD/$native/target"}
# Cargo interprets relative CARGO_TARGET_DIR from the caller's working directory.
if [[ $target != /* ]]; then target="$PWD/$target"; fi
cargo build --release --locked --manifest-path "$native/Cargo.toml" --target-dir "$target"
install -Dm755 "$target/release/libmeshdrop_second_screen.so" build/second-screen/meshdrop_second_screen.node
install -m644 "$native/LICENSE" "$native/NOTICE" build/second-screen/
