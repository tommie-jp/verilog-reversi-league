#!/usr/bin/env bash
# scripts/ の試験。一時ディレクトリに git のリポジトリを作り、必要なものを写して動かす。
# gh と本家を使う submit.sh・pr-status.sh・sync.sh は試さない。
#
# 使い方: tests/scripts-test.sh
# 要るもの: git・verilator・yosys・python3・C++ コンパイラ
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

passed=0
failed=0

ok() {
    echo "ok   - $1"
    passed=$((passed + 1))
}

ng() {
    echo "FAIL - $1"
    failed=$((failed + 1))
}

# 条件 (コマンド) が成り立つはず
expect_true() {
    local name="$1"
    shift
    if "$@"; then ok "$name"; else ng "$name"; fi
}

# 成功するはずのコマンド
expect_success() {
    local name="$1"
    shift
    if "$@" >"$work/out.log" 2>&1; then ok "$name"; else ng "$name" && cat "$work/out.log"; fi
}

# 失敗し、出力に決まった文字列が出るはずのコマンド
expect_failure() {
    local name="$1" want="$2"
    shift 2
    if "$@" >"$work/out.log" 2>&1; then
        ng "$name (成功してしまった)"
    elif grep -qF -- "$want" "$work/out.log"; then
        ok "$name"
    else
        ng "$name (「$want」が出ない)" && cat "$work/out.log"
    fi
}

# 一時のリポジトリを用意する
repo="$work/repo"
mkdir -p "$repo"
cp -r "$repo_root"/{scripts,league,harness,examples,.gitignore} "$repo/"
git -C "$repo" init --quiet --initial-branch=main
git -C "$repo" add .
git -C "$repo" -c user.name=test -c user.email=test@example.com commit --quiet -m "init"
cd "$repo"

# 試験は一時ディレクトリのリポジトリで動かすので、作ったプログラムの置き場所は決まりどおり (build/) にする
unset BUILD_DIR
export ME="alice"
entry="entries/$ME"
config="$entry/league.toml"

# new-entry.sh
expect_success "new-entry: ブランチと置き場所を作る" scripts/new-entry.sh
expect_true "new-entry: entry/$ME に移る" [ "$(git branch --show-current)" = "entry/$ME" ]
expect_true "new-entry: 見本の CPU を写す" [ -f "$entry/01-verilog-legal-min/src/reversi_top.v" ]
expect_true "new-entry: league.toml で 01-verilog-legal-min を出す" grep -qF "[cpus.01-verilog-legal-min]" "$config"
echo "// 自分で書いた" >>"$entry/01-verilog-legal-min/src/reversi_top.v"
expect_success "new-entry: 2 回目も通る" scripts/new-entry.sh
expect_true "new-entry: 既にあるファイルを上書きしない" grep -qF "自分で書いた" "$entry/01-verilog-legal-min/src/reversi_top.v"
expect_failure "new-entry: ID の形でないものを断る" "GitHub ID の形ではありません" env ME="../evil" scripts/new-entry.sh

# versions.sh
expect_success "versions: OS と道具の版を出す" scripts/versions.sh
expect_true "versions: Verilator と Yosys の版が出る" grep -qzE 'Verilator: +Verilator [0-9].*Yosys: +Yosys [0-9]' "$work/out.log"

# versions.sh --check: CI の版の記録と比べる
actual_yosys=$(yosys -V | awk '{print $2; exit}')
echo "yosys=$actual_yosys" >"$work/same.txt"
echo "yosys=0.0-wrong" >"$work/other.txt"
# CI の中で試験を動かしても同じ結果になるように、GITHUB_ACTIONS は試験ごとに決める
expect_success "versions: 記録と同じなら警告を出さない" env -u GITHUB_ACTIONS CI_VERSIONS_FILE="$work/same.txt" scripts/versions.sh --check
expect_true "versions: 記録と同じと出る" grep -qF "CI の版の記録 (docker/ci-versions.txt) と同じ" "$work/out.log"
expect_true "versions: 同じなら警告の行が無い" bash -c "! grep -qF '警告' '$work/out.log'"
expect_success "versions: 記録と違っても止まらない" env -u GITHUB_ACTIONS CI_VERSIONS_FILE="$work/other.txt" scripts/versions.sh --check
expect_true "versions: 記録と違えば警告を出す" grep -qF "警告: yosys の版が CI の記録と違います (ここ: $actual_yosys、記録: 0.0-wrong)" "$work/out.log"
expect_success "versions: CI の中では注釈にする" env GITHUB_ACTIONS=true CI_VERSIONS_FILE="$work/other.txt" scripts/versions.sh --check
expect_true "versions: 注釈の形で出る" grep -qF "::warning title=道具の版が記録と違う::yosys" "$work/out.log"
expect_failure "versions: 知らない引数を断る" "使い方" scripts/versions.sh --bad

