import "server-only";

export const SKILL_RUN_QUEUE = "skill-run";

export type SkillRunJobData = {
  skillRunId: string;
  tenantId: string;
};

// How long pg-boss lets a skill-run job stay active before it fails it. A
// run's own wall clock (RUN_DEADLINE_MS in run.ts) is an hour shorter, so a
// live run always records its own outcome first.
export const SKILL_RUN_JOB_EXPIRE_SECONDS = 4 * 60 * 60;

// pg-boss heartbeats: while a handler runs, the worker refreshes its job's
// heartbeat every SKILL_RUN_HEARTBEAT_REFRESH_SECONDS. If the worker dies
// (crash, OOM kill, machine stop), the refreshes stop and pg-boss's
// supervisor fails the job once the heartbeat is this old, instead of
// leaving it "active" until the 4-hour expiry. The stuck-run sweep
// (src/services/skill-runner/stuck-runs.ts) then fails the run's row.
// Generous on purpose: a live worker would have to miss five refreshes in a
// row (for example a long database outage) before its job is failed.
export const SKILL_RUN_JOB_HEARTBEAT_SECONDS = 5 * 60;
export const SKILL_RUN_HEARTBEAT_REFRESH_SECONDS = 60;
