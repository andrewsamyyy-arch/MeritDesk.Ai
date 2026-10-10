"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { skillRuns } from "@/db/schema";
import type {
  SupportedSkillName,
  ClaimEvaluationOutput,
  PacketReviewOutput,
  I130ExpediteBuildOutput,
  AosPacketReviewOutput,
  VawaPacketReviewOutput,
} from "@/services/skill-runner/schemas";
import { triggerSkillRunAction } from "./skill-actions";
import { getDocumentDownloadUrlAction } from "../actions";
import {
  ClaimEvaluationView,
  PacketReviewView,
  I130ExpediteBuildView,
  AosPacketReviewView,
  VawaPacketReviewView,
} from "./SkillRunOutput";

type SkillRun = typeof skillRuns.$inferSelect;

const SKILLS: { name: SupportedSkillName; label: string; needsNote?: boolean }[] = [
  { name: "claim-evaluation", label: "Run claim evaluation" },
  { name: "packet-review", label: "Run packet review" },
  { name: "i130-expedite-build", label: "Build I-130 expedite request", needsNote: true },
  { name: "aos-packet-review", label: "Run AOS packet review" },
  { name: "vawa-packet-review", label: "Run VAWA packet review" },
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
  const [attorneyNote, setAttorneyNote] = useState("");
  const router = useRouter();

  // Skill runs now execute in a background worker (see src/worker.ts), so
  // this polls for status transitions instead of getting them for free from
  // a blocking await. Stops itself once no run is queued/running.
  useEffect(() => {
    if (!runs.some((r) => r.status === "queued" || r.status === "running")) return;
    const id = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(id);
  }, [runs, router]);

  function handleRun(skillName: SupportedSkillName, needsNote?: boolean) {
    setPendingSkill(skillName);
    startTransition(async () => {
      try {
        await triggerSkillRunAction(matterId, skillName, needsNote ? attorneyNote : undefined);
      } finally {
        setPendingSkill(null);
        router.refresh();
      }
    });
  }

  async function handleDownloadLetter(documentId: string) {
    const url = await getDocumentDownloadUrlAction(documentId);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10">
      <h2 className="font-medium">Skill runs</h2>

      <textarea
        value={attorneyNote}
        onChange={(e) => setAttorneyNote(e.target.value)}
        placeholder="Case note for I-130 expedite build (optional): the I-797C receipt details, what's urgent, and in your own words why. Everything else comes from uploaded documents."
        rows={3}
        className="rounded-md border border-black/15 bg-transparent px-2 py-1.5 text-xs dark:border-white/20"
      />

      <div className="flex items-center gap-2">
        {SKILLS.map((s) => (
          <button
            key={s.name}
            type="button"
            disabled={isPending}
            onClick={() => handleRun(s.name, s.needsNote)}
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
                    {run.skillName === "claim-evaluation" && (
                      <ClaimEvaluationView output={run.structuredOutput as ClaimEvaluationOutput} />
                    )}
                    {run.skillName === "packet-review" && (
                      <PacketReviewView output={run.structuredOutput as PacketReviewOutput} />
                    )}
                    {run.skillName === "i130-expedite-build" && (
                      <I130ExpediteBuildView
                        output={run.structuredOutput as I130ExpediteBuildOutput}
                        onDownloadLetter={handleDownloadLetter}
                      />
                    )}
                    {run.skillName === "aos-packet-review" && (
                      <AosPacketReviewView output={run.structuredOutput as AosPacketReviewOutput} />
                    )}
                    {run.skillName === "vawa-packet-review" && (
                      <VawaPacketReviewView output={run.structuredOutput as VawaPacketReviewOutput} />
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
