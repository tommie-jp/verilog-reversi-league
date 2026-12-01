// URL の QR コードを、GIF の data URL にする。画面に触らないので、Node の試験 (test/qr.test.ts) から呼べる。
import qrcode from "qrcode-generator";

// 誤り訂正のレベル (M: 約 15% まで読める)。URL が長くても読み取りやすい大きさに収まる
const ERROR_CORRECTION = "M";
// 1 マスの点の数と、まわりの余白 (マスの数。読み取りには 4 マス要る)
const CELL_SIZE = 6;
const MARGIN = 4;

/** text の QR コードを、GIF の data URL にする。 */
export function qrDataUrl(text: string): string {
  const code = qrcode(0, ERROR_CORRECTION); // 0: 型番 (大きさ) は中身に合わせて決める
  code.addData(text);
  code.make();
  return code.createDataURL(CELL_SIZE, MARGIN);
}
