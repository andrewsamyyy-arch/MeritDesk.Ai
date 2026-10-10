import "./load-env";
import type { Job, PgBoss } from "pg-boss";
import { getBoss } from "./services/queue/boss";
import {
  SKILL_RUN_QUEUE,
  SKILL_RUN_HEARTBEAT_REFRESH_SECONDS,
  type SkillRunJobData,
} from "./services/queue/skill-run-job";
import { DOCUMENT_INGEST_QUEUE, type DocumentIngestJobData } from "./services/queue/document-ingest-job";
import { STUCK_RUN_SWEEP_CRON, STUCK_RUN_SWEEP_QUEUE } from "./services/queue/stuck-run-sweep-job";
import { processSkillRun } from "./services/skill-runner/run";
import { sweepStuckSkillRuns } from "./services/skill-runner/stuck-runs";
import { processDocumentIngest, logIngestToolAvailability } from "./services/ingest/ingest";
import { failUnfinishedSkillRun } from "./lib/skill-runs/service";
import { SYSTEM_ACTORS } from "./lib/audit/service";

// On SIGTERM/SIGINT the worker stops taking jobs and waits this long for
// the ones in progress before giving up on them. It must stay below
// kill_timeout in fly.worker.toml (120s), which is when Fly kills the
// process outright; the difference is time to record the outcome. Upload
// scans (tens of seconds) usually finish; most skill runs take longer and
// are marked failed so they can be retried at once.
const DEFAULT_SHUTDOWN_GRACE_SECONDS = 90;
const MAX_SHUTDOWN_GRACE_SECONDS = 280;

const SHUTDOWN_INTERRUPTED_MESSAGE =
  "This run was interrupted: the background worker shut down (a deploy or restart) before the run finished. " +
  "No report was saved. Use Retry to run it again.";

// Skill runs this process is working on (skillRunId -> tenantId). Whatever
// is still here when a shutdown gives up waiting is marked failed.
const inFlightSkillRuns = new Map<string, string>();

function shutdownGraceSeconds(): number {
  const raw = process.env.WORKER_SHUTDOWN_GRACE_SECONDS;
  if (!raw) return DEFAULT_SHUTDOWN_GRACE_SECONDS;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_SHUTDOWN_GRACE_SECONDS) {
    console.warn(
      `[worker] WORKER_SHUTDOWN_GRACE_SECONDS="${raw}" is not a number from 1 to ${MAX_SHUTDOWN_GRACE_SECONDS}; ` +
        `using ${DEFAULT_SHUTDOWN_GRACE_SECONDS}`
    );
    return DEFAULT_SHUTDOWN_GRACE_SECONDS;
  }
  return seconds;
}

async function main() {
  await logIngestToolAvailability();
  const boss = await getBoss();

  // Skill-run jobs are sent with a heartbeat (enqueueSkillRun); pg-boss
  // refreshes it from this process every SKILL_RUN_HEARTBEAT_REFRESH_SECONDS
  // while the handler runs, so a dead worker's job is failed within minutes.
  await boss.work<SkillRunJobData>(
    SKILL_RUN_QUEUE,
    { heartbeatRefreshSeconds: SKILL_RUN_HEARTBEAT_REFRESH_SECONDS },
    async ([job]: Job<SkillRunJobData>[]) => {
      console.log(`[worker] processing SkillRun ${job.data.skillRunId} (tenant ${job.data.tenantId})`);
      inFlightSkillRuns.set(job.data.skillRunId, job.data.tenantId);
      try {
        await processSkillRun(job.data.skillRunId, job.data.tenantId);
      } finally {
        inFlightSkillRuns.delete(job.data.skillRunId);
      }
      console.log(`[worker] finished SkillRun ${job.data.skillRunId}`);
    }
  );

  // Malware scan + text extraction for each upload (src/services/ingest/ingest.ts).
  // Its own queue, so a long skill run never holds up scanning new uploads.
  await boss.work<DocumentIngestJobData>(DOCUMENT_INGEST_QUEUE, async ([job]: Job<DocumentIngestJobData>[]) => {
    console.log(`[worker] ingesting document ${job.data.documentId} (tenant ${job.data.tenantId})`);
    await processDocumentIngest(job.data.documentId, job.data.tenantId);
    console.log(`[worker] finished ingesting document ${job.data.documentId}`);
  });

  // Every 5 minutes: fail skill runs a dead worker left "running", and
  // "queued" runs no job will ever start (src/services/skill-runner/stuck-runs.ts).
  // schedule() is an upsert, so every worker start re-registers the same schedule.
  await boss.work(STUCK_RUN_SWEEP_QUEUE, async () => {
    const result = await sweepStuckSkillRuns();
    for (const run of result.failed) {
      console.warn(`[worker] stuck-run sweep failed SkillRun ${run.skillRunId} (tenant ${run.tenantId}): ${run.reason}`);
    }
    if (result.skipped > 0) {
      console.warn(`[worker] stuck-run sweep could not check ${result.skipped} run(s); they are checked again next time`);
    }
  });
  await boss.schedule(STUCK_RUN_SWEEP_QUEUE, STUCK_RUN_SWEEP_CRON);

  installShutdownHandlers(boss);
  console.log(
    `[worker] listening on "${SKILL_RUN_QUEUE}", "${DOCUMENT_INGEST_QUEUE}" and "${STUCK_RUN_SWEEP_QUEUE}" ` +
      `(sweep schedule "${STUCK_RUN_SWEEP_CRON}")`
  );
}

