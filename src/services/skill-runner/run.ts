import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { withTenantContext } from "@/db/client";
import { skillDefinitions, skillRuns, matters, documents, practiceProfileVersions } from "@/db/schema";
import { SKILL_SCHEMAS, type SupportedSkillName } from "./schemas";
import { buildSystemPrompt, buildUserContext } from "./prompt";

const anthropic = new Anthropic();

// Bounded agentic loop: the model may reason in plain text for a turn or two
// before calling submit_report, or need a retry if its input fails schema
// validation. This is not an open-ended agent — there are no other tools —
// so a small cap is enough and prevents a runaway loop from a confused model.
const MAX_ITERATIONS = 4;

export async function runSkill(params: {
  tenantId: string;
  matterId: string;
  skillName: SupportedSkillName;
  requestedBy: string;
}) {
  const { tenantId, matterId, skillName, requestedBy } = params;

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
        status: "running",
        inputSnapshot: {
          practiceProfileVersionId: activeProfile?.id ?? null,
          documentIds: matterDocuments.map((d) => ({ id: d.id, version: d.version })),
        },
        requestedBy,
        startedAt: new Date(),
      })
      .returning();

    try {
      const { output } = await executeSkillLoop({
        skillName,
        skillMarkdown: skillDef.skillMarkdown,
        practiceProfileMarkdown: activeProfile?.renderedMarkdown ?? null,
        matter,
        matterDocuments,
      });

      await tx
        .update(skillRuns)
        .set({
          status: "completed",
          structuredOutput: output,
          escalationFlags: extractEscalationFlags(skillName, output),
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

    return run.id;
  });

  return runId;
}

function extractEscalationFlags(skillName: SupportedSkillName, output: unknown): string[] {
  if (skillName === "claim-evaluation") {
    const flags = (output as { barsAndEscalationFlags?: { flag: string }[] })?.barsAndEscalationFlags ?? [];
    return flags.map((f) => f.flag);
  }
  if (skillName === "packet-review") {
    return (output as { escalationFlags?: string[] })?.escalationFlags ?? [];
  }
  return [];
}

async function executeSkillLoop(params: {
  skillName: SupportedSkillName;
  skillMarkdown: string;
  practiceProfileMarkdown: string | null;
  matter: typeof matters.$inferSelect;
  matterDocuments: (typeof documents.$inferSelect)[];
}) {
  const schema = SKILL_SCHEMAS[params.skillName];
  const rawSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete rawSchema.$schema;

  const submitReportTool: Anthropic.Tool = {
    name: "submit_report",
    description: `Submit the final structured ${params.skillName} report. Call this once, when your analysis is complete.`,
    input_schema: rawSchema as Anthropic.Tool.InputSchema,
  };

  const system = buildSystemPrompt(params.skillMarkdown, params.practiceProfileMarkdown);
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: buildUserContext(params.matter, params.matterDocuments) },
  ];

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const response = await anthropic.messages.create({
      model: "claude-opus-5",
      max_tokens: 8000,
      system,
      tools: [submitReportTool],
      messages,
      output_config: { effort: "high" },
    });

    if (response.stop_reason === "refusal") {
      throw new Error(
        `Model declined to run ${params.skillName} (category: ${response.stop_details?.category ?? "unknown"})`
      );
    }

    const toolUse = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "submit_report"
    );

    if (toolUse) {
      const parsed = schema.safeParse(toolUse.input);
      if (parsed.success) {
        return { output: parsed.data };
      }

      messages.push({ role: "assistant", content: response.content });
      const toolResult: Anthropic.ToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: `Your submission did not match the required schema: ${parsed.error.message}. Call submit_report again with corrected input.`,
        is_error: true,
      };
      messages.push({ role: "user", content: [toolResult] });
      continue;
    }

    messages.push({ role: "assistant", content: response.content });
    messages.push({
      role: "user",
      content: "Continue your analysis, and call submit_report with your final structured findings when ready.",
    });
  }

  throw new Error(`${params.skillName} did not produce a valid report within ${MAX_ITERATIONS} turns`);
}
