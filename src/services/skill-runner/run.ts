import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { skillDefinitions, skillRuns, matters, documents, practiceProfileVersions } from "@/db/schema";
import { SKILL_SCHEMAS, type SupportedSkillName } from "./schemas";
import { buildSystemPrompt, buildUserContext } from "./prompt";
import { getSkillTools, cleanupGeneratedDocuments, type ToolExecutionContext } from "./tools";
import { getBoss } from "@/services/queue/boss";
import { SKILL_RUN_QUEUE } from "@/services/queue/skill-run-job";

const anthropic = new Anthropic();

// Bounded agentic loop. Report-only skills (claim-evaluation, packet-review)
// typically finish in 1-2 turns; skills with extra tools (i130-expedite-build:
// live verification fetches, docx generation, visual self-QA) need more
// round-trips before submit_report — this is still a bounded loop, not an
// open-ended agent, so a generous but finite cap is enough.
const MAX_ITERATIONS = 12;

async function loadBundledReferences(skillName: string): Promise<{ path: string; content: string }[]> {
  const refsDir = path.join(process.cwd(), "skills-content", skillName, "references");
  try {
    const files = await fs.readdir(refsDir);
    const mdFiles = files.filter((f) => f.endsWith(".md"));
    return await Promise.all(
      mdFiles.map(async (f) => ({
        path: `references/${f}`,
        content: await fs.readFile(path.join(refsDir, f), "utf-8"),
      }))
    );
  } catch {
    return []; // this skill has no bundled references directory
  }
}

/**
 * Fast path: records the SkillRun as "queued" and hands it to the pg-boss
 * worker (see src/worker.ts), then returns immediately. The actual agentic
 * loop runs in processSkillRun below, out-of-process, so this no longer
 * holds a DB transaction or an HTTP request open for the run's duration.
 */
export async function enqueueSkillRun(params: {
  tenantId: string;
  matterId: string;
  skillName: SupportedSkillName;
  requestedBy: string;
  attorneyNote?: string;
}) {
  const { tenantId, matterId, skillName, requestedBy, attorneyNote } = params;

  const runId = await withTenantContext(tenantId, async (tx) => {
    const [skillDef] = await tx
      .select()
      .from(skillDefinitions)
      .where(eq(skillDefinitions.name, skillName))
      .orderBy(desc(skillDefinitions.version))
      .limit(1);
    if (!skillDef) {
      throw new Error(`No SkillDefinition found for "${skillName}". Run the skill seed script first.`);
    }

    const [matter] = await tx
      .select()
      .from(matters)
      .where(and(eq(matters.id, matterId), eq(matters.tenantId, tenantId)))
      .limit(1);
    if (!matter) throw new Error("Matter not found");

    const matterDocuments = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, tenantId), eq(documents.matterId, matterId)));

    const [activeProfile] = await tx
      .select()
      .from(practiceProfileVersions)
      .where(and(eq(practiceProfileVersions.tenantId, tenantId), eq(practiceProfileVersions.status, "active")))
      .limit(1);

    const [run] = await tx
      .insert(skillRuns)
      .values({
        tenantId,
        matterId,
        skillDefinitionId: skillDef.id,
        skillName: skillDef.name,
        skillVersion: skillDef.version,
        status: "queued",
        inputSnapshot: {
          practiceProfileVersionId: activeProfile?.id ?? null,
          documentIds: matterDocuments.map((d) => ({ id: d.id, version: d.version })),
          attorneyNote: attorneyNote ?? null,
        },
        requestedBy,
      })
      .returning();

    return run.id;
  });

  const boss = await getBoss();
  await boss.send(SKILL_RUN_QUEUE, { skillRunId: runId, tenantId }, { retryLimit: 0, expireInSeconds: 900 });

  return runId;
}

/**
 * Worker-side path: called only from src/worker.ts's pg-boss handler. Loads
 * the queued run, executes the same agentic loop runSkill used to run
 * inline, and updates the row to completed/failed. Bails out early (as a
 * no-op) if the run isn't still "queued" — guards against a duplicate job
 * delivery double-running the same SkillRun.
 */
export async function processSkillRun(skillRunId: string, tenantId: string): Promise<void> {
  await withTenantContext(tenantId, async (tx) => {
    const [run] = await tx.select().from(skillRuns).where(eq(skillRuns.id, skillRunId)).limit(1);
    if (!run) {
      console.warn(`processSkillRun: SkillRun ${skillRunId} not found; skipping.`);
      return;
    }
    if (run.status !== "queued") {
      console.warn(`processSkillRun: SkillRun ${skillRunId} is already "${run.status}"; skipping duplicate delivery.`);
      return;
    }

    const [skillDef] = await tx
      .select()
      .from(skillDefinitions)
      .where(eq(skillDefinitions.id, run.skillDefinitionId))
      .limit(1);
    if (!skillDef) throw new Error(`SkillDefinition ${run.skillDefinitionId} not found for SkillRun ${skillRunId}`);

    const [matter] = await tx
      .select()
      .from(matters)
      .where(and(eq(matters.id, run.matterId), eq(matters.tenantId, tenantId)))
      .limit(1);
    if (!matter) throw new Error("Matter not found");

    const matterDocuments = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, tenantId), eq(documents.matterId, run.matterId)));

    const inputSnapshot = run.inputSnapshot as {
      practiceProfileVersionId: string | null;
      attorneyNote?: string | null;
    };
    let practiceProfileMarkdown: string | null = null;
    if (inputSnapshot.practiceProfileVersionId) {
      const [profile] = await tx
        .select()
        .from(practiceProfileVersions)
        .where(eq(practiceProfileVersions.id, inputSnapshot.practiceProfileVersionId))
        .limit(1);
      practiceProfileMarkdown = profile?.renderedMarkdown ?? null;
    }

    await tx.update(skillRuns).set({ status: "running", startedAt: new Date() }).where(eq(skillRuns.id, run.id));

    try {
      const { output, verificationLog } = await executeSkillLoop({
        tenantId,
        matterId: run.matterId,
        requestedBy: run.requestedBy,
        skillName: skillDef.name as SupportedSkillName,
        skillMarkdown: skillDef.skillMarkdown,
        practiceProfileMarkdown,
        matter,
        matterDocuments,
        attorneyNote: inputSnapshot.attorneyNote ?? undefined,
      });

      await tx
        .update(skillRuns)
        .set({
          status: "completed",
          structuredOutput: output,
          verificationLog,
          escalationFlags: extractEscalationFlags(skillDef.name as SupportedSkillName, output),
          completedAt: new Date(),
        })
        .where(eq(skillRuns.id, run.id));
    } catch (err) {
      await tx
        .update(skillRuns)
        .set({
          status: "failed",
          errorMessage: err instanceof Error ? err.message : String(err),
          completedAt: new Date(),
        })
        .where(eq(skillRuns.id, run.id));
      throw err;
    }
  });
}