/**
 * Graceful shutdown. Fly sends kill_signal (SIGTERM, set in fly.worker.toml;
 * Fly's own default is SIGINT) when it stops the machine for a deploy or
 * restart, and kills the process kill_timeout later. Ctrl+C sends SIGINT.
 *
 * 1. boss.stop: every worker stops fetching, in-flight handlers get up to
 *    the grace period to finish, then pg-boss fails the jobs still active
 *    (upload scans have retries left and are picked up again by the next
 *    worker; skill-run jobs have none) and closes its connections.
 * 2. Skill runs still in progress are marked failed with a message saying
 *    to use Retry, instead of sitting "running" until the stuck-run sweep
 *    notices. Runs that finished meanwhile are left alone.
 *
 * A second signal stops waiting: in-progress runs are marked failed and the
 * process exits at once.
 */
function installShutdownHandlers(boss: PgBoss) {
  let shuttingDown = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      console.warn(`[worker] ${signal} again: not waiting for in-flight jobs any longer`);
      void markInterruptedSkillRuns().finally(() => process.exit(1));
      return;
    }
    shuttingDown = true;
    shutdown(boss, signal).then(
      () => process.exit(0),
      (err) => {
        console.error("[worker] shutdown failed:", err);
        process.exit(1);
      }
    );
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}

async function shutdown(boss: PgBoss, signal: NodeJS.Signals): Promise<void> {
  const graceSeconds = shutdownGraceSeconds();
  console.log(
    `[worker] ${signal} received: taking no new jobs; waiting up to ${graceSeconds}s for jobs in progress ` +
      `(${inFlightSkillRuns.size} skill run(s))`
  );
  try {
    await boss.stop({ graceful: true, timeout: graceSeconds * 1000 });
  } catch (err) {
    console.error("[worker] pg-boss did not stop cleanly:", err);
  }
  await markInterruptedSkillRuns();
  console.log("[worker] shutdown complete");
}

async function markInterruptedSkillRuns(): Promise<void> {
  await Promise.all(
    [...inFlightSkillRuns].map(async ([skillRunId, tenantId]) => {
      try {
        const changed = await failUnfinishedSkillRun({
          tenantId,
          skillRunId,
          fromStatuses: ["queued", "running"],
          errorMessage: SHUTDOWN_INTERRUPTED_MESSAGE,
          actor: SYSTEM_ACTORS.workerShutdown,
          reason: "worker_shutdown",
        });
        if (changed) console.warn(`[worker] marked SkillRun ${skillRunId} failed: interrupted by shutdown`);
      } catch (err) {
        // The stuck-run sweep fails it later (its job's heartbeat stops).
        console.error(`[worker] could not mark SkillRun ${skillRunId} failed during shutdown:`, err);
      }
    })
  );
}

main().catch((err) => {
  console.error("[worker] fatal error:", err);
  process.exit(1);
});
