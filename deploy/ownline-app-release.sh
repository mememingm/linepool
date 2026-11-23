#!/usr/bin/env bash
# Publish a new OwnLine Android build so installed apps offer it (in-app update, see apps/ownline_app/lib/ui/update_sheet.dart).
#
# Run from the repository root after building the 64-bit-only APK in apps/ownline_app:
#   flutter build apk --release --target-platform android-arm64
# then:
#   bash deploy/ownline-app-release.sh <notes-file> [min-version-code]
#
#   notes-file        plain text shown in the update sheet (what changed, in the customer's words)
#   min-version-code  optional: installs below this versionCode must update before they can be used.
#                     Leave it out (0) for an ordinary update; set it only when old apps would break.
#
# Version name/code come from the built APK itself (pubspec.yaml `version: x.y.z+code`), so bump pubspec first.
# The APK must be signed with the release key (android/key.properties); phones refuse updates signed differently.
# 64-bit (arm64) only since 0.6.2 (user decision 2026-11-23): ~20 MB instead of ~55 MB, so the upload here
# (~40 KB/s to the server) and customers' in-app downloads are much faster. Old 32-bit-only phones are not supported.
set -euo pipefail

NOTES=${1:?notes file}
MIN=${2:-0}
HOST=${OWNLINE_HOST:-ubuntu@43.153.7.111}
APK=apps/ownline_app/build/app/outputs/flutter-apk/app-release.apk
DIR=/srv/ownline/downloads/android
BASE=https://www.mime.monster/download/android

BT=$(ls -d "$HOME"/AppData/Local/Android/Sdk/build-tools/* | sort -V | tail -1)
BADGE=$("$BT/aapt2" dump badging "$APK" | head -1)
CODE=$(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$BADGE")
NAME=$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" <<<"$BADGE")
[[ -n "$CODE" && -n "$NAME" ]] || { echo "cannot read version from $APK" >&2; exit 1; }
[[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ && "$MIN" =~ ^[0-9]+$ ]] || { echo "invalid APK version name or minimum version code" >&2; exit 1; }
"$BT/apksigner.bat" verify --print-certs "$APK" | grep -q "CN=OwnLine" || { echo "APK is not signed with the OwnLine release key" >&2; exit 1; }

# The app's own code (libapp.so / libflutter.so) must exist for arm64 only; some plugins still bundle tiny helper
# libraries for other ABIs, which are harmless without it.
python -c 'import sys,zipfile; abis={n.split("/")[1] for n in zipfile.ZipFile(sys.argv[1]).namelist() if n.startswith("lib/") and n.split("/")[-1] in ("libapp.so","libflutter.so")}; sys.exit(0 if abis=={"arm64-v8a"} else "APK app code must be arm64-v8a only, found: %s (build with --target-platform android-arm64)" % sorted(abis))' "$APK"

SHA=$(sha256sum "$APK" | cut -d' ' -f1)
FILE="OwnLine-$NAME-$CODE.apk"
JSON=$(python -c 'import json,sys; print(json.dumps({"versionCode":int(sys.argv[1]),"versionName":sys.argv[2],"url":sys.argv[3],"sha256":sys.argv[4],"minVersionCode":int(sys.argv[5]),"notes":open(sys.argv[6],encoding="utf-8").read().strip()},ensure_ascii=True,indent=2))' \
  "$CODE" "$NAME" "$BASE/$FILE" "$SHA" "$MIN" "$NOTES")

echo "Publishing $NAME ($CODE), min $MIN, sha256 $SHA"
STAGE=$(ssh "$HOST" 'mktemp -d /tmp/ownline-release.XXXXXXXX')
trap 'ssh "$HOST" "rm -rf -- $STAGE"' EXIT
scp -q "$APK" "$HOST:$STAGE/release.apk"
printf '%s\n' "$JSON" | ssh "$HOST" "cat > $STAGE/latest.json"
ssh "$HOST" "sudo bash -s -- '$DIR' '$STAGE' '$FILE' '$CODE' '$MIN' '$SHA'" <<'REMOTE'
set -euo pipefail
dir=$1 stage=$2 file=$3 code=$4 minimum=$5 sha=$6
install -d -m 755 "$dir"
exec 9>"$dir/.publish.lock"
flock 9
python3 - "$dir/latest.json" "$code" "$minimum" <<'PYTHON'
import json
import pathlib
import sys

manifest = pathlib.Path(sys.argv[1])
code, minimum = map(int, sys.argv[2:])
if not 0 <= minimum <= code:
    sys.exit('minimum version code must be between zero and the release version code')
if manifest.exists() and code <= json.loads(manifest.read_text())['versionCode']:
    sys.exit('version code must exceed the published version')
PYTHON
[[ ! -e "$dir/$file" ]] || { echo "APK already exists: $file" >&2; exit 1; }
printf '%s  %s\n' "$sha" "$stage/release.apk" | sha256sum --check --status
# Complete the immutable APK before making either published pointer refer to it.
install -m 644 "$stage/release.apk" "$dir/$file.new"
mv -T "$dir/$file.new" "$dir/$file"
ln -sfn "$file" "$dir/OwnLine-latest.apk.new"
mv -Tf "$dir/OwnLine-latest.apk.new" "$dir/OwnLine-latest.apk"
install -m 644 "$stage/latest.json" "$dir/latest.json.new"
mv -Tf "$dir/latest.json.new" "$dir/latest.json"
REMOTE
curl -fsS "$BASE/latest.json?t=$(date +%s)"
echo
echo "Done. Fixed download link for first installs: $BASE/OwnLine-latest.apk"
