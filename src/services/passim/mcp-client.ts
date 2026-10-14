import "server-only";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { PassimConfig } from "./config";
import { parsePassimPayload } from "./results";
import type { PassimToolName } from "./tool-names";

// The app's own MCP client for Passim, used only by the daily legal-update
// check (get_regulatory_updates, get_corpus_info). These calls carry no
// client data: the monitor asks for what changed in the law and how current
// Passim's library is, never about a matter. Skill runs do not use this
// client; Anthropic's MCP connector reaches Passim for them
// (src/services/skill-runner/passim.ts).
//
// Official MCP TypeScript SDK, Streamable HTTP transport, the deployment's
// bearer token in the Authorization header. Redirects follow the SDK's
// default "same-origin" policy, so the token is never sent to another host.

/** Only these tools are ever called from server code; anything else is refused before it is sent. */
const MONITOR_TOOLS: readonly PassimToolName[] = ["get_regulatory_updates", "get_corpus_info"];

const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 90_000;
const CLIENT_INFO = { name: "immigration-practice-platform-legal-update-monitor", version: "1.0.0" };

/** A failed Passim call. The message is safe to store and show: it never carries the token. */
export class PassimCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PassimCallError";
  }
}

/** Calls one Passim tool and returns its JSON payload. */
export type PassimCall = (tool: PassimToolName, args: Record<string, unknown>) => Promise<unknown>;

/** The text blocks of an MCP tool result, joined. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && typeof block === "object" && (block as { type?: unknown }).type === "text" ? String((block as { text?: unknown }).text ?? "") : ""))
    .join(" ");
}

function safeMessage(err: unknown, token: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.split(token).join("[PASSIM_MCP_TOKEN]").replace(/\s+/g, " ").slice(0, 300);
}

/**
 * Opens one MCP session with Passim, runs `fn` with a caller for the
 * monitor's tools, and closes the session whatever happens. A connection or
 * call failure becomes a PassimCallError with a safe message.
 */
export async function withPassimClient<T>(config: PassimConfig, fn: (call: PassimCall) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: { Authorization: `Bearer ${config.token}` } },
  });
  const client = new Client(CLIENT_INFO);
  try {
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (err) {
      throw new PassimCallError(`Could not connect to Passim: ${safeMessage(err, config.token)}`);
    }
    const call: PassimCall = async (tool, args) => {
      if (!MONITOR_TOOLS.includes(tool)) throw new PassimCallError(`The monitor does not call Passim's ${tool} tool.`);
      let result: Awaited<ReturnType<Client["callTool"]>>;
      try {
        result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
      } catch (err) {
        throw new PassimCallError(`Passim ${tool} failed: ${safeMessage(err, config.token)}`);
      }
      const content = (result as { content?: unknown }).content;
      if (result.isError) {
        throw new PassimCallError(`Passim ${tool} returned an error: ${safeMessage(contentText(content), config.token)}`);
      }
      const structured = (result as { structuredContent?: unknown }).structuredContent;
      const payload = structured && typeof structured === "object" ? structured : parsePassimPayload(content);
      if (payload === null || typeof payload !== "object") {
        throw new PassimCallError(`Passim ${tool} returned something other than a JSON object.`);
      }
      return payload;
    };
    return await fn(call);
  } finally {
    await client.close().catch(() => {});
  }
}
