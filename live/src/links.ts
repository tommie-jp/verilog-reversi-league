// 名前を GitHub のページへのリンクにする所。画面に触らないので、Node の試験 (test/links.test.ts) から呼べる。
// 名前の決まりは、league/entries.py (ID と CPU 名) と league/run.py (参考の相手は ref/<名前>) と同じ。
// 決まりに合わない名前はリンクにせず、文字だけにする。

export const REPO_URL = "https://github.com/tommie-jp/verilog-reversi-league";
const GITHUB_URL = "https://github.com";
const TREE_URL = `${REPO_URL}/tree/main`;
const BLOB_URL = `${REPO_URL}/blob/main`;

// league/entries.py の ID_PATTERN・CPU_NAME_PATTERN・ADMIN_ID_MARK と同じ
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const CPU_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const ADMIN_ID_MARK = "--";

// 参考の相手 (league/opponents/ の REFERENCE_OPPONENTS) と、そのプログラムのファイル
const REFERENCE_PREFIX = "ref";
const REFERENCE_DIR = "league/opponents";
const REFERENCE_FILES: Readonly<Record<string, string>> = {
  greedy: "greedy_player.py",
  random: "random_player.py",
};

/** 名前の一部と、そのリンク先。リンクにしない部分は href が null。 */
export interface LinkPart {
  readonly text: string;
  readonly href: string | null;
}

const SEPARATOR: LinkPart = { text: "/", href: null };

function referenceParts(key: string): LinkPart[] {
  const file = Object.hasOwn(REFERENCE_FILES, key) ? REFERENCE_FILES[key] : undefined;
  return [
    { text: REFERENCE_PREFIX, href: `${TREE_URL}/${REFERENCE_DIR}` },
    SEPARATOR,
    { text: key, href: file === undefined ? null : `${BLOB_URL}/${REFERENCE_DIR}/${file}` },
  ];
}

function entryParts(owner: string, cpu: string): LinkPart[] {
  // 管理者用の ID (entries/test--bot/ など) は GitHub のユーザーではないので、プロフィールへはつながない
  const ownerHref = owner.includes(ADMIN_ID_MARK) ? null : `${GITHUB_URL}/${owner}`;
  return [{ text: owner, href: ownerHref }, SEPARATOR, { text: cpu, href: `${TREE_URL}/entries/${owner}/${cpu}` }];
}

/** CPU の名前 (「<ID>/<CPU 名>」か「ref/<名前>」) を、リンクにする部分に分ける。 */
export function playerParts(name: string): LinkPart[] {
  const plain = [{ text: name, href: null }];
  const parts = name.split("/");
  if (parts.length !== 2) return plain;
  const [owner, cpu] = parts;
  if (!CPU_NAME_PATTERN.test(cpu)) return plain;
  if (owner === REFERENCE_PREFIX) return referenceParts(cpu);
  return ID_PATTERN.test(owner) ? entryParts(owner, cpu) : plain;
}
