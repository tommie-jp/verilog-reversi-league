"""投稿の置き場所と設定ファイル (entries/<ID>/league.toml) を扱う。

置き場所の形:
    entries/<GitHub ID>/
    ├── league.toml          どの CPU を対戦に出すか
    └── <CPU 名>/
        ├── README.md
        └── src/*.v

league.toml の形:
    [battle]                 # 省いてよい
    opponents = "all"        # 投稿の PR の対戦で打つ相手。"all" (既定) は全員、
                             # "own" は自分の対戦に出す CPU どうしだけ (2 つ以上要る)

    [cpus.<CPU 名>]
    active = true            # true なら対戦に出す。true にできるのは MAX_ACTIVE_CPUS 個まで

使い方:
    python3 -m league.entries check <ID>            設定を確かめる
    python3 -m league.entries active <ID>           対戦に出す CPU の名前を 1 行に 1 つ出す
    python3 -m league.entries opponents <ID>        投稿の PR の対戦で打つ相手 (all か own) を出す
    python3 -m league.entries all-active            全員の対戦に出す CPU を <ID>/<CPU 名> で出す
    python3 -m league.entries changed-entry <PR を出した人の ID> <リポジトリの持ち主>
        標準入力のパス (PR が変えたファイル) から、変えた置き場所の ID を出す。変えてはいけなければ断る

管理者の置き場所:
    ID に ADMIN_ID_MARK (連続したハイフン) を含む置き場所 (entries/test--bot/ など) は、管理者が置く。
    GitHub の ID には連続したハイフンが使えないので、参加者の置き場所とは重ならない。
    リポジトリの持ち主の PR だけが変えられる。
"""

from __future__ import annotations

import re
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path

ENTRIES_DIR = Path("entries")
CONFIG_NAME = "league.toml"
MAX_ACTIVE_CPUS = 3
# 投稿の PR の対戦で打つ相手。all は参考の相手・ほかの参加者・自分の CPU どうし、own は自分の CPU どうしだけ
BATTLE_OPPONENTS = ("all", "own")
DEFAULT_BATTLE_OPPONENTS = "all"

ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", re.ASCII)
CPU_NAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,31}", re.ASCII)
# 参考の相手 (ref/<名前>) と見分けがつかなくなるので、参加者の ID には使わせない
RESERVED_IDS = frozenset({"ref"})
# GitHub の ID には連続したハイフンが使えない。これを含む ID は、管理者が置く置き場所に使う
ADMIN_ID_MARK = "--"


class EntryError(Exception):
    """設定や置き場所の誤り。参加者に見せる文を持つ。"""


@dataclass(frozen=True)
class Cpu:
    owner: str
    name: str
    active: bool

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"

    def directory(self, root: Path = Path(".")) -> Path:
        return root / ENTRIES_DIR / self.owner / self.name

    def sources(self, root: Path = Path(".")) -> list[Path]:
        return sorted((self.directory(root) / "src").glob("*.v"))


def check_id(owner: str) -> None:
    if not ID_PATTERN.fullmatch(owner):
        raise EntryError(f"GitHub ID の形ではありません: {owner!r}")
    if owner.lower() in RESERVED_IDS:
        raise EntryError(f"{owner} は参考の相手の名前に使うので、参加者の ID には使えません")


@dataclass(frozen=True)
class Entry:
    cpus: tuple[Cpu, ...]
    opponents: str


def load_cpus(owner: str, root: Path = Path(".")) -> list[Cpu]:
    """entries/<owner>/league.toml を読み、確かめてから CPU の並びを返す。"""
    return list(load_entry(owner, root).cpus)


def battle_opponents(owner: str, root: Path = Path(".")) -> str:
    """投稿の PR の対戦で打つ相手 (BATTLE_OPPONENTS のどれか)。"""
    return load_entry(owner, root).opponents


