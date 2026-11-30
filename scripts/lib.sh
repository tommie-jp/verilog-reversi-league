# shellcheck shell=bash
# scripts/ の各スクリプトが共通で使う関数と定数。直接は実行せず、source して使う。

# 下の定数は、このファイルを source するスクリプトの側で使う
# shellcheck disable=SC2034
{
    readonly UPSTREAM_REPO="tommie-jp/verilog-reversi-league"
    readonly TOP_MODULE="reversi_top"
    readonly EXAMPLES_DIR="examples"
    readonly SAMPLE_DIR="$EXAMPLES_DIR/01-verilog-legal-min"
    # 作ったプログラムの置き場所。scripts/in-ci-env.sh は、手元のものと混ぜないよう別の場所にする
    readonly BUILD_DIR="${BUILD_DIR:-build}"
    # scripts/in-ci-env.sh のコンテナの中で作ったものの置き場所
    readonly CI_BUILD_DIR="build-ci-env"
    readonly CPU_NAME_REGEX='^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$'
}

die() {
    echo "エラー: $*" >&2
    exit 1
}

require_cmd() {
    command -v "$1" >/dev/null 2>&1 ||
        die "$1 が見つかりません。docs/03-参加の手順.md の「用意するもの」を見て入れてください"
}

# リポジトリの一番上に移る。どのディレクトリから実行しても同じに動くようにする。
cd_repo_root() {
    local root
    root=$(git rev-parse --show-toplevel 2>/dev/null) ||
        die "git のリポジトリの中で実行してください (docs/03-参加の手順.md の ①)"
    cd "$root" || die "$root に移れません"
}

# 参加者の GitHub ID を決めて表示する。環境変数 ME → gh でログイン中の ID の順に探す。
# ID はディレクトリ名とブランチ名に使うので、GitHub の ID の形 (英数字とハイフン、39 文字まで) だけを通す。
resolve_id() {
    local id="${ME:-}"
    if [[ -z "$id" ]]; then
        require_cmd gh
        id=$(gh api user --jq .login) ||
            die "GitHub ID を取れません。gh auth login するか、ME=<自分の ID> を付けて実行してください"
    fi
    [[ "$id" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,38}$ ]] || die "GitHub ID の形ではありません: $id"
    printf '%s\n' "$id"
}

# 対象の CPU 名を 1 行に 1 つ表示する。
# 引数で名前を渡せばそれを、渡さなければ league.toml で active = true の CPU を使う。
resolve_cpus() {
    local id="$1"
    shift
    require_cmd python3
    if (($# == 0)); then
        python3 -m league.entries active "$id" || die "entries/$id/league.toml を直してください"
        return
    fi
    local name
    for name in "$@"; do
        [[ "$name" =~ $CPU_NAME_REGEX ]] ||
            die "CPU 名「$name」は使えません。英数字・- と _ で、32 文字までにしてください"
        [[ -d "entries/$id/$name/src" ]] || die "entries/$id/$name/src がありません"
        printf '%s\n' "$name"
    done
}

# entries/<ID>/<CPU 名>/src/ の Verilog のファイルを 1 行に 1 つ表示する。無ければ止める。
list_sources() {
    local src_dir="entries/$1/$2/src"
    [[ -d "$src_dir" ]] || die "$src_dir がありません"
    local files
    files=$(find "$src_dir" -maxdepth 1 -type f -name '*.v' | sort)
    [[ -n "$files" ]] || die "$src_dir に .v のファイルがありません"
    printf '%s\n' "$files"
}

# 本家を指す git のリモートの名前を表示する。
#   fork から参加する人は upstream (① で足す)。本家を直接 clone した管理者は origin。
upstream_remote() {
    if git remote get-url upstream >/dev/null 2>&1; then
        echo upstream
        return
    fi
    local origin_url
    origin_url=$(git remote get-url origin 2>/dev/null || true)
    if [[ "$origin_url" =~ github\.com[:/]${UPSTREAM_REPO}(\.git)?$ ]]; then
        echo origin
        return
    fi
    die "本家のリモート (upstream) がありません。git remote add upstream https://github.com/$UPSTREAM_REPO.git を打ってください"
}

# 本家への PR の番号を表示する。無ければ何も表示しない。
find_pr_number() {
    local id="$1" state="$2"
    gh pr list --repo "$UPSTREAM_REPO" --head "entry/$id" --author "$id" --state "$state" \
        --json number --jq '.[0].number // empty'
}
