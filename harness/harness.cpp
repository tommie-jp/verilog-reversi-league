// Verilator のテストベンチ。審判から見ると「標準入出力で RUP を話すプログラム」になる。
//
// - 標準入力から 1 行読み、UART のビット (115200 bps, 8N1) にして DUT の uart_rx に入れる
//   改行は届いたとおりに送る。RUP の改行は CR+LF なので、手で試すときも CR+LF で送る
// - DUT の uart_tx のビットを読んでバイトに戻し、1 行そろったら標準出力に出す
// - 返事が要る行 (SB・MO・PA・PI・VE・CA・X*) を送ったら、返事の行が来るまで
//   クロックを進める。考える時間のクロック数が上限を超えたら、時間切れとして終わる
// - 返事が要らない行のあとは、少しだけクロックを進めてから次の行を待つ
//
// 考える時間は、審判の行の最後のバイトが DUT に届いてから (ストップビットの真ん中)、
// 返事の行が届くまでのうち、DUT が UART で送っていないクロックの数。
// UART で 1 バイト送る 10 ビット分は数えないので、返事の長さは時間に入らない。
// 返事のバイトの間をあけると、あけた分は考える時間に入る (先に 1 文字だけ送っても短くならない)。
// 実時間ではなくクロックを数えるので、結果は毎回同じになる。
//
// 環境変数 RUP_TIME_FD に口 (ファイル記述子) の番号があれば、返事の行を出す前に、
// 考える時間のクロック数を 10 進の 1 行でその口に書く。審判 (league/referee.py) が棋譜に時間を残すのに使う。
// 標準出力とは別の口なので、DUT の出力でこの数を偽ることはできない。
//
// RUP_PROFILE を定義してコンパイルすると (scripts/profile.sh)、考える時間の 1 クロックごとに
// DUT の中の信号を 1 つ読み、値ごとのクロック数を数える。信号は環境変数 RUP_PROFILE_SIGNAL
// (例: reversi_top.u_core.PC)、書き出す先は RUP_PROFILE_OUT。標準入力が閉じたら
// 「値 (16 進) クロック数」の行を書き足す。集計は league/prof.py がする。
//
// 使い方: Vreversi_top [--max-clocks <1 手のクロック数の上限>]
// 終了コード: 0 = 標準入力が閉じた, 2 = 時間切れ, 3 = UART の形が違う, 64 = 引数の誤り

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <iostream>
#include <memory>
#include <string>
#ifdef RUP_PROFILE
#include <fstream>
#include <map>
#endif

#include <unistd.h>

#include "Vreversi_top.h"
#include "verilated.h"
#ifdef RUP_PROFILE
#include "verilated_vpi.h"
#endif

