"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { skillRuns } from "@/db/schema";
import type { SkillCatalogEntry } from "@/services/skill-runner/skills/catalog";
import { SKILL_CATEGORIES } from "@/services/skill-runner/skills/types";
import { retrySkillRunAction, triggerSkillRunAction } from "./skill-actions";
import { getDocumentDownloadUrlAction } from "../actions";
import { GenericReportView, hasSkillView, renderSkillView, type SkillViewActions } from "./views";
import { RetrievedSources } from "./views/RetrievedSources";

/**
 * A skill_runs row plus whether its structured_output still parses against
 * the skill's current schema (computed server-side in page.tsx, so the
 * schemas never ship to the browser). Only matching outputs go to a
 * dedicated view; the rest render through GenericReportView.
 */
export type SkillRunForPanel = typeof skillRuns.$inferSelect & { outputMatchesSchema: boolean };

const statusColor: Record<string, string> = {
  queued: "text-black/50 dark:text-white/50",
  running: "text-blue-600 dark:text-blue-400",
  completed: "text-green-700 dark:text-green-400",
  failed: "text-red-700 dark:text-red-400",
  needs_input: "text-amber-700 dark:text-amber-400",
};

const primaryButton =
  "rounded-md bg-black px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-black disabled:opacity-50";
// Same action, quieter look, for skills not built for this matter's case type.
const secondaryButton =
  "rounded-md border border-black/20 px-3 py-1.5 text-xs font-medium text-black/70 dark:border-white/20 dark:text-white/70 disabled:opacity-50";

function isOffCaseType(skill: SkillCatalogEntry, matterCaseType: string): boolean {
  return skill.applicableCaseTypes !== null && !(skill.applicableCaseTypes as string[]).includes(matterCaseType);
}

/** The failed run this one retries (input_snapshot.retryOfRunId, set by retrySkillRun), if any. */
function retryOfRunId(run: SkillRunForPanel): string | null {
  const snapshot = run.inputSnapshot as { retryOfRunId?: unknown } | null;
  return typeof snapshot?.retryOfRunId === "string" ? snapshot.retryOfRunId : null;
}

