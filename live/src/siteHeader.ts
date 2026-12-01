// 順位表のサイト (成績・履歴のページ。league/site.py が作る) のヘッダーの「QR」を動かす。
// サイトのページは Vite を通さないので、この入口だけを決まった名前 (live/assets/site-header.js) で作り、
// ページが <script type="module"> で読む。再生とライブのページと同じ QR の部品 (qr.ts) を使う。
import { setUpQr } from "./qr.ts";

function start(): void {
  const button = document.getElementById("qr-open");
  const dialog = document.getElementById("qr-dialog");
  const image = document.getElementById("qr-image");
  const urlText = document.getElementById("qr-url");
  if (
    !(button instanceof HTMLButtonElement) ||
    !(dialog instanceof HTMLDialogElement) ||
    !(image instanceof HTMLImageElement) ||
    urlText === null
  ) {
    return; // QR を置いていないページ (手元の preview) では何もしない
  }
  setUpQr(button, dialog, image, urlText);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
