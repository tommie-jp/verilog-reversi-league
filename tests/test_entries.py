"""league.entries (投稿の設定) の試験。"""

import tempfile
import unittest
from pathlib import Path

from league.entries import (
    MAX_ACTIVE_CPUS,
    EntryError,
    active_cpus,
    all_active_cpus,
    check_changed_paths,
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

    def test_changed_paths_outside_own_directory(self) -> None:
        paths = ["entries/alice/a/src/x.v", "entries/bob/a/src/x.v", "scripts/lint.sh", "entries/alicex/y"]
        self.assertEqual(
            check_changed_paths("alice", paths), ["entries/bob/a/src/x.v", "scripts/lint.sh", "entries/alicex/y"]
        )


if __name__ == "__main__":
    unittest.main()