function extractEscalationFlags(skillName: SupportedSkillName, output: unknown): string[] {
  if (skillName === "claim-evaluation") {
    const flags = (output as { barsAndEscalationFlags?: { flag: string }[] })?.barsAndEscalationFlags ?? [];
    return flags.map((f) => f.flag);
  }
  if (skillName === "packet-review") {
    return (output as { escalationFlags?: string[] })?.escalationFlags ?? [];
  }
  if (skillName === "i130-expedite-build") {
    const qa = (output as { qaReport?: { blocking?: string[] } })?.qaReport;
    return qa?.blocking ?? [];
  }
  if (skillName === "aos-packet-review" || skillName === "vawa-packet-review") {
    return (output as { escalationFlags?: string[] })?.escalationFlags ?? [];
  }
  return [];
}

async function executeSkillLoop(params: {
  tenantId: string;
  matterId: string;
  requestedBy: string;
  skillName: SupportedSkillName;
  skillMarkdown: string;
  practiceProfileMarkdown: string | null;
  matter: typeof matters.$inferSelect;
  matterDocuments: (typeof documents.$inferSelect)[];
  attorneyNote?: string;
}) {
  const schema = SKILL_SCHEMAS[params.skillName];
  const rawSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete rawSchema.$schema;

  const referenceFiles = await loadBundledReferences(params.skillName);

  const submitReportTool: Anthropic.Tool = {
    name: "submit_report",
    description: `Submit the final structured ${params.skillName} report. Call this once, when your analysis is complete.`,
    input_schema: rawSchema as Anthropic.Tool.InputSchema,
  };

  const skillTools = getSkillTools(params.skillName);
  const tools: Anthropic.Tool[] = [submitReportTool, ...Object.values(skillTools).map((t) => t.definition)];

  const ctx: ToolExecutionContext = {
    tenantId: params.tenantId,
    matterId: params.matterId,
    requestedBy: params.requestedBy,
    verificationLog: [],
    generatedDocuments: new Map(),
  };

  const system = buildSystemPrompt(params.skillMarkdown, params.practiceProfileMarkdown, referenceFiles);
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: buildUserContext(params.matter, params.matterDocuments, params.attorneyNote) },
  ];

  try {
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      const response = await anthropic.messages.create({
        model: "claude-opus-5",
        max_tokens: 8000,
        system,
        tools,
        messages,
        output_config: { effort: "high" },
      });

      if (response.stop_reason === "refusal") {
        throw new Error(
          `Model declined to run ${params.skillName} (category: ${response.stop_details?.category ?? "unknown"})`
        );
      }

      const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");

      if (toolUses.length === 0) {
        messages.push({ role: "assistant", content: response.content });
        messages.push({
          role: "user",
          content: "Continue, and call submit_report with your final structured findings when ready.",
        });
        continue;
      }

      messages.push({ role: "assistant", content: response.content });

      let submittedOutput: unknown = null;
      const toolResults: Anthropic.ToolResultBlockParam[] = [];

      for (const toolUse of toolUses) {
        if (toolUse.name === "submit_report") {
          const parsed = schema.safeParse(toolUse.input);
          if (parsed.success) {
            submittedOutput = parsed.data;
            toolResults.push({ type: "tool_result", tool_use_id: toolUse.id, content: "Report accepted." });
          } else {
            toolResults.push({
              type: "tool_result",
              tool_use_id: toolUse.id,
              content: `Your submission did not match the required schema: ${parsed.error.message}. Call submit_report again with corrected input.`,
              is_error: true,
            });
          }
          continue;
        }

        const tool = skillTools[toolUse.name];
        if (!tool) {
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: `Unknown tool: ${toolUse.name}`,
            is_error: true,
          });
          continue;
        }

        try {
          const result = await tool.execute(toolUse.input, ctx);
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: result.content,
            is_error: result.isError,
          });
        } catch (err) {
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`,
            is_error: true,
          });
        }
      }

      if (submittedOutput !== null) {
        return { output: submittedOutput, verificationLog: ctx.verificationLog };
      }

      messages.push({ role: "user", content: toolResults });
    }

    throw new Error(`${params.skillName} did not produce a valid report within ${MAX_ITERATIONS} turns`);
  } finally {
    await cleanupGeneratedDocuments(ctx);
  }
}
