#!/bin/sh
# Builds the app: android/build.sh makes android/build/coding.apk.
#
# It is signed with the key that ~/.config/coding-release/android.properties names (or CODING_ANDROID_KEYS). A phone takes a new
# version only from the same key. Without one a debug version is built, for trying it out.
#
# Needs a JDK (21) and the Android SDK (ANDROID_HOME, or where Android Studio puts it).
set -eu
cd "$(dirname "$0")"

if [ -z "${JAVA_HOME:-}" ]; then
  for j in /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home /usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home "/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    [ -x "$j/bin/java" ] && export JAVA_HOME="$j" && break
  done
fi
if [ ! -e local.properties ] && [ -z "${ANDROID_HOME:-}" ]; then
  for s in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do [ -d "$s" ] && export ANDROID_HOME="$s" && break; done
fi

[ -e engine.sh ] && ./engine.sh
kind=debug
[ -e "${CODING_ANDROID_KEYS:-$HOME/.config/coding-release/android.properties}" ] && kind=release
case $kind in release) task=assembleRelease ;; *) task=assembleDebug ;; esac
nice -n 10 ./gradlew --quiet ":app:$task"
mkdir -p build
cp "app/build/outputs/apk/$kind/app-$kind.apk" build/coding.apk
echo "android/build/coding.apk ($kind)"
