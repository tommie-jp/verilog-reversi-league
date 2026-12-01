// ライブのページ (src/actionMain.ts) が、トンネルにつながる前に出す、GitHub Actions の実行とジョブの様子。
// 順位表の実行が始まってから、対局のジョブがライブのサーバーとトンネルを立て、live のジョブがその場所を
// Pages に書くまで、数分かかる。その間も「始まった」ことと、どのジョブのどの段にいるかを見せる。
// GitHub の REST API は、公開リポジトリならログインなしで読める (1 時間に 60 回まで)。
// 画面にもブラウザの API にも触らないので、Node の試験 (test/actionsStatus.test.ts) から呼べる。

const MAX_RUN_ID = Number.MAX_SAFE_INTEGER;
const MAX_JOBS = 20;
const MAX_NAME_LENGTH = 200;

export type JobStatus = "queued" | "in_progress" | "completed" | "waiting" | "pending" | "requested";

/** 1 つのジョブの様子。 */
export interface JobView {
  readonly name: string;
  readonly status: JobStatus;
  // 終わったときの結果 (success・failure・skipped・cancelled など)。終わっていなければ null
  readonly conclusion: string | null;
  // 始まった時刻と終わった時刻 (ミリ秒)。分からなければ null
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  // いま動いている段 (ステップ) と、その始まりの時刻。動いていなければ null
  readonly step: { readonly name: string; readonly startedAt: number | null } | null;
}

const STATUSES: ReadonlySet<string> = new Set(["queued", "in_progress", "completed", "waiting", "pending", "requested"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_NAME_LENGTH ? value : null;
}

function time(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isStatus(value: unknown): value is JobStatus {
  return typeof value === "string" && STATUSES.has(value);
}

/** ワークフローの実行の一覧 (新しい順の 1 件目) から、まだ終わっていない実行の番号を取る。無ければ null。 */
export function parseActiveRun(data: unknown): number | null {
  if (!isRecord(data) || !Array.isArray(data.workflow_runs)) return null;
  const run: unknown = data.workflow_runs[0];
  if (!isRecord(run)) return null;
  const { id, status } = run;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > MAX_RUN_ID) return null;
  return isStatus(status) && status !== "completed" ? id : null;
}

function parseStep(data: unknown): JobView["step"] {
  if (!Array.isArray(data)) return null;
  const step: unknown = data.find((item: unknown) => isRecord(item) && item.status === "in_progress");
  if (!isRecord(step)) return null;
  const name = text(step.name);
  return name === null ? null : { name, startedAt: time(step.started_at) };
}

function parseJob(data: unknown): JobView | null {
  if (!isRecord(data)) return null;
  const name = text(data.name);
  if (name === null || !isStatus(data.status)) return null;
  return {
    name,
    status: data.status,
    conclusion: text(data.conclusion),
    startedAt: time(data.started_at),
    completedAt: time(data.completed_at),
    step: data.status === "in_progress" ? parseStep(data.steps) : null,
  };
}

/** 実行のジョブの一覧。形の違うジョブは飛ばす。一覧の形が違えば null。 */
export function parseJobs(data: unknown): JobView[] | null {
  if (!isRecord(data) || !Array.isArray(data.jobs)) return null;
  return data.jobs
    .slice(0, MAX_JOBS)
    .map(parseJob)
    .filter((job): job is JobView => job !== null);
}

/** すべてのジョブが終わったか (実行が終わったか)。 */
export function isRunFinished(jobs: readonly JobView[]): boolean {
  return jobs.length > 0 && jobs.every((job) => job.status === "completed");
}

/** 経った時間を「12 秒」「3 分」で表す。 */
export function elapsedText(fromMs: number, toMs: number): string {
  const seconds = Math.max(0, Math.round((toMs - fromMs) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分`;
}

const CONCLUSIONS: Readonly<Record<string, string>> = {
  success: "済み",
  failure: "失敗",
  cancelled: "取り消し",
  skipped: "飛ばした",
  timed_out: "時間切れ",
};

/** ジョブの 1 行 (印と説明)。now はミリ秒。 */
export function jobLine(job: JobView, now: number): { readonly mark: string; readonly detail: string } {
  if (job.status === "completed") {
    const result = CONCLUSIONS[job.conclusion ?? ""] ?? (job.conclusion ?? "終わった");
    const took =
      job.startedAt !== null && job.completedAt !== null ? ` (${elapsedText(job.startedAt, job.completedAt)})` : "";
    return { mark: job.conclusion === "success" ? "✓" : job.conclusion === "skipped" ? "–" : "✗", detail: result + took };
  }
  if (job.status !== "in_progress") return { mark: "○", detail: "待ち" };
  const since = job.step?.startedAt ?? job.startedAt;
  const elapsed = since === null ? "" : ` (${elapsedText(since, now)})`;
  return { mark: "●", detail: `${job.step?.name ?? "動いている"}${elapsed}` };
}
