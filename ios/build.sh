#!/bin/sh
# Builds the iPhone app.
#   ios/build.sh            ios/build/coding.ipa, for a signing app with a certificate of one's own
#   ios/build.sh project    only the Xcode project, to open it and run the app from there
#   BUNDLE_ID=… ios/build.sh   for a certificate that is for one bundle identifier only (docs/IPHONE.md)
set -eu
cd "$(dirname "$0")"
command -v xcodegen >/dev/null || { echo 'xcodegen is missing: brew install xcodegen' >&2; exit 1; }
node assets.mjs
sh engine.sh
sh brush.sh
xcodegen -q
[ "${1:-}" = project ] && { echo "made ios/coding.xcodeproj"; exit; }
version=$(node -p "require('../package.json').version")
rm -rf build/Payload build/coding.ipa
xcodebuild -project coding.xcodeproj -target coding -configuration Release -sdk iphoneos -quiet \
  PRODUCT_BUNDLE_IDENTIFIER="${BUNDLE_ID:-io.github.aes-gcm.coding}" MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$(date -u +%Y%m%d%H%M)" CODE_SIGNING_ALLOWED=NO SYMROOT="$PWD/build/out" OBJROOT="$PWD/build/obj"
mkdir -p build/Payload
cp -R build/out/Release-iphoneos/coding.app build/Payload/
# Signed by nobody: it leaves room for a real signature, which some signing apps need to find there.
for f in build/Payload/coding.app/Frameworks/*.framework; do codesign --force --sign - --timestamp=none "$f"; done
codesign --force --sign - --timestamp=none build/Payload/coding.app
(cd build && zip -qry coding.ipa Payload && rm -rf Payload)
echo "built ios/build/coding.ipa ($version)"
