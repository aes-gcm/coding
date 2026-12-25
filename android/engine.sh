#!/bin/sh
# Builds llama.cpp, which runs models on the phone, into android/Engine: always these sources (the same version as in
# ios/engine.sh), checked by their sum, for 64-bit ARM. Only when they or app/src/main/cpp have changed. For a newer one change both
# lines.
#
# Needs the NDK (28 or newer: ANDROID_NDK_HOME, or in the SDK), cmake and ninja. Without them the app is built all the same, and does
# not offer models on the phone.
set -eu
version=b13664
sum=56c66609346994f7e5fb5872a87eff48779d10b727b1daa48bf8573e0bffd790
cd "$(dirname "$0")"
stamp="$version $(cat app/src/main/cpp/* | shasum -a 256 | cut -d ' ' -f 1)"
[ "$(cat Engine/version 2>/dev/null)" = "$stamp" ] && exit

sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ndk="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* 2>/dev/null | sort -V | tail -1)}"
if [ ! -e "$ndk/build/cmake/android.toolchain.cmake" ] || ! command -v cmake >/dev/null || ! command -v ninja >/dev/null; then
  echo "without models on the phone: there is no NDK, cmake or ninja" >&2
  exit
fi

rm -rf Engine
mkdir -p Engine/work/llama Engine/lib/arm64-v8a
trap 'rm -rf Engine/work' EXIT
echo "building llama.cpp $version, this takes some minutes"
curl -fsSL --retry 3 -o Engine/work/llama.tar.gz "https://github.com/ggml-org/llama.cpp/archive/refs/tags/$version.tar.gz"
[ "$(shasum -a 256 Engine/work/llama.tar.gz | cut -d ' ' -f 1)" = "$sum" ] || { echo 'these are not the sources of llama.cpp that were expected' >&2; exit 1; }
tar xzf Engine/work/llama.tar.gz -C Engine/work/llama --strip-components 1
cmake -S app/src/main/cpp -B Engine/work/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DLLAMA_SOURCES="$PWD/Engine/work/llama" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-31 -DANDROID_STL=c++_shared >Engine/work/cmake.log 2>&1 || { tail -20 Engine/work/cmake.log >&2; exit 1; }
nice -n 10 ninja -C Engine/work/build -j 4 engine $(ninja -C Engine/work/build -t targets all | sed -n 's/^\(ggml-cpu-[a-z0-9_.]*\): phony$/\1/p' | grep -v -e '-feats$') >Engine/work/ninja.log 2>&1 || { tail -20 Engine/work/ninja.log >&2; exit 1; }
find Engine/work/build -name '*.so' -exec cp {} Engine/lib/arm64-v8a/ \;
cp "$ndk"/toolchains/llvm/prebuilt/*/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so Engine/lib/arm64-v8a/
"$ndk"/toolchains/llvm/prebuilt/*/bin/llvm-strip --strip-unneeded Engine/lib/arm64-v8a/*.so
echo "$stamp" > Engine/version
