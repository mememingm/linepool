#!/usr/bin/env bash
# Publish a new Duplex Android build to noonping.com so installed Duplex apps auto-offer OTA updates.
# Strictly isolated from OwnLine (/srv/duplex/downloads/android only; never touches /srv/ownline).
#
# Build first (from apps/ownline_app):
#   DUPLEX_APP=1 flutter build apk --release --target-platform android-arm64 -t lib/main_duplex.dart
# Then publish (from repo root):
#   bash deploy/duplex-app-release.sh <notes-file> [min-version-code]
set -euo pipefail

NOTES=${1:?notes file}
MIN=${2:-0}
HOST=${DUPLEX_HOST:-root@8.218.73.2}
APK=apps/ownline_app/build/app/outputs/flutter-apk/app-release.apk
DIR=/srv/duplex/downloads/android
BASE=https://noonping.com/download/android

BT=$(ls -d "$HOME"/AppData/Local/Android/Sdk/build-tools/* | sort -V | tail -1)
BADGE=$("$BT/aapt2" dump badging "$APK" | head -1)
PKG=$(sed -n "s/.*package: name='\([^']*\)'.*/\1/p" <<<"$BADGE")
CODE=$(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$BADGE")
NAME=$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" <<<"$BADGE")
[[ "$PKG" == "com.noonping.app" ]] || { echo "APK package must be com.noonping.app (found: $PKG). Build with DUPLEX_APP=1" >&2; exit 1; }
[[ -n "$CODE" && -n "$NAME" ]] || { echo "cannot read version from $APK" >&2; exit 1; }
[[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ && "$MIN" =~ ^[0-9]+$ ]] || { echo "invalid APK version name or minimum version code" >&2; exit 1; }

python -c 'import sys,zipfile; abis={n.split("/")[1] for n in zipfile.ZipFile(sys.argv[1]).namelist() if n.startswith("lib/") and n.split("/")[-1] in ("libapp.so","libflutter.so")}; sys.exit(0 if abis=={"arm64-v8a"} else "APK app code must be arm64-v8a only, found: %s" % sorted(abis))' "$APK"

SHA=$(sha256sum "$APK" | cut -d' ' -f1)
FILE="NoonPing-$NAME-$CODE.apk"
JSON=$(python -c 'import json,sys; print(json.dumps({"versionCode":int(sys.argv[1]),"versionName":sys.argv[2],"url":sys.argv[3],"sha256":sys.argv[4],"minVersionCode":int(sys.argv[5]),"notes":open(sys.argv[6],encoding="utf-8").read().strip()},ensure_ascii=True,indent=2))' \
  "$CODE" "$NAME" "$BASE/$FILE" "$SHA" "$MIN" "$NOTES")

echo "Publishing Duplex $NAME ($CODE), min $MIN, sha256 $SHA"
STAGE=$(ssh "$HOST" 'mktemp -d /tmp/duplex-release.XXXXXXXX')
trap 'ssh "$HOST" "rm -rf -- $STAGE"' EXIT
scp "$APK" "$HOST:$STAGE/release.apk"
printf '%s\n' "$JSON" | ssh "$HOST" "cat > $STAGE/latest.json"
ssh "$HOST" "bash -s -- '$DIR' '$STAGE' '$FILE' '$CODE' '$MIN' '$SHA'" <<'REMOTE'
set -euo pipefail
dir=$1 stage=$2 file=$3 code=$4 minimum=$5 sha=$6
install -d -m 755 "$dir"
exec 9>"$dir/.publish.lock"
flock 9
python3 - "$dir/latest.json" "$code" "$minimum" <<'PYTHON'
import json, pathlib, sys
manifest = pathlib.Path(sys.argv[1])
code, minimum = map(int, sys.argv[2:])
if not 0 <= minimum <= code:
    sys.exit('minimum version code must be between zero and the release version code')
if manifest.exists() and code < json.loads(manifest.read_text())['versionCode']:
    sys.exit('version code must not be lower than the published version')
PYTHON
printf '%s  %s\n' "$sha" "$stage/release.apk" | sha256sum --check --status
install -m 644 "$stage/release.apk" "$dir/$file.new"
mv -T "$dir/$file.new" "$dir/$file"
ln -sfn "$file" "$dir/NoonPing-latest.apk.new"
mv -Tf "$dir/NoonPing-latest.apk.new" "$dir/NoonPing-latest.apk"
install -m 644 "$stage/latest.json" "$dir/latest.json.new"
mv -Tf "$dir/latest.json.new" "$dir/latest.json"
REMOTE
curl -fsS "$BASE/latest.json?t=$(date +%s)"
echo
echo "Done. Fixed download link: $BASE/NoonPing-latest.apk"