# check.sh (見本の CPU のまま、最後まで通る)
expect_success "check: 見本の CPU のまま通る" scripts/check.sh
expect_true "check: 結果の表を出す" grep -qF "### $ME/01-verilog-legal-min" "$work/out.log"
expect_true "check: 道具の版を出す" grep -qF "== OS と道具の版" "$work/out.log"
expect_true "check: LUT の数を出す" grep -qE '^LUT: [0-9]+ / 8640$' "$work/out.log"
expect_true "check: 作ったプログラムは git に入らない" [ -z "$(git status --porcelain -- build)" ]

# new-cpu.sh と、対戦に出す数の上限
expect_success "new-cpu: 2 つ目を作る" scripts/new-cpu.sh v2
expect_success "new-cpu: 自分の CPU から写して 3 つ目を作る" scripts/new-cpu.sh --from 01-verilog-legal-min v3
expect_success "new-cpu: 4 つ目を作る" scripts/new-cpu.sh v4
expect_true "new-cpu: 3 つ目までは active = true" [ "$(python3 -m league.entries active "$ME" | tr '\n' ' ')" = "01-verilog-legal-min v2 v3 " ]
expect_true "new-cpu: 4 つ目は active = false" grep -qzF $'[cpus.v4]\nactive = false' "$config"
expect_failure "new-cpu: 同じ名前を断る" "もうあります" scripts/new-cpu.sh v2
expect_failure "new-cpu: 使えない名前を断る" "使えません" scripts/new-cpu.sh "Bad Name"
expect_success "new-cpu: 大文字の入った名前で作る" scripts/new-cpu.sh Upper-Case

cp "$config" "$work/league.toml"
sed -i 's/active = false/active = true/' "$config"
expect_failure "設定: active = true が 4 つなら断る" "3 個までにして" scripts/check.sh
cp "$work/league.toml" "$config"
expect_success "設定: 1 つを false に戻せば通る" python3 -m league.entries check "$ME"

# lint.sh
expect_success "lint: CPU 名を指定して通る" scripts/lint.sh v2
expect_success "lint: ほかのディレクトリから実行しても通る" bash -c "cd entries && ../scripts/lint.sh v2"
expect_failure "lint: 置き場所が無い CPU を断る" "がありません" scripts/lint.sh nothing

src="$entry/v2/src/reversi_top.v"
cp "$src" "$work/good.v"
# $fopen は展開せず、そのままの文字として入れる
# shellcheck disable=SC2016
sed -i 's/^endmodule/    initial $fopen("x");\nendmodule/' "$src"
expect_failure "lint: \$fopen を断る" "使えません" scripts/lint.sh v2
cp "$work/good.v" "$src"
sed -i 's/^endmodule/    wire [1:0] wide = uart_rx;  \/\/ 幅が合わない (WIDTHEXPAND の警告)\nendmodule/' "$src"
expect_failure "lint: Verilator の警告を断る" "Verilator の lint に通りません" scripts/lint.sh v2
cp "$work/good.v" "$src"

# synth.sh
expect_success "synth: 見本の CPU は収まる" scripts/synth.sh v2
expect_failure "synth: LUT の上限を超えたら断る" "を超えています" env LUT_LIMIT=10 scripts/synth.sh v2
expect_true "synth: 途中のファイルを残さない" [ -z "$(git status --porcelain -- . ':!entries' ':!build')" ]