def load_entry(owner: str, root: Path = Path(".")) -> Entry:
    """entries/<owner>/league.toml を読み、確かめてから返す。"""
    check_id(owner)
    config_path = root / ENTRIES_DIR / owner / CONFIG_NAME
    if not config_path.is_file():
        raise EntryError(f"{config_path} がありません。scripts/new-entry.sh で作ってください")
    try:
        config = tomllib.loads(config_path.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        raise EntryError(f"{config_path} を読めません: {error}") from error

    unknown = set(config) - {"cpus", "battle"}
    if unknown:
        raise EntryError(f"{config_path} に知らない項目があります: {', '.join(sorted(unknown))}")
    table = config.get("cpus", {})
    if not isinstance(table, dict) or not table:
        raise EntryError(f"{config_path} に [cpus.<CPU 名>] が 1 つもありません")

    cpus = [_parse_cpu(owner, name, value, config_path) for name, value in table.items()]
    _check_case_collision([cpu.name for cpu in cpus], config_path)
    for cpu in cpus:
        if not cpu.sources(root):
            raise EntryError(f"{cpu.directory(root)}/src/ に .v のファイルがありません")
    active = [cpu.name for cpu in cpus if cpu.active]
    if len(active) > MAX_ACTIVE_CPUS:
        raise EntryError(
            f"active = true の CPU が {len(active)} 個あります ({', '.join(active)})。"
            f"{MAX_ACTIVE_CPUS} 個までにして、残りは active = false にしてください"
        )
    opponents = _parse_battle(config.get("battle", {}), config_path)
    if opponents == "own" and len(active) < 2:
        raise EntryError(
            f'{config_path} の opponents = "own" は、自分の CPU どうしで打つので、'
            "active = true の CPU が 2 つ以上要ります"
        )
    return Entry(cpus=tuple(cpus), opponents=opponents)


def _parse_battle(value: object, config_path: Path) -> str:
    if not isinstance(value, dict):
        raise EntryError(f"{config_path} の battle は [battle] の表にしてください")
    unknown = set(value) - {"opponents"}
    if unknown:
        raise EntryError(f"{config_path} の [battle] に知らない項目があります: {', '.join(sorted(unknown))}")
    opponents = value.get("opponents", DEFAULT_BATTLE_OPPONENTS)
    if opponents not in BATTLE_OPPONENTS:
        choices = " か ".join(f'"{choice}"' for choice in BATTLE_OPPONENTS)
        raise EntryError(f"{config_path} の [battle] の opponents は {choices} にしてください")
    return opponents


def _check_case_collision(names: list[str], config_path: Path) -> None:
    """大文字と小文字だけが違う名前を断る。macOS や Windows では、同じディレクトリになってしまう。"""
    seen: dict[str, str] = {}
    for name in names:
        other = seen.setdefault(name.lower(), name)
        if other != name:
            raise EntryError(
                f"{config_path} の CPU 名「{other}」と「{name}」は、大文字と小文字しか違いません。別の名前にしてください"
            )


def _parse_cpu(owner: str, name: str, value: object, config_path: Path) -> Cpu:
    if not CPU_NAME_PATTERN.fullmatch(name):
        raise EntryError(
            f"{config_path} の CPU 名「{name}」は使えません。英数字・- と _ で、32 文字までにしてください"
        )
    if not isinstance(value, dict) or set(value) != {"active"} or not isinstance(value["active"], bool):
        raise EntryError(f"{config_path} の [cpus.{name}] には active = true か false の 1 行だけを書いてください")
    return Cpu(owner=owner, name=name, active=value["active"])


def active_cpus(owner: str, root: Path = Path(".")) -> list[Cpu]:
    return [cpu for cpu in load_cpus(owner, root) if cpu.active]


def all_active_cpus(root: Path = Path(".")) -> list[Cpu]:
    """entries/ の下の全員の、対戦に出す CPU。設定が壊れている人は飛ばして、標準エラーに出す。"""
    cpus: list[Cpu] = []
    base = root / ENTRIES_DIR
    if not base.is_dir():
        return cpus
    for owner_dir in sorted(p for p in base.iterdir() if p.is_dir()):
        try:
            cpus.extend(active_cpus(owner_dir.name, root))
        except EntryError as error:
            print(f"飛ばす: {error}", file=sys.stderr)
    return cpus


def is_admin_id(owner: str) -> bool:
    return ADMIN_ID_MARK in owner


def _entry_owner(path: str) -> str | None:
    """entries/<ID>/ の下のパスなら <ID> を、そうでなければ None を返す。"""
    parts = path.split("/")
    if len(parts) >= 3 and parts[0] == ENTRIES_DIR.name and parts[1]:
        return parts[1]
    return None


def changed_entry(author: str, repo_owner: str, paths: list[str]) -> str:
    """PR が変えた置き場所の ID を返す。変えてはいけないファイルがあれば EntryError。

    参加者が変えられるのは entries/<自分の ID>/ だけ。リポジトリの持ち主は、
    管理者の置き場所 (ID に ADMIN_ID_MARK を含む) も変えられる。1 つの PR で変える置き場所は 1 つ。
    """
    check_id(author)
    paths = [path for path in paths if path]
    if not paths:
        raise EntryError("entries/ の下を変えていません")
    owners = {_entry_owner(path) for path in paths}
    is_repo_owner = author == repo_owner
    allowed = {author} | {owner for owner in owners if is_repo_owner and owner and is_admin_id(owner)}
    outside = [path for path in paths if _entry_owner(path) not in allowed]
    if outside:
        message = "\n".join(outside) + f"\n上のファイルは entries/{author}/ の外です。投稿では変えられません"
        if any(is_admin_id(_entry_owner(path) or "") for path in outside):
            message += f"\n管理者の置き場所 (ID に {ADMIN_ID_MARK} を含む) を変えられるのは、リポジトリの持ち主 ({repo_owner}) だけです"
        raise EntryError(message)
    if len(owners) > 1:
        raise EntryError("1 つの PR で変えられる置き場所は 1 つです: " + ", ".join(sorted(str(o) for o in owners)))
    owner = owners.pop()
    assert owner is not None
    check_id(owner)
    return owner


def main(argv: list[str]) -> int:
    if len(argv) < 1:
        print(__doc__, file=sys.stderr)
        return 64
    command, args = argv[0], argv[1:]
    try:
        if command == "check" and len(args) == 1:
            cpus = load_cpus(args[0])
            for cpu in cpus:
                print(f"{cpu.name}: {'対戦に出す' if cpu.active else '出さない'}")
        elif command == "active" and len(args) == 1:
            for cpu in active_cpus(args[0]):
                print(cpu.name)
        elif command == "opponents" and len(args) == 1:
            print(battle_opponents(args[0]))
        elif command == "all-active" and not args:
            for cpu in all_active_cpus():
                print(cpu.full_name)
        elif command == "changed-entry" and len(args) == 2:
            print(changed_entry(args[0], args[1], [line.strip() for line in sys.stdin]))
        else:
            print(__doc__, file=sys.stderr)
            return 64
    except EntryError as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
