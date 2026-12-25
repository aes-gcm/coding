#!/bin/sh
# Runs the tests of the Mac app: a real window with a real engine, but a model that is not one, and a CODING_HOME, a home
# folder and an installation of their own. Everything lies outside of the Desktop, so that macOS asks for nothing.
set -eu
cd "$(dirname "$0")"
dir=$(mktemp -d "${TMPDIR:-/tmp}/coding-mac-test.XXXXXX")
model=
# Sessions are processes of their own and would stay for a minute.
trap '[ -z "$model" ] || { kill "$model" && wait "$model"; } 2>/dev/null || true; for f in "$dir"/home/live/*.json; do [ ! -f "$f" ] || kill "$(node -p "JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).pid" "$f")" 2>/dev/null || true; done; rm -rf "$dir"' EXIT
sh build.sh project >/dev/null
sh bring.sh >/dev/null
mkdir -p "$dir/app" "$dir/home" "$dir/user" "$dir/work" "$dir/repo/mac/Tests" "$dir/repo/test"
cp -cR Bring/node Bring/coding "$dir/app/"
cp Tests/model.mjs "$dir/repo/mac/Tests/"
cp ../test/fake-model.mjs "$dir/repo/test/"
"$dir/app/node/bin/node" "$dir/repo/mac/Tests/model.mjs" >"$dir/model" &
model=$!
while [ ! -s "$dir/model" ]; do sleep 0.1; done
export TEST_RUNNER_HOME="$dir/user" TEST_RUNNER_CODING_HOME="$dir/home" TEST_RUNNER_CODING_QUIET=1 TEST_RUNNER_CODING_KEEP_ENVIRONMENT=1 TEST_RUNNER_CODING_NO_UPDATE=1 \
  TEST_RUNNER_CODING_REMOTE_AS_CHILD=1 TEST_RUNNER_CODING_INSTALL_ROOT="$dir/installed" TEST_RUNNER_CODING_INSTALL_BIN="$dir/bin" \
  TEST_RUNNER_CODING_ENGINE="[\"$dir/app/node/bin/node\",\"$dir/app/coding/bin/coding.js\"]" TEST_RUNNER_CODING_TEST_MODEL="$(cat "$dir/model")" TEST_RUNNER_CODING_TEST_WORK="$dir/work"
nice -n 10 xcodebuild test -project coding.xcodeproj -scheme coding -destination 'platform=macOS,arch=arm64' -derivedDataPath "${DERIVED:-$PWD/build/test}" -jobs 4 >"$dir/log" 2>&1 && ok=0 || ok=1
# The size of windows is kept by macOS for each home; that of this one is gone.
find "$HOME/Library/Preferences" -maxdepth 1 -name 'io.github.aes-gcm.coding.mac.[0-9]*.plist' -newer "$dir/model" -delete 2>/dev/null || true
grep -E 'error:|✘|↳|Test run with|TEST (SUCCEEDED|FAILED)' "$dir/log" | cut -c1-900 | sort -u
exit $ok
