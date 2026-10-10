import "dotenv/config";
import type { Job } from "pg-boss";
import { getBoss } from "./services/queue/boss";
import { SKILL_RUN_QUEUE, type SkillRunJobData } from "./services/queue/skill-run-job";
import { processSkillRun } from "./services/skill-runner/run";

async function main() {
  const boss = await getBoss();
  await boss.work<SkillRunJobData>(SKILL_RUN_QUEUE, async ([job]: Job<SkillRunJobData>[]) => {
    console.log(`[worker] processing SkillRun ${job.data.skillRunId} (tenant ${job.data.tenantId})`);
    await processSkillRun(job.data.skillRunId, job.data.tenantId);
    console.log(`[worker] finished SkillRun ${job.data.skillRunId}`);
  });
  console.log(`[worker] listening on "${SKILL_RUN_QUEUE}"`);
}

main().catch((err) => {
  console.error("[worker] fatal error:", err);
  process.exit(1);
});
