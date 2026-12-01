"""Verilog の CPU の順位。成績のページ (league.site) と、総当たりの組の順番 (league.run) が使う。"""

from __future__ import annotations

from typing import Any

from league.results import standings

Results = dict[str, Any]
Record = dict[str, int]


def points(total: Record) -> float:
    """勝ち 1、引き分け 0.5。"""
    return total["wins"] + total["draws"] / 2


def player_rows(results: Results, kind: str) -> list[dict[str, Any]]:
    rows = []
    for name, player_kind in results["players"].items():
        if player_kind != kind:
            continue
        total = standings(results, name)
        rows.append({"name": name, **total, "points": points(total)})
    return rows


def ranking(results: Results) -> list[dict[str, Any]]:
    """Verilog の CPU の順位。勝ち点、石の差の順。両方が同じなら同じ順位にする。"""
    rows = sorted(player_rows(results, "hdl"), key=lambda r: (-r["points"], -r["disc_diff"], r["name"]))
    ranked = []
    for i, row in enumerate(rows):
        tied = i > 0 and (row["points"], row["disc_diff"]) == (rows[i - 1]["points"], rows[i - 1]["disc_diff"])
        ranked.append({**row, "rank": ranked[-1]["rank"] if tied else i + 1})
    return ranked
