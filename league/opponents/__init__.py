"""参考の相手。順位を付けず、強さの目安として並べる。

名前と、起動のコマンドの対応は REFERENCE_OPPONENTS にある。
"""

import sys

REFERENCE_OPPONENTS = {
    "random": [sys.executable, "-m", "league.opponents.random_player"],
    "greedy": [sys.executable, "-m", "league.opponents.greedy_player"],
}
