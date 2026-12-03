#!/usr/bin/env bash
# Downloads the two open movies into media/ (git-ignored). Safe to re-run: existing files are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p media

fetch() {
  local name=$1 url=$2
  if [[ -s media/$name ]]; then echo "media/$name already present"; return; fi
  echo "downloading $name ..."
  curl -fL --retry 3 --progress-bar -o "media/$name.part" "$url"
  mv "media/$name.part" "media/$name"
}

fetch bbb.mp4 https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4
fetch ed.mp4  https://archive.org/download/ElephantsDream/ed_hd.mp4

echo
echo "Big Buck Bunny (c) 2008 Blender Foundation, CC BY 3.0, peach.blender.org"
echo "Elephants Dream (c) 2006 Orange Open Movie Project / Blender Foundation, CC BY 2.5, orange.blender.org"
