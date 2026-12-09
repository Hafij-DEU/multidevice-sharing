#!/usr/bin/env bash
# Cross-compiles apps/android/rust-core -> app/src/main/jniLibs/arm64-v8a/libmeshdrop_native.so
set -euo pipefail
ANDROID_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUST_DIR="$ANDROID_DIR/rust-core"
OUT_DIR="$ANDROID_DIR/app/src/main/jniLibs/arm64-v8a"
ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK_DIR=$(ls -d "$ANDROID_HOME"/ndk/* 2>/dev/null | sort -V | tail -n 1 || true)
if [ -z "$NDK_DIR" ] || [ ! -d "$NDK_DIR" ]; then
  echo "ERROR: Android NDK not found under $ANDROID_HOME/ndk/" >&2
  exit 1
fi
TOOLCHAIN="$NDK_DIR/toolchains/llvm/prebuilt/linux-x86_64/bin"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$TOOLCHAIN/aarch64-linux-android29-clang"
export CC_aarch64_linux_android="$TOOLCHAIN/aarch64-linux-android29-clang"
export AR_aarch64_linux_android="$TOOLCHAIN/llvm-ar"
export PATH="$HOME/.cargo/bin:$TOOLCHAIN:$PATH"

cd "$RUST_DIR"
cargo build --release --target aarch64-linux-android
mkdir -p "$OUT_DIR"
cp -f "$RUST_DIR/target/aarch64-linux-android/release/libmeshdrop_native.so" "$OUT_DIR/libmeshdrop_native.so"
ls -lh "$OUT_DIR/libmeshdrop_native.so"
