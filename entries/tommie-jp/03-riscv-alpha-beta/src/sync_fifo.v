// 同じクロックで書いて読む FIFO。UART の受信器の後ろに置くと、読む側が忙しい間に届いたバイトを取りこぼさない。
//
// - push を 1 にしたクロックで din を入れる。一杯 (full) のときの push は捨てる
// - 先頭の 1 つは、読む前から dout に出ている (empty が 0 のとき)。pop を 1 にしたクロックで次に進む
// - 入る数は 2 の AW 乗。WIDTH は 1 つのビット数
`default_nettype none

module sync_fifo #(
    parameter integer WIDTH = 8,
    parameter integer AW    = 5
) (
    input  wire             clk,
    input  wire             rst_n,
    input  wire             push,
    input  wire [WIDTH-1:0] din,
    input  wire             pop,
    output wire [WIDTH-1:0] dout,
    output wire             empty,
    output wire             full
);
    reg [WIDTH-1:0] mem [0:(1 << AW) - 1];
    // 1 ビット多く持ち、一周したかどうかを一番上のビットで見分ける
    reg [AW:0] wr_ptr, rd_ptr;

    assign empty = (wr_ptr == rd_ptr);
    assign full  = (wr_ptr[AW] != rd_ptr[AW]) && (wr_ptr[AW-1:0] == rd_ptr[AW-1:0]);
    assign dout  = mem[rd_ptr[AW-1:0]];

    always @(posedge clk) begin
        if (push && !full) mem[wr_ptr[AW-1:0]] <= din;
    end

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wr_ptr <= {(AW + 1) {1'b0}};
            rd_ptr <= {(AW + 1) {1'b0}};
        end else begin
            if (push && !full) wr_ptr <= wr_ptr + 1'b1;
            if (pop && !empty) rd_ptr <= rd_ptr + 1'b1;
        end
    end
endmodule

`default_nettype wire
