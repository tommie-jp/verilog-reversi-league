// UART の送信器 (8N1)。busy が 0 のときに start を 1 にすると、data を 1 バイト送る。
// CLKS_PER_BIT は 1 ビットのクロック数。27 MHz・115200 bps なら 234。
`default_nettype none

module uart_tx #(
    parameter integer CLKS_PER_BIT = 234
) (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       start,
    input  wire [7:0] data,
    output reg        tx,
    output wire       busy
);
    localparam integer CW = $clog2(CLKS_PER_BIT);
    localparam integer FULL_BIT_I = CLKS_PER_BIT - 1;
    localparam [CW-1:0] FULL_BIT = FULL_BIT_I[CW-1:0];

    // スタートビットのあと、{ストップビット, データ 8 ビット} を下位から順に送る
    reg [8:0]    frame;
    reg [3:0]    bits_left;
    reg [CW-1:0] count;

    assign busy = (bits_left != 4'd0);

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            tx        <= 1'b1;
            frame     <= 9'h1ff;
            bits_left <= 4'd0;
            count     <= {CW{1'b0}};
        end else if (!busy) begin
            tx <= 1'b1;
            if (start) begin
                frame     <= {1'b1, data};
                bits_left <= 4'd10;
                count     <= {CW{1'b0}};
                tx        <= 1'b0;  // スタートビット
            end
        end else if (count == FULL_BIT) begin
            count     <= {CW{1'b0}};
            frame     <= {1'b1, frame[8:1]};
            bits_left <= bits_left - 1'b1;
            tx        <= frame[0];
        end else begin
            count <= count + 1'b1;
        end
    end
endmodule

`default_nettype wire
