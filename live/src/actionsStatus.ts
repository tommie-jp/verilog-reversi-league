// ライブのページで、トンネルにつながる前に出す、GitHub Actions の実行とジョブの様子。
// 読むのは GitHub の REST API (ログインなし)。組み立てと形の確かめは shared/actionsStatus.ts。
import { jobLine, parseActiveRun, parseJobs, type JobView } from "../shared/actionsStatus.ts";
import { element } from "./dom.ts";

const API = "https://api.github.com/repos/tommie-jp/verilog-reversi-league/actions";
const WORKFLOW = "league.yml";
// 残りの回数がこれを切ったら、読む間隔を空ける (ログインなしは 1 時間に 60 回まで。同じ IP の人と分け合う)
export const LOW_REMAINING = 10;

/** API を読んだ結果。limited は回数の上限に当たったか、残りが少ない。 */
export interface ApiResult<T> {
  readonly value: T;
  readonly isLimited: boolean;
}

class RateLimitedError extends Error {}

export function isRateLimited(error: unknown): boolean {
  return error instanceof RateLimitedError;
}

async function getJson(path: string): Promise<ApiResult<unknown>> {
  const response = await fetch(`${API}/${path}`, { headers: { Accept: "application/vnd.github+json" } });
  if (response.status === 403 || response.status === 429) throw new RateLimitedError("GitHub API の回数の上限");
  if (!response.ok) throw new Error(`GitHub API が ${response.status} を返した`);
  const remaining = Number(response.headers.get("x-ratelimit-remaining") ?? "Infinity");
  return { value: await response.json(), isLimited: remaining < LOW_REMAINING };
}

/** 順位表のワークフローの、まだ終わっていない実行の番号。無ければ null。 */
export async function fetchActiveRun(): Promise<ApiResult<number | null>> {
  const { value, isLimited } = await getJson(`workflows/${WORKFLOW}/runs?per_page=1`);
  return { value: parseActiveRun(value), isLimited };
}

/** 実行のジョブの一覧。形が違えば投げる。 */
export async function fetchJobs(run: number): Promise<ApiResult<JobView[]>> {
  const { value, isLimited } = await getJson(`runs/${run}/jobs?per_page=20`);
  const jobs = parseJobs(value);
  if (jobs === null) throw new Error("ジョブの一覧の形が違う");
  return { value: jobs, isLimited };
}

/** ジョブの一覧を root に描く。名前は文字としてだけ描く。 */
export function renderJobs(root: HTMLElement, jobs: readonly JobView[], now: number): void {
  const items = jobs.map((job) => {
    const { mark, detail } = jobLine(job, now);
    const item = element("li", `job-${job.status}`);
    item.append(element("span", "job-mark", mark), element("span", "job-name", job.name), element("span", "job-detail", detail));
    return item;
  });
  const list = element("ul", "action-jobs-list");
  list.append(...items);
  root.replaceChildren(list);
}