namespace {

constexpr uint64_t kClockHz = 27'000'000;
constexpr uint64_t kBaud = 115'200;
constexpr uint64_t kDefaultMaxClocks = 60 * kClockHz;  // 制限時間は 1 手 1 分
constexpr const char* kTimeFdEnv = "RUP_TIME_FD";
constexpr uint64_t kResetClocks = 16;
constexpr uint64_t kByteBits = 10;  // スタート 1 + データ 8 + ストップ 1
constexpr uint64_t kByteClocks = kByteBits * kClockHz / kBaud;
// 返事の要らない行のあと、DUT が何か返すのを待つクロック数
constexpr uint64_t kSettleClocks = 4 * kByteClocks;
constexpr size_t kMaxLineBytes = 256;

constexpr int kExitTimeout = 2;
constexpr int kExitFraming = 3;
constexpr int kExitUsage = 64;

// UART の bit 番目の境目のクロック (115200 bps は 27 MHz で 234.375 クロックなので、端数をためる)
uint64_t BitEdge(uint64_t bit) { return (bit * kClockHz + kBaud / 2) / kBaud; }

bool StartsWith(const std::string& s, const char* prefix) {
    return s.compare(0, std::strlen(prefix), prefix) == 0;
}

// 審判から届いた行に、CPU の返事が要るか
bool NeedsReply(const std::string& line) {
    return StartsWith(line, "SB") || StartsWith(line, "MO") || StartsWith(line, "PA") ||
           StartsWith(line, "PI") || StartsWith(line, "VE") || StartsWith(line, "CA") ||
           StartsWith(line, "X");
}

// CPU から届いた行が、返事にあたるか (ST・BS などの知らせは返事に数えない)
bool IsReply(const std::string& line) {
    return StartsWith(line, "MO") || StartsWith(line, "PA") || StartsWith(line, "EN") ||
           StartsWith(line, "+") || StartsWith(line, "-");
}

#ifdef RUP_PROFILE
constexpr const char* kProfileSignalEnv = "RUP_PROFILE_SIGNAL";
constexpr const char* kProfileOutEnv = "RUP_PROFILE_OUT";
constexpr int kMaxProfileBits = 32;

// 考える時間の 1 クロックごとに DUT の中の信号を読み、値ごとのクロック数を数える。
// 信号の名前が環境変数に無ければ何もしない
class Profile {
  public:
    Profile() {
        const char* signal = std::getenv(kProfileSignalEnv);
        const char* out = std::getenv(kProfileOutEnv);
        if (signal == nullptr || *signal == '\0') return;
        if (out == nullptr || *out == '\0') Fail(std::string(kProfileOutEnv) + " に書き出す先が無い");
        const std::string name = std::string("TOP.") + signal;
        handle_ = vpi_handle_by_name(const_cast<PLI_BYTE8*>(name.c_str()), nullptr);
        if (handle_ == nullptr) Fail(std::string("信号 ") + signal + " が見つからない");
        if (vpi_get(vpiSize, handle_) > kMaxProfileBits) {
            Fail(std::string("信号 ") + signal + " は " + std::to_string(kMaxProfileBits) + " ビットより広い");
        }
        out_ = out;
    }

    void Sample() {
        if (handle_ == nullptr) return;
        s_vpi_value value;
        value.format = vpiIntVal;
        vpi_get_value(handle_, &value);
        ++clocks_[static_cast<uint32_t>(value.value.integer)];
    }

    // 「値 (16 進) クロック数」の行を書き足す。何局か続けて打つと、1 つのファイルにたまる
    void Write() const {
        if (handle_ == nullptr) return;
        std::ofstream file(out_, std::ios::app);
        for (const auto& [value, clocks] : clocks_) file << std::hex << value << ' ' << std::dec << clocks << '\n';
        if (!file) std::cerr << "harness: プロファイルを " << out_ << " に書けない\n";
    }

  private:
    [[noreturn]] static void Fail(const std::string& message) {
        std::cerr << "harness: " << message << "\n";
        std::exit(kExitUsage);
    }

    vpiHandle handle_ = nullptr;
    std::string out_;
    std::map<uint32_t, uint64_t> clocks_;
};
#endif

class Bench {
  public:
    Bench() : ctx_(std::make_unique<VerilatedContext>()), dut_(std::make_unique<Vreversi_top>(ctx_.get())) {
        dut_->clk = 0;
        dut_->rst_n = 0;
        dut_->uart_rx = 1;
        dut_->eval();
        for (uint64_t i = 0; i < kResetClocks; ++i) Tick();
        dut_->rst_n = 1;
    }

    ~Bench() { dut_->final(); }

    // 1 行を DUT に送る。needs_reply なら、行が届いた時から返事までを考える時間として数える
    void Send(const std::string& bytes, bool needs_reply) {
        for (char c : bytes) tx_queue_.push_back(static_cast<uint8_t>(c));
        needs_reply_ = needs_reply;
    }

    // 最後に送った行が DUT に届いてからの、考える時間のクロック数
    uint64_t ThinkClocks() const { return think_clocks_; }

    // 返事を受け取った。次の行を送るまで、考える時間として数えない
    void StopThinking() { thinking_ = false; }

