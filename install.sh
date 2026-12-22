#!/bin/sh
# Installs coding on macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/aes-gcm/coding/main/install.sh | sh
# It goes into ~/.local/share/coding, the command into ~/.local/bin. No administrator rights are needed.
# Node.js 22.19 or newer is used when it is there; otherwise one is downloaded from nodejs.org, for coding alone.
set -eu

main() {
  base="${CODING_INSTALL_BASE:-https://github.com/aes-gcm/coding/releases}"
  root="${CODING_INSTALL_ROOT:-$HOME/.local/share/coding}"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  node=""
  for n in "$(command -v node 2>/dev/null || true)" "$root/node/bin/node"; do
    if [ -n "$n" ] && [ -x "$n" ] && "$n" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 19) ? 0 : 1)' 2>/dev/null; then
      node="$n"
      break
    fi
  done
  [ -n "$node" ] || bring_node

  fetch "$base/latest/download/install.mjs" "$tmp/install.mjs"
  CODING_NODE="$node" "$node" "$tmp/install.mjs"
}

say_and_stop() {
  echo "$1" >&2
  exit 1
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 -o "$2" "$1" || say_and_stop "Could not download $1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1" || say_and_stop "Could not download $1"
  else
    say_and_stop "curl or wget is needed."
  fi
}

bring_node() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) say_and_stop "This system is not supported. On Windows use install.ps1." ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) say_and_stop "Install Node.js 22.19 or newer first: https://nodejs.org" ;;
  esac
  # An Intel shell on an Apple chip.
  if [ "$os" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
  dist="https://nodejs.org/dist/latest-v24.x"
  echo "Downloading Node.js…"
  fetch "$dist/SHASUMS256.txt" "$tmp/sums"
  file="$(sed -n "s/^[0-9a-f]\{64\}  \(node-v[0-9.]*-$os-$arch\.tar\.gz\)\$/\1/p" "$tmp/sums" | head -n 1)"
  [ -n "$file" ] || say_and_stop "nodejs.org has no Node.js for $os $arch. Install it first: https://nodejs.org"
  fetch "$dist/$file" "$tmp/$file"
  (
    cd "$tmp"
    grep "  $file\$" sums >sum
    if command -v shasum >/dev/null 2>&1; then shasum -a 256 -c sum >/dev/null; else sha256sum -c sum >/dev/null; fi
  ) || say_and_stop "The download of Node.js is damaged. Try again."
  mkdir -p "$root"
  rm -rf "$root/node.new"
  mkdir "$root/node.new"
  tar -xzf "$tmp/$file" -C "$root/node.new" --strip-components 1
  rm -rf "$root/node"
  mv "$root/node.new" "$root/node"
  node="$root/node/bin/node"
  "$node" --version >/dev/null 2>&1 || say_and_stop "The downloaded Node.js does not run here. Install Node.js 22.19 or newer: https://nodejs.org"
}

# Everything is in functions: a download that was cut off in the middle does nothing.
main
