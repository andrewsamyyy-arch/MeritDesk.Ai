"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { skillRuns } from "@/db/schema";
import type { SupportedSkillName, ClaimEvaluationOutput, PacketReviewOutput } from "@/services/skill-runner/schemas";
import { triggerSkillRunAction } from "./skill-actions";
import { ClaimEvaluationView, PacketReviewView } from "./SkillRunOutput";

type SkillRun = typeof skillRuns.$inferSelect;

const SKILLS: { name: SupportedSkillName; label: string }[] = [
  { name: "claim-evaluation", label: "Run claim evaluation" },
  { name: "packet-review", label: "Run packet review" },
];

const statusColor: Record<string, string> = {
  queued: "text-black/50 dark:text-white/50",
  running: "text-blue-600 dark:text-blue-400",
  completed: "text-green-700 dark:text-green-400",
  failed: "text-red-700 dark:text-red-400",
  needs_input: "text-amber-700 dark:text-amber-400",
};

export function SkillRunPanel({ matterId, runs }: { matterId: string; runs: SkillRun[] }) {
  const [pendingSkill, setPendingSkill] = useState<SupportedSkillName | null>(null);
  const [isPending, startTransition] = useTransition();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const router = useRouter();

  function handleRun(skillName: SupportedSkillName) {
    setPendingSkill(skillName);
    startTransition(async () => {
      try {
        await triggerSkillRunAction(matterId, skillName);
      } finally {
        setPendingSkill(null);
        router.refresh();
      }
    });
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10">
      <h2 className="font-medium">Skill runs</h2>
      <div className="flex items-center gap-2">
        {SKILLS.map((s) => (
          <button
            key={s.name}
            type="button"
            disabled={isPending}
            onClick={() => handleRun(s.name)}
            className="rounded-md bg-black px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-black disabled:opacity-50"
          >
            {isPending && pendingSkill === s.name ? "Running..." : s.label}
          </button>
        ))}
      </div>

      <ul className="flex flex-col gap-2">
        {runs.map((run) => (
          <li key={run.id} className="rounded-md border border-black/10 dark:border-white/10">
            <button
              type="button"
              className="flex w-full items-center justify-between px-3 py-2 text-left text-sm"
              onClick={() => setExpandedId(expandedId === run.id ? null : run.id)}
            >
              <span>
                {run.skillName} <span className="text-xs text-black/50 dark:text-white/50">v{run.skillVersion}</span>
              </span>
              <span className={`text-xs font-medium ${statusColor[run.status] ?? ""}`}>{run.status}</span>
            </button>
            {expandedId === run.id && (
              <div className="border-t border-black/10 p-3 dark:border-white/10">
                {run.status === "failed" && (
                  <p className="text-sm text-red-700 dark:text-red-400">{run.errorMessage}</p>
                )}
                {run.status === "completed" && Boolean(run.structuredOutput) && (
                  <>
                    <p className="mb-3 text-center text-xs font-semibold uppercase tracking-wide text-black/50 dark:text-white/50">
                      Privileged & Confidential — Attorney Work Product
                    </p>
                    {run.skillName === "claim-evaluation" ? (
                      <ClaimEvaluationView output={run.structuredOutput as ClaimEvaluationOutput} />
                    ) : (
                      <PacketReviewView output={run.structuredOutput as PacketReviewOutput} />
                    )}
                  </>
                )}
              </div>
            )}
          </li>
        ))}
        {runs.length === 0 && <li className="text-sm text-black/50 dark:text-white/50">No skill runs yet.</li>}
      </ul>
    </section>
  );
}