# 見本の 02-darkriscv-legal-min (C で書いたプログラムを DarkRISC-V で動かす CPU)
dark="$entry/dark"
expect_failure "new-cpu: 無い見本を断る" "がありません" scripts/new-cpu.sh --example ../entries dark
expect_success "new-cpu: 見本を選んで作る" scripts/new-cpu.sh --example 02-darkriscv-legal-min dark
expect_success "darkriscv: lint に通る" scripts/lint.sh dark
expect_success "darkriscv: 収まる" scripts/synth.sh dark
expect_true "darkriscv: ROM と RAM がブロック RAM に載る" grep -qE '^ブロック RAM: [1-9][0-9]* / 26$' "$work/out.log"
expect_failure "synth: ブロック RAM の上限を超えたら断る" "を超えています" env BSRAM_LIMIT=1 scripts/synth.sh dark
expect_success "darkriscv: 見本の 01-verilog-legal-min と同じ相手と打つ" scripts/match.sh -o ref/greedy -o ref/random dark 01-verilog-legal-min
same_moves() {
    python3 - "build/$ME/match.json" <<'EOF'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    games = json.load(f)["games"]
half = len(games) // 2
sys.exit(0 if half > 0 and all(a["moves"] == b["moves"] for a, b in zip(games[:half], games[half:])) else 1)
EOF
}
expect_true "darkriscv: 見本の 01-verilog-legal-min と 1 手残らず同じ手を打つ" same_moves
# 棋譜には手ごとの時間 (マイクロ秒) が残る。Verilog の CPU の手は正の数、参考の相手の手は null (クロックを数えない)
times_recorded() {
    python3 - "build/$ME/match.json" <<'EOF'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    data = json.load(f)
hdl = {name for name, kind in data["players"].items() if kind == "hdl"}
ok = data["version"] == 4 and len(data["games"]) > 0
for game in data["games"]:
    ok = ok and len(game["times_us"]) == game["plies"] > 0
    for number, time in enumerate(game["times_us"]):
        mover = game["black"] if number % 2 == 0 else game["white"]
        ok = ok and (isinstance(time, int) and 0 < time < 60_000_000 if mover in hdl else time is None)
sys.exit(0 if ok else 1)
EOF
}
expect_true "match: 棋譜に手ごとの時間が残る" times_recorded
# 時間は考える時間だけ。返事を UART で送る時間 (PA+CR+LF の 4 バイトで 343 µs) は入らない。
# 回路で手を探す 01-verilog-legal-min は、どの手も 100 µs より短い
think_time_only() {
    python3 - "build/$ME/match.json" "$ME/01-verilog-legal-min" <<'EOF'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    games = json.load(f)["games"]
times = [
    time
    for game in games
    for number, time in enumerate(game["times_us"])
    if (game["black"] if number % 2 == 0 else game["white"]) == sys.argv[2]
]
sys.exit(0 if times and max(times) < 100 else 1)
EOF
}
expect_true "match: 時間に返事を送る時間が入らない" think_time_only
cp "build/$ME/match.json" "$work/first-match.json"
expect_success "match: もう 1 回打つ" scripts/match.sh -o ref/greedy -o ref/random dark 01-verilog-legal-min
expect_true "match: 時間も毎回同じになる" cmp -s "$work/first-match.json" "build/$ME/match.json"
# fw/main.c から rom.v を作り直せるか。道具があるときだけ確かめる。
# 作った rom.v が置いてあるものと同じかは見ない (gcc の版や作り方が違うと、同じ C からでも中身が変わる)
if command -v riscv64-unknown-elf-gcc >/dev/null 2>&1; then
    expect_success "darkriscv: fw/ をコンパイルし直せる" make -C "$dark/fw" BUILD="$work/fw" ROM="$work/rom.v"
    expect_true "darkriscv: 作り直した rom.v は ROM のモジュール" grep -q '^module rom' "$work/rom.v"
else
    echo "skip - darkriscv: riscv64-unknown-elf-gcc が無いので、rom.v の作り直しは確かめない"
fi

