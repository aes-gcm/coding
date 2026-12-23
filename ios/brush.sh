#!/bin/sh
# Builds stable-diffusion.cpp, which draws pictures on the phone, into ios/Brush: always from these sources, checked by their
# sums. Nobody publishes it for iPhones. Takes some minutes the first time. For a newer one change all four lines.
set -eu
version=master-1291-6dcded7
sum=acb691e19a1230cdd96bcddab655e30dd97656894b5a8baa7875dc7dd90680a3
ggml=a40bdf1511f543cf722e34be2378e80351c90835
ggmlsum=a2dd7a59a488168662acd72bfdf9538e391ec72d037813797d4aa3421a199a33
cd "$(dirname "$0")"
[ "$(cat Brush/version 2>/dev/null)" = "$version" ] && exit
for t in cmake ninja; do command -v $t >/dev/null || { echo "$t is missing: brew install cmake ninja" >&2; exit 1; }; done
rm -rf Brush
mkdir -p Brush/new/src
trap 'rm -rf Brush/new' EXIT
fetch() {
  curl -fsSL --retry 3 -o "$1" "$2"
  [ "$(shasum -a 256 "$1" | cut -d ' ' -f 1)" = "$3" ] || { echo "$2 is not what was expected" >&2; exit 1; }
}
echo "building stable-diffusion.cpp $version"
fetch Brush/new/src.tgz "https://github.com/leejet/stable-diffusion.cpp/archive/refs/tags/$version.tar.gz" $sum
fetch Brush/new/ggml.tgz "https://github.com/leejet/ggml/archive/$ggml.tar.gz" $ggmlsum
tar xzf Brush/new/src.tgz -C Brush/new/src --strip-components 1
tar xzf Brush/new/ggml.tgz -C Brush/new/src/ggml --strip-components 1
cd Brush/new
cmake -S src -B out -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT=iphoneos -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=26.0 \
  -DSD_BUILD_EXAMPLES=OFF -DSD_WEBP=OFF -DSD_WEBM=OFF -DSD_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_BLAS=OFF \
  -DCMAKE_C_VISIBILITY_PRESET=hidden -DCMAKE_CXX_VISIBILITY_PRESET=hidden > log.txt 2>&1 && ninja -C out >> log.txt 2>&1 || { tail -30 log.txt >&2; exit 1; }
# One library that shows nothing but its own functions: llama.cpp has functions of the same names inside.
f=diffusion.framework
mkdir -p $f/Headers $f/Modules
xcrun -sdk iphoneos clang++ -dynamiclib -arch arm64 -miphoneos-version-min=26.0 -install_name @rpath/$f/diffusion -Wl,-exported_symbol,'_sd_*' -Wl,-dead_strip -Wl,-x \
  -o $f/diffusion $(find out -name '*.a' | sed 's/^/-Wl,-force_load,/') -framework Foundation -framework Metal -framework MetalKit -framework Accelerate
cp src/include/stable-diffusion.h $f/Headers/
printf 'framework module diffusion {\n    header "stable-diffusion.h"\n    export *\n}\n' > $f/Modules/module.modulemap
plutil -create xml1 $f/Info.plist
for p in CFBundleExecutable:diffusion CFBundleIdentifier:io.github.leejet.stable-diffusion CFBundleName:diffusion CFBundlePackageType:FMWK CFBundleShortVersionString:1.0 CFBundleVersion:1 MinimumOSVersion:26.0; do
  plutil -insert "${p%%:*}" -string "${p#*:}" $f/Info.plist
done
plutil -insert CFBundleSupportedPlatforms -json '["iPhoneOS"]' $f/Info.plist
cp src/LICENSE LICENSE.txt
mv $f LICENSE.txt ../
cd ../..
echo "$version" > Brush/version
