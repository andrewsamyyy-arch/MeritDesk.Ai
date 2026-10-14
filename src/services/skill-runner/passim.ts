import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { PASSIM_MCP_SERVER_NAME, type PassimConfig } from "@/services/passim/config";
import {
  authoritiesFromPayload,
  describePassimInput,
  parsePassimPayload,
  passimCallStatus,
} from "@/services/passim/results";
import { isPassimToolName, PASSIM_READ_ONLY_TOOLS, type PassimToolName } from "@/services/passim/tool-names";
import type { AnySkillModule } from "./skills";
import type { VerificationLogEntry } from "./verification-log";

// Passim in skill runs, through the Anthropic API's MCP connector (beta
// mcp-client-2025-11-20, per the claude-api skill): the request names Passim
// in `mcp_servers` with its bearer token as `authorization_token`, and an
// `mcp_toolset` in `tools` decides which of its tools the model may call.
// Anthropic connects to Passim and runs the calls inside the request, like
// web search: the response carries mcp_tool_use / mcp_tool_result blocks,
// which run.ts sends back unchanged as part of the assistant turn. The app
// executes nothing; this module builds the request parts and reads the
// blocks into the run's verification log.
//
// Allowlist mode: default_config disables every tool, and `configs` enables
// each read-only tool the skill may use by name, so a tool Passim adds later
// (or a write tool) is never offered until it is added to
// src/services/passim/tool-names.ts.
//
// The MCP connector is not covered by Zero Data Retention (Anthropic's MCP
// connector documentation): what is exchanged with the MCP server, tool
// definitions and results included, is kept under Anthropic's standard
// retention. That is why a firm opts in (src/lib/passim/settings.ts) and the
// opt-in text says so.

export const MCP_CONNECTOR_BETA = "mcp-client-2025-11-20";

/** What a run needs to connect Passim: where, the token, and the tools enabled. */
export type PassimRunConnection = {
  config: PassimConfig;
  tools: readonly PassimToolName[];
};

/**
 * The Passim tools a skill gets: every read-only tool by default, the
 * module's narrowed list, or none when the module opts out (`passim: false`).
 * Throws for an unknown name, so a misconfigured module fails its first run
 * (and the registry probe) instead of sending a toolset the model cannot use.
 */
export function passimToolsForSkill(skill: AnySkillModule): readonly PassimToolName[] {
  const setting = skill.passim;
  if (setting === false) return [];
  if (setting === undefined) return PASSIM_READ_ONLY_TOOLS;
  const tools = [...new Set(setting.tools)];
  for (const name of tools) {
    if (!isPassimToolName(name)) {
      throw new Error(`Skill "${skill.name}" passim.tools lists "${String(name)}", which is not one of Passim's read-only tools (src/services/passim/tool-names.ts)`);
    }
  }
  if (tools.length === 0) throw new Error(`Skill "${skill.name}" passim.tools is empty; use passim: false to opt out`);
  // Registry order, not the module's, so the request's tools array is stable for prompt caching.
  return PASSIM_READ_ONLY_TOOLS.filter((t) => tools.includes(t));
}

/** The mcp_servers entry and the matching mcp_toolset (allowlist) for one run. */
export function buildPassimRequestParts(connection: PassimRunConnection): {
  server: Anthropic.Beta.BetaRequestMCPServerURLDefinition;
  toolset: Anthropic.Beta.BetaMCPToolset;
} {
  return {
    server: {
      type: "url",
      url: connection.config.url,
      name: PASSIM_MCP_SERVER_NAME,
      authorization_token: connection.config.token,
    },
    toolset: {
      type: "mcp_toolset",
      mcp_server_name: PASSIM_MCP_SERVER_NAME,
      default_config: { enabled: false },
      configs: Object.fromEntries(connection.tools.map((name) => [name, { enabled: true }])),
    },
  };
}

/** Passim tool calls in one response (for the run's usage audit). */
export function countPassimToolCalls(content: readonly Anthropic.Beta.BetaContentBlock[]): number {
  return content.filter((b) => b.type === "mcp_tool_use" && b.server_name === PASSIM_MCP_SERVER_NAME).length;
}

/**
 * Reads Passim's mcp_tool_use / mcp_tool_result blocks out of each response
 * into the run's verification log: one entry per call, with the tool, what
 * it asked for, its status and the authorities it returned (official URLs
 * only; Passim reader links are dropped). Keeps the inputs it has seen, since
 * a result can arrive in a later response than its call (a pause_turn).
 * Written by the app; the model cannot add or remove entries.
 */
export class PassimCallRecorder {
  private readonly calls = new Map<string, { name: string; input: unknown }>();
  private readonly recorded = new Set<string>();

  constructor(
    private readonly log: VerificationLogEntry[],
    private readonly readerHosts: readonly string[]
  ) {}

  /**
   * Records the calls in one response. With discardedTurn (a turn the runner
   * drops), every call is logged as discarded and nothing is marked
   * recorded: a call from the kept history whose result only came back in
   * the dropped turn is run again by the API, and that result is logged too.
   */
  record(content: readonly Anthropic.Beta.BetaContentBlock[], receivedAt: Date, opts: { discardedTurn?: boolean } = {}): void {
    const at = receivedAt.toISOString();
    const discarded = opts.discardedTurn === true;
    const answered = new Set<string>();
    for (const block of content) {
      if (block.type === "mcp_tool_use" && block.server_name === PASSIM_MCP_SERVER_NAME) {
        this.calls.set(block.id, { name: block.name, input: block.input });
      }
    }
    for (const block of content) {
      if (block.type !== "mcp_tool_result") continue;
      const call = this.calls.get(block.tool_use_id);
      if (!call || this.recorded.has(block.tool_use_id)) continue;
      answered.add(block.tool_use_id);
      if (!discarded) this.recorded.add(block.tool_use_id);
      const payload = parsePassimPayload(block.content);
      const status = passimCallStatus(payload, block.is_error);
      this.log.push({
        source: "passim",
        url: "",
        fetchedAt: at,
        status,
        query: describePassimInput(call.input),
        passimTool: call.name,
        authorities: status === "ok" ? authoritiesFromPayload(payload, { tool: call.name, readerHosts: this.readerHosts }) : [],
        ...(discarded ? { discardedTurn: true } : {}),
      });
    }
    // A call in a discarded turn with no result may or may not have reached
    // Passim (the turn may have been cut off mid-call); it is logged anyway,
    // so the record errs toward showing what could have been sent.
    if (discarded) {
      for (const block of content) {
        if (block.type !== "mcp_tool_use" || block.server_name !== PASSIM_MCP_SERVER_NAME || answered.has(block.id)) continue;
        this.log.push({
          source: "passim",
          url: "",
          fetchedAt: at,
          status: "no_result",
          query: describePassimInput(block.input),
          passimTool: block.name,
          authorities: [],
          discardedTurn: true,
        });
      }
    }
  }
}