    bool Sending() const { return !tx_queue_.empty() || tx_active_; }

    // 1 クロック進める。DUT から 1 行そろったら、その行を返す (なければ空)
    std::string Tick() {
        DriveRx();
        dut_->clk = 1;
        dut_->eval();
        dut_->clk = 0;
        dut_->eval();
        ++cycle_;
        std::string line = SampleTx();
        // DUT が送っているバイトの 10 ビット分は、考える時間に数えない
        if (thinking_ && !rx_active_ && cycle_ >= rx_busy_until_) {
            ++think_clocks_;
#ifdef RUP_PROFILE
            profile_.Sample();
#endif
        }
        return line;
    }

#ifdef RUP_PROFILE
    void WriteProfile() const { profile_.Write(); }
#endif

  private:
    // DUT の uart_rx に、送る行のビットを出す
    void DriveRx() {
        if (!tx_active_) {
            if (tx_queue_.empty()) {
                dut_->uart_rx = 1;
                return;
            }
            tx_byte_ = tx_queue_.front();
            tx_queue_.pop_front();
            tx_start_ = cycle_;
            tx_active_ = true;
        }
        uint64_t elapsed = cycle_ - tx_start_;
        uint64_t bit = 0;
        while (bit < kByteBits && BitEdge(bit + 1) <= elapsed) ++bit;
        // 行の最後のバイトのストップビットの真ん中で、DUT は行を受け取り終える。ここから数える
        if (tx_queue_.empty() && elapsed == (BitEdge(kByteBits - 1) + BitEdge(kByteBits)) / 2) {
            think_clocks_ = 0;
            thinking_ = needs_reply_;
        }
        if (bit >= kByteBits) {
            tx_active_ = false;
            DriveRx();  // 次のバイトを続けて送る
            return;
        }
        if (bit == 0) {
            dut_->uart_rx = 0;  // スタートビット
        } else if (bit <= 8) {
            dut_->uart_rx = (tx_byte_ >> (bit - 1)) & 1;
        } else {
            dut_->uart_rx = 1;  // ストップビット
        }
    }

    // DUT の uart_tx を各ビットの真ん中で読む
    std::string SampleTx() {
        const bool level = dut_->uart_tx;
        if (!rx_active_) {
            if (!level) {
                rx_active_ = true;
                rx_start_ = cycle_;
                rx_busy_until_ = cycle_ + BitEdge(kByteBits);
                rx_bit_ = 0;
                rx_byte_ = 0;
            }
            return "";
        }
        const uint64_t middle = rx_start_ + (BitEdge(rx_bit_) + BitEdge(rx_bit_ + 1)) / 2;
        if (cycle_ < middle) return "";
        if (rx_bit_ == 0) {
            if (level) rx_active_ = false;  // スタートビットでなかった
            else rx_bit_ = 1;
            return "";
        }
        if (rx_bit_ <= 8) {
            rx_byte_ |= static_cast<uint8_t>(level) << (rx_bit_ - 1);
            ++rx_bit_;
            return "";
        }
        rx_active_ = false;
        if (!level) {
            std::cerr << "harness: UART のストップビットが 0 (クロック " << cycle_ << ")\n";
            std::exit(kExitFraming);
        }
        line_ += static_cast<char>(rx_byte_);
        if (line_.size() > kMaxLineBytes) {
            std::cerr << "harness: CPU の行が長すぎる\n";
            std::exit(kExitFraming);
        }
        if (rx_byte_ != '\n') return "";
        std::string done;
        done.swap(line_);
        return done;
    }

    std::unique_ptr<VerilatedContext> ctx_;
    std::unique_ptr<Vreversi_top> dut_;
    uint64_t cycle_ = 0;

    std::deque<uint8_t> tx_queue_;
    bool tx_active_ = false;
    uint8_t tx_byte_ = 0;
    uint64_t tx_start_ = 0;

