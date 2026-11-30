#!/usr/bin/env bash
# 進み具合のページの声 (src/assets/ の「開始します」と「終了しました」) を作り直す。
#   - VOICEVOX のエンジンを Docker で立て、HTTP の API で合成する。エンジンの版は固定する
#   - 最初の 1 回はイメージ (約 2 GB) を取ってくるので数分かかる
#   - 声は下の VOICES (VOICEVOX のキャラクターとスタイル)。使うときの決まりは live/README.md の「声」
# 使い方: live/scripts/make-voice.sh
set -euo pipefail

readonly IMAGE="voicevox/voicevox_engine:cpu-0.26.2"
readonly PORT=50021
readonly ENGINE="http://127.0.0.1:${PORT}"
# 作る声。"<キャラクター>|<スタイル>|<ファイルの名前に入れる名前>"
readonly VOICES=(
    "ずんだもん|あまあま|zundamon-amaama"
    "四国めたん|ノーマル|metan-normal"
    "四国めたん|あまあま|metan-amaama"
    "雨晴はう|ノーマル|hau-normal"
)
# 作るファイルの名前の頭 (src/assets/<頭>-<声の名前>.wav) と、話す言葉
declare -rA TEXTS=([start]="開始します" [end]="終了しました")
readonly START_TIMEOUT_SECONDS=180

die() {
    echo "エラー: $*" >&2
    exit 1
}

for cmd in docker curl python3; do
    command -v "$cmd" >/dev/null || die "$cmd がありません"
done

out_dir="$(cd "$(dirname "$0")/../src/assets" && pwd)" || die "live/src/assets がありません"

work="$(mktemp -d)"
container=""
cleanup() {
    [[ -z "$container" ]] || docker stop "$container" >/dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

echo "VOICEVOX のエンジン (${IMAGE}) を立てる" >&2
container="$(docker run --rm --detach --publish "127.0.0.1:${PORT}:50021" "$IMAGE")" ||
    die "エンジンを立てられません。docker が動いているか、ポート ${PORT} が空いているかを確かめてください"

waited=0
until curl --silent --fail "${ENGINE}/version" >/dev/null; do
    ((waited < START_TIMEOUT_SECONDS)) || die "エンジンが ${START_TIMEOUT_SECONDS} 秒たっても応えません"
    sleep 1
    waited=$((waited + 1))
done

curl --silent --fail "${ENGINE}/speakers" >"${work}/speakers.json" || die "声の一覧を取れません"
# キャラクターとスタイルの名前から、声の番号を決める
style_id_of() {
    python3 - "${work}/speakers.json" "$1" "$2" <<'PY'
import json
import sys

path, speaker_name, style_name = sys.argv[1:]
with open(path, encoding="utf-8") as file:
    speakers = json.load(file)
ids = [
    style["id"]
    for speaker in speakers
    if speaker["name"] == speaker_name
    for style in speaker["styles"]
    if style["name"] == style_name
]
if len(ids) != 1:
    sys.exit(f"{speaker_name} ({style_name}) が {len(ids)} 個見つかった")
print(ids[0])
PY
}

for voice in "${VOICES[@]}"; do
    IFS="|" read -r speaker_name style_name slug <<<"$voice"
    style_id="$(style_id_of "$speaker_name" "$style_name")" || die "${speaker_name} (${style_name}) の番号を決められません"
    for name in "${!TEXTS[@]}"; do
        text="${TEXTS[$name]}"
        out="${out_dir}/${name}-${slug}.wav"
        curl --silent --fail --request POST --get \
            --data-urlencode "text=${text}" --data-urlencode "speaker=${style_id}" \
            "${ENGINE}/audio_query" >"${work}/query.json" || die "「${text}」の読みを作れません"
        curl --silent --fail --request POST --header "Content-Type: application/json" \
            --data-binary "@${work}/query.json" \
            "${ENGINE}/synthesis?speaker=${style_id}" >"${work}/voice.wav" || die "「${text}」の声を合成できません"
        [[ -s "${work}/voice.wav" ]] || die "合成した「${text}」の声が空です"
        mv "${work}/voice.wav" "$out"
        echo "作った: ${out} (${speaker_name}・${style_name}・番号 ${style_id}・「${text}」)" >&2
    done
done