# profile.sh
expect_success "profile: 選んだ信号の値ごとに、考える時間を数える" scripts/profile.sh -s reversi_top.state 01-verilog-legal-min
expect_true "profile: 値ごとの表が出る" grep -qE '^ +[0-9.]+ +[0-9,]+  0x1 \(1\)$' "$work/out.log"
expect_success "profile: DarkRISC-V は信号を省くとプログラムカウンタを読む" scripts/profile.sh dark
expect_true "profile: 考える時間の合計が出る" grep -qE '^考える時間の合計: [0-9,]+ クロック' "$work/out.log"
if command -v riscv64-unknown-elf-gcc >/dev/null 2>&1 && command -v riscv64-unknown-elf-addr2line >/dev/null 2>&1; then
    expect_success "profile: ELF があれば関数と行に直す" scripts/profile.sh -e "$work/fw/firmware.elf" dark
    expect_true "profile: 関数ごとの表が出る" grep -qE '^ +[0-9.]+ +[0-9,]+  run_length$' "$work/out.log"
    expect_true "profile: 行ごとの表が出る" grep -qE '  main\.c:[0-9]+ \(run_length\)$' "$work/out.log"
else
    echo "skip - profile: riscv64-unknown-elf-gcc か addr2line が無いので、関数と行に直すのは確かめない"
fi
expect_failure "profile: 信号が要る CPU で省いたら断る" "-s で読む信号を選んでください" scripts/profile.sh 01-verilog-legal-min
expect_failure "profile: 無い信号を断る" "が見つからない" scripts/profile.sh -s reversi_top.nope 01-verilog-legal-min
expect_failure "profile: 信号の名前の形でなければ断る" "reversi_top.名前 の形" scripts/profile.sh -s 'u_core;ls' 01-verilog-legal-min
expect_true "profile: 対戦用のプログラムと置き場所を分ける" [ -x "build/profile/$ME/dark/Vreversi_top" ]

# 見本の 03-greedy (返る石が一番多い手を打つ CPU)
expect_success "new-cpu: 見本の 03-greedy から作る" scripts/new-cpu.sh --example 03-greedy g3
expect_success "greedy: lint に通る" scripts/lint.sh g3
expect_success "greedy: 収まる" scripts/synth.sh g3
expect_success "greedy: 参考の相手と打つ" scripts/match.sh -o ref/greedy -o ref/random g3
# 打った手が、参考の相手 ref/greedy の選び方と同じか
same_as_ref_greedy() {
    python3 - "build/$ME/match.json" "$ME/g3" <<'EOF'
import json
import sys

from league.board import BLACK, WHITE, Board, bits_to_indices, other, parse_square
from league.opponents.greedy_player import choose

with open(sys.argv[1], encoding="utf-8") as f:
    games = json.load(f)["games"]
checked = 0
for game in games:
    mine = BLACK if game["black"] == sys.argv[2] else WHITE
    board, color = Board.initial(), BLACK
    for move in game["moves"]:
        if move != "pass":
            index = parse_square(move)
            if color == mine:
                if index != choose(board, color, bits_to_indices(board.moves(color))):
                    sys.exit(1)
                checked += 1
            board = board.play(color, index)
        color = other(color)
sys.exit(0 if checked > 0 else 1)
EOF
}
expect_true "greedy: 参考の相手 ref/greedy と同じ手を選ぶ" same_as_ref_greedy