    bool rx_active_ = false;
    uint64_t rx_start_ = 0;
    uint64_t rx_bit_ = 0;
    uint8_t rx_byte_ = 0;
    uint64_t rx_busy_until_ = 0;  // DUT が送っているバイトの終わり (ストップビットの終わり)
    std::string line_;

    bool needs_reply_ = false;
    bool thinking_ = false;
    uint64_t think_clocks_ = 0;
#ifdef RUP_PROFILE
    Profile profile_;
#endif
};

void Emit(const std::string& line) {
    std::fwrite(line.data(), 1, line.size(), stdout);
    std::fflush(stdout);
}

// 環境変数の口の番号。無ければ -1 (時間を書かない)
int TimeFd() {
    const char* text = std::getenv(kTimeFdEnv);
    if (text == nullptr || *text == '\0') return -1;
    char* end = nullptr;
    const long fd = std::strtol(text, &end, 10);
    if (*end != '\0' || fd < 3 || fd > 1023) {
        std::cerr << "harness: " << kTimeFdEnv << " には 3 以上の口の番号を渡す\n";
        std::exit(kExitUsage);
    }
    return static_cast<int>(fd);
}

// 考える時間のクロック数を時間の口に書く。書けなくても対局は続ける (時間が記録されないだけ)
void ReportClocks(int fd, uint64_t clocks) {
    if (fd < 0) return;
    const std::string text = std::to_string(clocks) + "\n";
    if (write(fd, text.data(), text.size()) != static_cast<ssize_t>(text.size())) {
        std::cerr << "harness: 時間を書けない\n";
    }
}

uint64_t ParseArgs(int argc, char** argv) {
    uint64_t max_clocks = kDefaultMaxClocks;
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--max-clocks") == 0 && i + 1 < argc) {
            char* end = nullptr;
            max_clocks = std::strtoull(argv[++i], &end, 10);
            if (*end != '\0' || max_clocks == 0) {
                std::cerr << "harness: --max-clocks には正の整数を渡す\n";
                std::exit(kExitUsage);
            }
        } else {
            std::cerr << "使い方: " << argv[0] << " [--max-clocks <1 手のクロック数の上限>]\n";
            std::exit(kExitUsage);
        }
    }
    return max_clocks;
}

}  // namespace

int main(int argc, char** argv) {
    const uint64_t max_clocks = ParseArgs(argc, argv);
    const int time_fd = TimeFd();
    Bench bench;
    std::string input;
    while (std::getline(std::cin, input)) {
        // 改行は届いたとおりに送る (CR+LF なら CR+LF、LF だけなら LF だけ)。
        // 審判は CR+LF で送る。LF だけの行は RUP の違反で、CPU が -00 を返すかを試せる
        const bool has_cr = !input.empty() && input.back() == '\r';
        if (has_cr) input.pop_back();
        const bool needs_reply = NeedsReply(input);
        bench.Send(input + (has_cr ? "\r\n" : "\n"), needs_reply);

        while (bench.Sending()) {
            const std::string line = bench.Tick();
            if (!line.empty()) Emit(line);
        }

        if (needs_reply) {
            for (;;) {
                if (bench.ThinkClocks() > max_clocks) {
                    std::cerr << "harness: 時間切れ (" << max_clocks << " クロック以内に返事がない)\n";
#ifdef RUP_PROFILE
                    bench.WriteProfile();
#endif
                    return kExitTimeout;
                }
                const std::string line = bench.Tick();
                if (line.empty()) continue;
                const bool is_reply = IsReply(line);
                if (is_reply) {
                    bench.StopThinking();
                    ReportClocks(time_fd, bench.ThinkClocks());
                }
                Emit(line);
                if (is_reply) break;
            }
        } else {
            for (uint64_t i = 0; i < kSettleClocks; ++i) {
                const std::string line = bench.Tick();
                if (!line.empty()) Emit(line);
            }
        }
    }
#ifdef RUP_PROFILE
    bench.WriteProfile();
#endif
    return 0;
}
