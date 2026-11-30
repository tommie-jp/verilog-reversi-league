// Vite で作ったページ (dist/) を配る。
//   - dist/ の外のファイルは返さない (道を正規化してから、dist/ の中かを確かめる)。ドットで始まるファイルも返さない
//   - index.html には、ページの版 (__PAGE_HASH__) を埋める。開いたままのページが、サーバーが新しくなったかを知るのに使う
import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

const INDEX = "index.html";
const PAGE_HASH_PLACEHOLDER = "__PAGE_HASH__";
const PAGE_HASH_LENGTH = 12;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".wav": "audio/wav",
};

export interface StaticSite {
  // ページの版。index.html の中身から作る (Vite は、中身が変わると部品の名前を変え、index.html も変わる)
  readonly pageHash: string;
  /** 道に当たるファイルを返す。当たらなければ false (呼んだ側が 404 を返す)。 */
  serve(urlPath: string, response: http.ServerResponse): boolean;
}

/** dist/ を読む。index.html が無ければ null (ページをまだ作っていない)。 */
export function loadStaticSite(distDir: string): StaticSite | null {
  const root = path.resolve(distDir);
  let index: string;
  try {
    index = fs.readFileSync(path.join(root, INDEX), "utf8");
  } catch {
    return null;
  }
  const pageHash = crypto.createHash("sha1").update(index).digest("hex").slice(0, PAGE_HASH_LENGTH);
  const page = index.replaceAll(PAGE_HASH_PLACEHOLDER, pageHash);

  function resolve(urlPath: string): string | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath.split("?")[0]);
    } catch {
      return null;
    }
    if (decoded.includes("\0") || decoded.split("/").some((part) => part.startsWith("."))) return null;
    const file = path.resolve(root, `.${decoded}`);
    if (!file.startsWith(root + path.sep)) return null;
    return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
  }

  return {
    pageHash,
    serve(urlPath, response) {
      if (urlPath === "/" || urlPath === `/${INDEX}`) {
        response.writeHead(200, { "Content-Type": CONTENT_TYPES[".html"], "Cache-Control": "no-store" }).end(page);
        return true;
      }
      const file = resolve(urlPath);
      if (file === null) return false;
      const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
      // Vite の部品は、中身が変わると名前も変わるので、長く覚えさせてよい
      const cache = urlPath.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store";
      response.writeHead(200, { "Content-Type": type, "Cache-Control": cache }).end(fs.readFileSync(file));
      return true;
    },
  };
}
