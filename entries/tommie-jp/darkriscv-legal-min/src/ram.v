// データ用の RAM。32 ビットの語を、バイトごとに書ける。読み出しは 1 クロック遅れて出る。
// バイトごとに別の配列にしてあるので、バイト単位の書き込みが無いブロック RAM にも載る。
// ram_style = "block" は、小さくても LUT ではなくブロック RAM に載せるための指定。
`default_nettype none

module ram #(
    parameter integer AW = 8  // 語の数は 2 の AW 乗 (8 なら 1 KB)
) (
    input  wire          clk,
    input  wire [AW-1:0] addr,   // 語の番号
    input  wire [3:0]    we,     // バイトごとの書き込み
    input  wire [31:0]   wdata,
    output reg  [31:0]   rdata
);
    (* ram_style = "block" *) reg [7:0] mem0 [0:(1 << AW) - 1];
    (* ram_style = "block" *) reg [7:0] mem1 [0:(1 << AW) - 1];
    (* ram_style = "block" *) reg [7:0] mem2 [0:(1 << AW) - 1];
    (* ram_style = "block" *) reg [7:0] mem3 [0:(1 << AW) - 1];

    always @(posedge clk) begin
        if (we[0]) mem0[addr] <= wdata[7:0];
        if (we[1]) mem1[addr] <= wdata[15:8];
        if (we[2]) mem2[addr] <= wdata[23:16];
        if (we[3]) mem3[addr] <= wdata[31:24];
        rdata <= {mem3[addr], mem2[addr], mem1[addr], mem0[addr]};
    end
endmodule

`default_nettype wire