export function SkillRunPanel({
  matterId,
  matterCaseType,
  catalog,
  runs,
  canRun,
}: {
  matterId: string;
  matterCaseType: string;
  catalog: SkillCatalogEntry[];
  runs: SkillRunForPanel[];
  /** False for read-only members: no run or Retry buttons (the actions refuse them too). */
  canRun: boolean;
}) {
  const [pendingSkill, setPendingSkill] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [runError, setRunError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<{ runId: string; message: string } | null>(null);
  const router = useRouter();

  // Skill runs execute in a background worker (see src/worker.ts), so this
  // polls for status transitions instead of getting them for free from a
  // blocking await. Stops itself once no run is queued/running.
  useEffect(() => {
    if (!runs.some((r) => r.status === "queued" || r.status === "running")) return;
    const id = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(id);
  }, [runs, router]);

  function handleRun(skill: SkillCatalogEntry) {
    setPendingSkill(skill.name);
    setRunError(null);
    startTransition(async () => {
      try {
        await triggerSkillRunAction(matterId, skill.name, skill.needsNote ? notes[skill.name] : undefined);
      } catch (err) {
        setRunError(`Could not start ${skill.label}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setPendingSkill(null);
        router.refresh();
      }
    });
  }

  // Queues a new run (a new row; this failed one stays in the list). The
  // refresh shows the new row even when queuing it failed, since a run that
  // could not be queued is recorded as failed.
  function handleRetry(run: SkillRunForPanel) {
    setRetryingId(run.id);
    setRetryError(null);
    startTransition(async () => {
      try {
        const result = await retrySkillRunAction(run.id);
        if (!result.ok) setRetryError({ runId: run.id, message: result.error });
      } catch (err) {
        setRetryError({ runId: run.id, message: err instanceof Error ? err.message : String(err) });
      } finally {
        setRetryingId(null);
        router.refresh();
      }
    });
  }

  const actions: SkillViewActions = {
    downloadDocument: async (documentId) => {
      const url = await getDocumentDownloadUrlAction(documentId);
      window.open(url, "_blank", "noopener,noreferrer");
    },
  };

  const groups = SKILL_CATEGORIES.map((category) => ({
    ...category,
    skills: catalog.filter((s) => s.category === category.id),
  })).filter((g) => g.skills.length > 0);

  // A render helper rather than a nested component, so React doesn't see a
  // new component type (and remount the buttons) on every render.
  function runButton(skill: SkillCatalogEntry) {
    const offType = isOffCaseType(skill, matterCaseType);
    return (
      <button
        key={skill.name}
        type="button"
        disabled={isPending}
        onClick={() => handleRun(skill)}
        title={offType ? `${skill.description} (Not built for ${matterCaseType} matters.)` : skill.description}
        className={offType ? secondaryButton : primaryButton}
      >
        {isPending && pendingSkill === skill.name ? "Running..." : skill.label}
      </button>
    );
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10">
      <h2 className="font-medium">Skill runs</h2>

      {!canRun && (
        <p className="text-xs text-black/50 dark:text-white/50">
          Your role in this firm is read-only: you can open reports, but not start or retry runs.
        </p>
      )}

      {canRun && groups.map((group) => (
        <div key={group.id} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-black/50 dark:text-white/50">
            {group.label}
          </h3>
          {group.skills.some((s) => !s.needsNote) && (
            <div className="flex flex-wrap items-center gap-2">
              {group.skills.filter((s) => !s.needsNote).map((s) => runButton(s))}
            </div>
          )}
          {group.skills
            .filter((s) => s.needsNote)
            .map((s) => (
              <div key={s.name} className="flex flex-col gap-2 rounded-md border border-black/10 p-2 dark:border-white/10">
                <textarea
                  value={notes[s.name] ?? ""}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [s.name]: e.target.value }))}
                  placeholder={s.notePlaceholder ?? `Case note for ${s.label} (optional).`}
                  rows={3}
                  className="rounded-md border border-black/15 bg-transparent px-2 py-1.5 text-xs dark:border-white/20"
                />
                <div>{runButton(s)}</div>
              </div>
            ))}
        </div>
      ))}

      {runError && <p className="text-sm text-red-700 dark:text-red-400">{runError}</p>}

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
                {retryOfRunId(run) && <span className="text-xs text-black/50 dark:text-white/50"> (retry)</span>}
              </span>
              <span className={`text-xs font-medium ${statusColor[run.status] ?? ""}`}>{run.status}</span>
            </button>
            {expandedId === run.id && (
              <div className="border-t border-black/10 p-3 dark:border-white/10">
                {run.status === "failed" && (
                  <div className="mb-3 flex flex-col gap-2">
                    <p className="text-sm text-red-700 dark:text-red-400">{run.errorMessage}</p>
                    {canRun && (
                      <div>
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => handleRetry(run)}
                          title="Runs this skill again as a new run, with the same case note, on the matter's current documents and practice profile. This failed run stays in the list."
                          className={secondaryButton}
                        >
                          {isPending && retryingId === run.id ? "Retrying..." : "Retry"}
                        </button>
                      </div>
                    )}
                    {retryError?.runId === run.id && (
                      <p className="text-xs text-red-700 dark:text-red-400">Could not retry: {retryError.message}</p>
                    )}
                  </div>
                )}
                {run.status === "completed" && Boolean(run.structuredOutput) && (
                  <>
                    <p className="mb-3 text-center text-xs font-semibold uppercase tracking-wide text-black/50 dark:text-white/50">
                      Privileged & Confidential - Attorney Work Product
                    </p>
                    <RunOutput run={run} actions={actions} />
                  </>
                )}
                {(run.status === "completed" || run.status === "failed") && (
                  <RetrievedSources
                    verificationLog={run.verificationLog}
                    output={run.status === "completed" ? run.structuredOutput : null}
                  />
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

function RunOutput({ run, actions }: { run: SkillRunForPanel; actions: SkillViewActions }) {
  const dedicated = run.outputMatchesSchema ? renderSkillView(run.skillName, run.structuredOutput, actions) : null;
  if (dedicated) return dedicated;
  return (
    <>
      {hasSkillView(run.skillName) && (
        <p className="mb-3 text-xs text-black/50 dark:text-white/50">
          This run was produced by an earlier version of the {run.skillName} report format, so it is shown in the
          generic layout.
        </p>
      )}
      <GenericReportView output={run.structuredOutput} />
    </>
  );
}
