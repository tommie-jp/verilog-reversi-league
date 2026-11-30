"""league.entries (投稿の設定) の試験。"""

import tempfile
import unittest
from pathlib import Path

from league.entries import (
    MAX_ACTIVE_CPUS,
    EntryError,
    active_cpus,
    all_active_cpus,
    battle_opponents,
    changed_entry,
    load_cpus,
)


class EntriesTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def make_cpu(self, owner: str, name: str) -> None:
        src = self.root / "entries" / owner / name / "src"
        src.mkdir(parents=True)
        (src / "reversi_top.v").write_text("module reversi_top; endmodule\n", encoding="utf-8")

    def write_config(self, owner: str, text: str) -> None:
        path = self.root / "entries" / owner / "league.toml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def config(self, **cpus: bool) -> str:
        return "".join(f"[cpus.{name}]\nactive = {str(active).lower()}\n" for name, active in cpus.items())

    def test_active_cpus(self) -> None:
        for name in ("a", "b"):
            self.make_cpu("alice", name)
        self.write_config("alice", self.config(a=True, b=False))
        self.assertEqual([cpu.full_name for cpu in active_cpus("alice", self.root)], ["alice/a"])

    def test_up_to_max_active(self) -> None:
        names = [f"cpu{i}" for i in range(MAX_ACTIVE_CPUS + 1)]
        for name in names:
            self.make_cpu("alice", name)
        self.write_config("alice", self.config(**{name: True for name in names[:MAX_ACTIVE_CPUS]}, **{names[-1]: False}))
        self.assertEqual(len(active_cpus("alice", self.root)), MAX_ACTIVE_CPUS)

    def test_too_many_active_is_rejected(self) -> None:
        names = [f"cpu{i}" for i in range(MAX_ACTIVE_CPUS + 1)]
        for name in names:
            self.make_cpu("alice", name)
        self.write_config("alice", self.config(**{name: True for name in names}))
        with self.assertRaisesRegex(EntryError, "個までにして"):
            load_cpus("alice", self.root)

    def test_battle_opponents_default_to_all(self) -> None:
        self.make_cpu("alice", "a")
        self.write_config("alice", self.config(a=True))
        self.assertEqual(battle_opponents("alice", self.root), "all")

    def test_battle_opponents_own(self) -> None:
        for name in ("a", "b"):
            self.make_cpu("alice", name)
        self.write_config("alice", '[battle]\nopponents = "own"\n\n' + self.config(a=True, b=True))
        self.assertEqual(battle_opponents("alice", self.root), "own")

    def test_battle_opponents_own_needs_two_active_cpus(self) -> None:
        for name in ("a", "b"):
            self.make_cpu("alice", name)
        self.write_config("alice", '[battle]\nopponents = "own"\n\n' + self.config(a=True, b=False))
        with self.assertRaisesRegex(EntryError, "2 つ以上"):
            load_cpus("alice", self.root)

    def test_unknown_battle_opponents_is_rejected(self) -> None:
        self.make_cpu("alice", "a")
        self.write_config("alice", '[battle]\nopponents = "ref"\n\n' + self.config(a=True))
        with self.assertRaisesRegex(EntryError, "opponents"):
            load_cpus("alice", self.root)

    def test_unknown_battle_key_is_rejected(self) -> None:
        self.make_cpu("alice", "a")
        self.write_config("alice", '[battle]\nrounds = 3\n\n' + self.config(a=True))
        with self.assertRaisesRegex(EntryError, "rounds"):
            load_cpus("alice", self.root)

    def test_missing_cpu_directory_is_rejected(self) -> None:
        self.write_config("alice", self.config(ghost=True))
        with self.assertRaisesRegex(EntryError, "ファイルがありません"):
            load_cpus("alice", self.root)

    def test_bad_values_are_rejected(self) -> None:
        self.make_cpu("alice", "a")
        for text in (
            '[cpus.a]\nactive = "yes"\n',
            "[cpus.a]\nactive = true\nextra = 1\n",
            '[cpus."a.b"]\nactive = true\n',
            "[other]\nx = 1\n",
            "[cpus.a\n",
            "",
        ):
            self.write_config("alice", text)
            with self.subTest(text=text), self.assertRaises(EntryError):
                load_cpus("alice", self.root)

    def test_uppercase_cpu_name_is_accepted(self) -> None:
        self.make_cpu("alice", "Dark-RISC-V")
        self.write_config("alice", "[cpus.Dark-RISC-V]\nactive = true\n")

        names = [cpu.name for cpu in active_cpus("alice", self.root)]

        self.assertEqual(names, ["Dark-RISC-V"])

    def test_names_differing_only_in_case_are_rejected(self) -> None:
        for name in ("fast", "Fast"):
            self.make_cpu("alice", name)
        self.write_config("alice", "[cpus.fast]\nactive = true\n[cpus.Fast]\nactive = false\n")

        with self.assertRaisesRegex(EntryError, "大文字と小文字しか違いません"):
            load_cpus("alice", self.root)

    def test_bad_owner_is_rejected(self) -> None:
        for owner in ("../alice", "alice\n", "ref"):
            with self.subTest(owner=owner), self.assertRaises(EntryError):
                load_cpus(owner, self.root)

    def test_all_active_skips_broken_entries(self) -> None:
        self.make_cpu("alice", "a")
        self.write_config("alice", self.config(a=True))
        self.write_config("bob", "broken")
        self.assertEqual([cpu.full_name for cpu in all_active_cpus(self.root)], ["alice/a"])

    def test_changed_entry_is_own_directory(self) -> None:
        paths = ["entries/alice/league.toml", "entries/alice/a/src/x.v", ""]
        self.assertEqual(changed_entry("alice", "admin", paths), "alice")

    def test_changed_entry_outside_entries_is_rejected(self) -> None:
        for path in ("scripts/lint.sh", "entries/league.toml", "entries/alicex/y"):
            with self.subTest(path=path), self.assertRaisesRegex(EntryError, "entries/alice/ の外"):
                changed_entry("alice", "admin", ["entries/alice/a/src/x.v", path])

    def test_changed_entry_of_other_participant_is_rejected(self) -> None:
        with self.assertRaisesRegex(EntryError, "entries/bob/a/src/x.v"):
            changed_entry("alice", "admin", ["entries/bob/a/src/x.v"])

    def test_repository_owner_can_change_admin_entry(self) -> None:
        paths = ["entries/test--bot/highest/src/reversi_top.v"]
        self.assertEqual(changed_entry("admin", "admin", paths), "test--bot")

    def test_participant_cannot_change_admin_entry(self) -> None:
        with self.assertRaisesRegex(EntryError, "リポジトリの持ち主"):
            changed_entry("alice", "admin", ["entries/test--bot/highest/src/reversi_top.v"])

    def test_repository_owner_cannot_change_participant_entry(self) -> None:
        with self.assertRaisesRegex(EntryError, "entries/admin/ の外"):
            changed_entry("admin", "admin", ["entries/bob/a/src/x.v"])

    def test_changed_entry_must_be_one_directory(self) -> None:
        paths = ["entries/admin/a/src/x.v", "entries/test--bot/highest/src/reversi_top.v"]
        with self.assertRaisesRegex(EntryError, "1 つの PR で変えられる置き場所は 1 つ"):
            changed_entry("admin", "admin", paths)

    def test_changed_entry_needs_entries_change(self) -> None:
        with self.assertRaisesRegex(EntryError, "entries/ の下を変えていません"):
            changed_entry("alice", "admin", [""])

if __name__ == "__main__":
    unittest.main()
