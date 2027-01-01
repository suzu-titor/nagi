#!/usr/bin/env bash
# Tiny synthetic clips. Test audio separately so a silent video cannot pass for AAC.
set -euo pipefail
mkdir -p "$1"
cd "$1"
video() {
  ffmpeg -nostdin -loglevel error -f lavfi -i 'testsrc2=s=96x64:r=12:d=1' \
    -threads 2 -an -c:v "$1" "$2"
}
audio() {
  ffmpeg -nostdin -loglevel error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=1' \
    -threads 2 -vn -c:a "$1" "$2"
}
video libx264 h264.mp4
video libvpx-vp9 vp9.webm
video libaom-av1 av1.webm
audio aac aac.m4a
audio libopus opus.webm
audio libmp3lame mp3.mp3
