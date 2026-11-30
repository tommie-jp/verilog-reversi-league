// 進み具合のページの版の、最後の数字を 1 つ増やす (0.0.1 → 0.0.2)。npm run build がビルドの前に呼ぶ。
// 書き換えるのは shared/appVersion.ts の APP_VERSION と、package.json の version。
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const VERSION_FILE = path.join(ROOT, "shared", "appVersion.ts");
const PACKAGE_FILE = path.join(ROOT, "package.json");
const VERSION_PATTERN = /APP_VERSION = "(\d+)\.(\d+)\.(\d+)"/;

const source = fs.readFileSync(VERSION_FILE, "utf8");
const match = VERSION_PATTERN.exec(source);
if (match === null) {
  console.error(`エラー: ${VERSION_FILE} に APP_VERSION = "x.y.z" がありません`);
  process.exit(1);
}
const [, major, minor, patch] = match;
const next = `${major}.${minor}.${Number(patch) + 1}`;
fs.writeFileSync(VERSION_FILE, source.replace(VERSION_PATTERN, `APP_VERSION = "${next}"`));

const pkg = JSON.parse(fs.readFileSync(PACKAGE_FILE, "utf8")) as { version: string };
fs.writeFileSync(PACKAGE_FILE, `${JSON.stringify({ ...pkg, version: next }, null, 2)}\n`);
console.error(`版を ${major}.${minor}.${patch} から ${next} に上げた`);