# RUP の決まり。見本の CPU に行を送り、返事を見る。
# rup_reply <CPU 名> <送る行 (printf の書式)>: 返事の行を空白でつないで表示する。返事が無くて時間切れなら 2 で終わる
rup_reply() {
    local cpu="$1" lines="$2"
    # shellcheck disable=SC2059
    printf "$lines" | "build/$ME/$cpu/Vreversi_top" --max-clocks 300000 2>/dev/null | tr -d '\r' | tr '\n' ' '
    return "${PIPESTATUS[1]}"
}
# rup_silent <CPU 名> <送る行>: 最後の行に返事をせず、時間切れになれば真
rup_silent() {
    local out status=0
    out=$(rup_reply "$1" "$2") || status=$?
    [[ -z "$out" && "$status" -eq 2 ]]
}
for cpu in 01-verilog-legal-min dark g3; do
    expect_true "rup ($cpu): LF だけの行に -00 を返す" [ "$(rup_reply "$cpu" 'PI\n')" = "-00 " ]
    expect_true "rup ($cpu): 行の中の CR に -00 を返す" [ "$(rup_reply "$cpu" 'PI\rVE\r\n')" = "-00 " ]
    expect_true "rup ($cpu): 空の行には答えない" [ "$(rup_reply "$cpu" '\r\nPI\r\n')" = "+PI " ]
    expect_true "rup ($cpu): CA に BO を入れない" [ "$(rup_reply "$cpu" 'CA\r\n')" = "+CA PI VE CA SB SW MO PA EB EW ED " ]
    expect_true "rup ($cpu): VE の名前は 16 文字まで" grep -qE '^\+VE02[ -~]{0,16} $' <<<"$(rup_reply "$cpu" 'VE\r\n')"
    expect_true "rup ($cpu): 対局中の MO には手を返す" grep -qE '^MO[a-h][1-8] $' <<<"$(rup_reply "$cpu" 'SW\r\nMOd3\r\n')"
    expect_true "rup ($cpu): 対局の前の MO は黙って捨てる" rup_silent "$cpu" 'MOd3\r\n'
    expect_true "rup ($cpu): 対局の前の PA は黙って捨てる" rup_silent "$cpu" 'PA\r\n'
    expect_true "rup ($cpu): 終局のあとの MO は黙って捨てる" rup_silent "$cpu" 'SW\r\nEB\r\nMOd3\r\n'
done

# match.sh: 何も答えない CPU は時間切れで負ける
cat >"$src" <<'EOF'
`default_nettype none
module reversi_top (
    input  wire clk,
    input  wire rst_n,
    input  wire uart_rx,
    output wire uart_tx
);
    assign uart_tx = 1'b1;
    wire unused = &{1'b0, clk, rst_n, uart_rx};
endmodule
`default_nettype wire
EOF
# 制限時間 (1 手 1 分) まで待つと長いので、クロック数の上限を短くして試す
expect_failure "match: 答えない CPU は違反で負ける" "違反で負けた局があります" \
    env MAX_CLOCKS=300000 scripts/match.sh -o ref/random v2
expect_true "match: 時間切れと表に出る" grep -qF "| 時間切れ" "$work/out.log"
# match.sh -s: 開始局面を変えて打つ。BO を受け取らない CPU とは打たせない
printf 'f5d6\n' >"$work/openings.txt"
expect_failure "match: BO を受け取らない CPU は、開始局面を変えて打てない" "BO を受け取れない" \
    scripts/match.sh -s "$work/openings.txt" -o ref/random 01-verilog-legal-min
printf 'f5a1\n' >"$work/bad-openings.txt"
expect_failure "match: 合法でない開始局面は断る" "合法手ではありません" \
    scripts/match.sh -s "$work/bad-openings.txt" -o ref/random 01-verilog-legal-min
expect_failure "match: 開始局面のファイルが無ければ断る" "開始局面のファイルがありません" \
    scripts/match.sh -s "$work/none.txt" -o ref/random 01-verilog-legal-min
expect_failure "match: MAX_CLOCKS が数でなければ断る" "MAX_CLOCKS には正の整数" \
    env MAX_CLOCKS=abc scripts/match.sh -o ref/random v2

# build.sh: 考える時間の上限 (reversi_top のパラメータ THINK_CLOCKS) を上書きする
expect_failure "build: THINK_CLOCKS が数でなければ断る" "THINK_CLOCKS には正の整数" \
    env THINK_CLOCKS=abc scripts/build.sh 01-verilog-legal-min
expect_success "build: パラメータ THINK_CLOCKS の無い CPU は、そのまま作る" \
    env THINK_CLOCKS=27000000 scripts/build.sh 01-verilog-legal-min
expect_true "build: 変えないことを知らせる" grep -qF "考える時間は変えない" "$work/out.log"

# battle.sh: 引数は、コンテナを起こす前に確かめる
expect_failure "battle: -t が秒数でも ci でもなければ断る" "1〜79 の秒数か ci" scripts/battle.sh -t abc
expect_failure "battle: -t が 79 秒を超えたら断る (THINK_CLOCKS が溢れる)" "1〜79 の秒数か ci" scripts/battle.sh -t 80
expect_failure "battle: ポートが範囲の外なら断る" "1000〜65535 のポート" scripts/battle.sh -p 80

echo
echo "通った: $passed、失敗: $failed"
((failed == 0))
