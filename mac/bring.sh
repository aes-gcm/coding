#!/bin/sh
# What the Mac app brings along, into mac/Bring: coding itself, the same files as in a release, and a Node.js for it with npm
# (npx starts MCP servers). Node.js comes from nodejs.org in one known version, and nothing else is let in.
set -eu
cd "$(dirname "$0")"
version=24.24.0
sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
mkdir -p Bring
if [ "$(cat Bring/node/version 2>/dev/null)" != "$version" ]; then
  name="node-v$version-darwin-arm64"
  curl -fL --proto '=https' --silent --show-error -o Bring/node.tar.gz "https://nodejs.org/dist/v$version/$name.tar.gz"
  echo "$sum  Bring/node.tar.gz" | shasum -a 256 -c - >/dev/null || { rm -f Bring/node.tar.gz; echo 'This is not the Node.js that was expected.' >&2; exit 1; }
  rm -rf Bring/node Bring/node.new
  mkdir Bring/node.new
  tar -xzf Bring/node.tar.gz -C Bring/node.new --strip-components 1 "$name/bin" "$name/lib" "$name/LICENSE"
  rm -rf Bring/node.new/lib/node_modules/npm/man Bring/node.new/lib/node_modules/npm/docs Bring/node.new/lib/node_modules/corepack Bring/node.new/bin/corepack Bring/node.tar.gz
  echo "$version" >Bring/node.new/version
  mv Bring/node.new Bring/node
fi
node ../scripts/release.mjs --files "$PWD/Bring/coding"
