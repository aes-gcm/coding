#!/bin/sh
# Builds the Mac app.
#   mac/build.sh            mac/build/coding.dmg: open it, and drag coding to Applications
#   mac/build.sh project    only the Xcode project, to open it and run the app from there
# It needs Xcode 26, Node.js and xcodegen (brew install xcodegen), and `npm install` once in the repository.
set -eu
cd "$(dirname "$0")"
command -v xcodegen >/dev/null || { echo 'xcodegen is missing: brew install xcodegen' >&2; exit 1; }
[ -d ../node_modules ] || { echo 'First: npm install' >&2; exit 1; }
node ../ios/assets.mjs
mkdir -p Made
iconutil -c icns -o Made/coding.icns ../design/icons/macos.iconset
xcodegen -q
[ "${1:-}" = project ] && { echo "made mac/coding.xcodeproj"; exit; }
sh bring.sh
version=$(node -p "require('../package.json').version")
rm -rf build/out/Release build/image build/coding.dmg
nice -n 10 xcodebuild -project coding.xcodeproj -target coding -configuration Release -jobs 4 -quiet \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$(date -u +%Y%m%d%H%M)" SYMROOT="$PWD/build/out" OBJROOT="$PWD/build/obj"
app=build/image/coding.app
mkdir -p build/image
cp -R build/out/Release/coding.app "$app"
# -c: on the same disk a copy takes no room.
cp -cR Bring/node Bring/coding "$app/Contents/Resources/"
# Node.js keeps the signature of its makers, with the rights that its compiler needs. The app is signed by nobody (docs/MACOS.md).
codesign --verify --strict "$app/Contents/Resources/node/bin/node"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"
ln -s /Applications build/image/Applications
hdiutil create -quiet -volname coding -srcfolder build/image -fs APFS -format ULFO -ov build/coding.dmg
rm -rf build/image
echo "built mac/build/coding.dmg ($version, $(du -h build/coding.dmg | cut -f1 | tr -d ' '))"
