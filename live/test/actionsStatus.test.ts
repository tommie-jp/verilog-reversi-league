// トンネルにつながる前に出す、Actions の実行とジョブの様子 (shared/actionsStatus.ts) の試験。
import assert from "node:assert/strict";
import test from "node:test";
import { elapsedText, isRunFinished, jobLine, parseActiveRun, parseJobs } from "../shared/actionsStatus.ts";

const T0 = Date.parse("2026-12-01T18:42:00Z");

test("終わっていない実行だけ番号を返す", () => {
  assert.equal(parseActiveRun({ workflow_runs: [{ id: 46717788290, status: "in_progress" }] }), 46717788290);
  assert.equal(parseActiveRun({ workflow_runs: [{ id: 46717788290, status: "queued" }] }), 46717788290);
  assert.equal(parseActiveRun({ workflow_runs: [{ id: 46717788290, status: "completed" }] }), null);
  assert.equal(parseActiveRun({ workflow_runs: [] }), null);
  assert.equal(parseActiveRun({ workflow_runs: [{ id: "1", status: "queued" }] }), null);
  assert.equal(parseActiveRun(null), null);
});

test("ジョブの一覧から、動いている段を取る。形の違うジョブは飛ばす", () => {
  const jobs = parseJobs({
    jobs: [
      { name: "page", status: "completed", conclusion: "success", started_at: "2026-12-01T18:42:05Z", completed_at: "2026-12-01T18:42:20Z", steps: [] },
      {
        name: "play",
        status: "in_progress",
        conclusion: null,
        started_at: "2026-12-01T18:42:23Z",
        completed_at: null,
        steps: [
          { name: "道具を入れる", status: "completed", started_at: "2026-12-01T18:42:26Z" },
          { name: "全員の対戦に出す CPU を lint にかけ、プログラムにする", status: "in_progress", started_at: "2026-12-01T18:42:30Z" },
        ],
      },
      { name: 42, status: "queued" },
      { name: "site", status: "queued", conclusion: null, started_at: null, completed_at: null, steps: [] },
    ],
  });
  assert.ok(jobs !== null);
  assert.deepEqual(
    jobs.map((job) => job.name),
    ["page", "play", "site"],
  );
  assert.deepEqual(jobs[1].step, {
    name: "全員の対戦に出す CPU を lint にかけ、プログラムにする",
    startedAt: Date.parse("2026-12-01T18:42:30Z"),
  });
  assert.equal(isRunFinished(jobs), false);
  assert.equal(parseJobs({ jobs: "x" }), null);
});

test("ジョブの 1 行は、済み・動いている段と経った時間・待ちを出す", () => {
  const base = { conclusion: null, startedAt: null, completedAt: null, step: null } as const;
  assert.deepEqual(
    jobLine({ ...base, name: "page", status: "completed", conclusion: "success", startedAt: T0, completedAt: T0 + 15_000 }, T0),
    { mark: "✓", detail: "済み (15 秒)" },
  );
  assert.deepEqual(
    jobLine({ ...base, name: "play", status: "in_progress", startedAt: T0, step: { name: "総当たり", startedAt: T0 + 60_000 } }, T0 + 245_000),
    { mark: "●", detail: "総当たり (3 分)" },
  );
  assert.deepEqual(jobLine({ ...base, name: "site", status: "queued" }, T0), { mark: "○", detail: "待ち" });
  assert.deepEqual(jobLine({ ...base, name: "live", status: "completed", conclusion: "failure" }, T0), {
    mark: "✗",
    detail: "失敗",
  });
});

test("経った時間は、1 分までは秒、それより後は分", () => {
  assert.equal(elapsedText(0, 59_400), "59 秒");
  assert.equal(elapsedText(0, 61_000), "1 分");
  assert.equal(elapsedText(10_000, 0), "0 秒");
});
