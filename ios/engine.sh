#!/bin/sh
# Fetches llama.cpp, which runs models on the phone, into ios/Engine: always this one published build, checked by its sum.
# For a newer one change both lines; the sum is on the page of the release.
set -eu
version=b13664
sum=c9017895293ef04bb4cc9d59860bc1aa243663228aa888bfbc6e1abc53a42b22
cd "$(dirname "$0")"
[ "$(cat Engine/version 2>/dev/null)" = "$version" ] && exit
rm -rf Engine
mkdir -p Engine/new
trap 'rm -rf Engine/new' EXIT
echo "fetching llama.cpp $version"
curl -fsSL --retry 3 -o Engine/new/engine.zip "https://github.com/ggml-org/llama.cpp/releases/download/$version/llama-$version-xcframework.zip"
[ "$(shasum -a 256 Engine/new/engine.zip | cut -d ' ' -f 1)" = "$sum" ] || { echo 'this is not the build of llama.cpp that was expected' >&2; exit 1; }
unzip -q Engine/new/engine.zip 'build-apple/llama.xcframework/ios-arm64/llama.framework/*' -d Engine/new
mv Engine/new/build-apple/llama.xcframework/ios-arm64/llama.framework Engine/
echo "$version" > Engine/version
