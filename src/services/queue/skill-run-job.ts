import "server-only";

export const SKILL_RUN_QUEUE = "skill-run";

export type SkillRunJobData = {
  skillRunId: string;
  tenantId: string;
};
