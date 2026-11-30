// DarkRISC-V (RV32I) の上で、C で書いたリバーシのプログラムを動かす CPU。
// αβ 法で先を読み、一番よい手を打つ。考える時間は、クロックのカウンタを読んで 10 秒までにする。
//
// このファイルは、コア・メモリ・UART をつなぐだけ。手を決めるのは fw/main.c で、
// それを gcc でコンパイルした結果が rom.v に入っている。
//
// メモリの地図 (アドレスの上位 4 ビットで分ける)
//   0x0000_0000  ROM   プログラムと定数 (rom.v)
//   0x1000_0000  RAM   4 KB。変数とスタック (ram.v)
//   0x2000_0000  UART  +0: 読むと受信した 1 バイト (FIFO から取り出す)、書くと 1 バイト送る
//                      +4: 状態。ビット 0 = 受信したバイトがある、ビット 1 = 送信中
//                      +8: リセットからのクロック数 (32 ビット。考える時間を測るのに使う)
//                      +C: 考える時間の上限 (クロック数。下のパラメータ THINK_CLOCKS の値)
`default_nettype none

module reversi_top #(
    // 考える時間の上限 (クロック数)。27 MHz で 10 秒。制限時間の 1 分より短い。
    // プログラムはこの値をレジスタから読むので、作り直さなくても、合成やシミュレーションのときに変えられる
    parameter integer THINK_CLOCKS = 270_000_000
) (
    input  wire clk,      // 27 MHz
    input  wire rst_n,
    input  wire uart_rx,
    output wire uart_tx
);
    localparam integer CLKS_PER_BIT = 234;  // 27 MHz / 115200 bps
    localparam integer RAM_AW       = 10;   // 1,024 語 = 4 KB (ブロック RAM の数は 1 KB と同じ)
    localparam integer RX_FIFO_AW   = 5;    // 32 バイト

    localparam [3:0] AREA_RAM  = 4'h1;
    localparam [3:0] AREA_UART = 4'h2;

    // コアのリセットは同期で 1 が有効。外のリセットを 2 段の FF でクロックに揃える
    reg [1:0] res_sync;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) res_sync <= 2'b11;
        else        res_sync <= {res_sync[0], 1'b0};
    end
    wire res = res_sync[1];

    // ---------------------------------------------------------------
    // コア
    // ---------------------------------------------------------------
    wire        idreq;
    wire [31:0] iaddr, idata;
    wire        ddreq, drd, dwr;
    wire [31:0] daddr, datao, datai;
    wire [3:0]  dbe;
    wire        ddack;

    // 使わない出力
    wire [2:0]  unused_dlen;
    wire        unused_drw;
    wire [3:0]  unused_debug;

    darkriscv u_core (
        .CLK(clk), .RES(res),
        .IDREQ(idreq), .IADDR(iaddr), .IDATA(idata), .IDACK(idreq), .IBERR(1'b0),
        .DDREQ(ddreq), .DADDR(daddr), .DLEN(unused_dlen), .DBE(dbe),
        .DRW(unused_drw), .DRD(drd), .DWR(dwr),
        .DATAO(datao), .DATAI(datai), .DDACK(ddack), .DBERR(1'b0),
        .DEBUG(unused_debug)
    );

    // 読み出しは 1 クロック待たせる (メモリの出力が 1 クロック遅れるため)。書き込みは待たせない
    reg read_ack;
    always @(posedge clk) begin
        read_ack <= !res && !read_ack && ddreq && drd;
    end
    assign ddack = read_ack || (ddreq && dwr);

    wire sel_ram  = (daddr[31:28] == AREA_RAM);
    wire sel_uart = (daddr[31:28] == AREA_UART);
    wire write    = ddreq && dwr;

    // ---------------------------------------------------------------
    // ROM と RAM
    // ---------------------------------------------------------------
    wire [31:0] rom_data, ram_data;

    rom u_rom (
        .clk(clk), .iaddr(iaddr), .idata(idata), .daddr(daddr), .ddata(rom_data)
    );

    ram #(.AW(RAM_AW)) u_ram (
        .clk(clk), .addr(daddr[RAM_AW+1:2]),
        .we((write && sel_ram) ? dbe : 4'b0000),
        .wdata(datao), .rdata(ram_data)
    );

    // ---------------------------------------------------------------
    // UART。受信したバイトは FIFO にためる
    // ---------------------------------------------------------------
    wire [7:0] rx_byte, fifo_byte;
    wire       rx_valid, fifo_empty, fifo_full_unused;
    reg        tx_start;
    reg  [7:0] tx_data;
    wire       tx_busy;

    wire uart_data_reg = sel_uart && (daddr[3:2] == 2'd0);
    // 読み出しの 2 クロック目 (コアが値を受け取るクロック) で、FIFO を 1 つ進める
    wire fifo_pop = ddreq && drd && uart_data_reg && read_ack;

    uart_rx #(.CLKS_PER_BIT(CLKS_PER_BIT)) u_rx (
        .clk(clk), .rst_n(rst_n), .rx(uart_rx), .data(rx_byte), .valid(rx_valid)
    );
    sync_fifo #(.WIDTH(8), .AW(RX_FIFO_AW)) u_rx_fifo (
        .clk(clk), .rst_n(rst_n), .push(rx_valid), .din(rx_byte),
        .pop(fifo_pop), .dout(fifo_byte), .empty(fifo_empty), .full(fifo_full_unused)
    );
    uart_tx #(.CLKS_PER_BIT(CLKS_PER_BIT)) u_tx (
        .clk(clk), .rst_n(rst_n), .start(tx_start), .data(tx_data), .tx(uart_tx), .busy(tx_busy)
    );

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            tx_start <= 1'b0;
            tx_data  <= 8'd0;
        end else begin
            tx_start <= write && uart_data_reg;
            if (write && uart_data_reg) tx_data <= datao[7:0];
        end
    end

    // リセットからのクロック数。プログラムが考える時間を測るのに使う
    reg [31:0] clock_count;
    always @(posedge clk) begin
        if (res) clock_count <= 32'd0;
        else     clock_count <= clock_count + 32'd1;
    end

    // UART のレジスタも、メモリと同じく 1 クロック遅らせて出す
    reg [31:0] uart_data;
    always @(posedge clk) begin
        case (daddr[3:2])
            2'd0:    uart_data <= {24'd0, fifo_byte};
            2'd1:    uart_data <= {30'd0, tx_busy || tx_start, !fifo_empty};
            2'd2:    uart_data <= clock_count;
            default: uart_data <= THINK_CLOCKS;
        endcase
    end

    assign datai = sel_ram ? ram_data : sel_uart ? uart_data : rom_data;
endmodule

`default_nettype wire
