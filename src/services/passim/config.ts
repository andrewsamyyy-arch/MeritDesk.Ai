import "server-only";

// Passim AI: a read-only U.S. immigration-law research service the firm
// subscribes to, exposed as a remote MCP server. The app connects to it live,
// in two places, and copies none of its library:
//
// - skill runs, through the Anthropic API's MCP connector (Anthropic connects
//   to Passim while the model works; src/services/skill-runner/passim.ts),
//   only for firms that opted in (src/lib/passim/settings.ts);
// - the daily legal-update check, which calls get_regulatory_updates and
//   get_corpus_info itself with the MCP TypeScript client
//   (src/services/passim/mcp-client.ts). Those calls carry no client data.
//
// Both are off unless PASSIM_MCP_URL and PASSIM_MCP_TOKEN are set. The token
// is a secret: it is sent only to PASSIM_MCP_URL (by the monitor) and to the
// Anthropic API as the MCP server's authorization_token (by skill runs), and
// is never logged, stored, or shown.

export type PassimConfig = {
  /** The MCP server's Streamable HTTP endpoint (https). */
  url: string;
  /** Bearer token Passim issued for this deployment. */
  token: string;
  /**
   * Hosts that serve Passim's own pages: the server's host and its parent
   * domain. A URL on one of them is a Passim reader link, never an official
   * source, and is dropped from what the app records or shows.
   */
  readerHosts: string[];
};

/** The server's name in the MCP connector's mcp_servers and toolset, and in mcp_tool_use blocks. */
export const PASSIM_MCP_SERVER_NAME = "passim";

let warned = false;

/**
 * The deployment's Passim settings, or null when Passim is not configured
 * (either variable unset or empty) or PASSIM_MCP_URL is not an https URL.
 * A malformed URL is logged once and treated as unset, so a typo turns the
 * integration off rather than sending the token somewhere unintended.
 */
export function readPassimConfig(): PassimConfig | null {
  const rawUrl = process.env.PASSIM_MCP_URL?.trim();
  const token = process.env.PASSIM_MCP_TOKEN?.trim();
  if (!rawUrl || !token) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    url = new URL("invalid:");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    if (!warned) {
      warned = true;
      console.warn("[passim] PASSIM_MCP_URL is not an https URL without credentials; Passim stays off.");
    }
    return null;
  }
  const host = url.hostname.toLowerCase();
  const labels = host.split(".");
  const readerHosts = labels.length > 2 ? [host, labels.slice(1).join(".")] : [host];
  return { url: url.toString(), token, readerHosts };
}

export function isPassimConfigured(): boolean {
  return readPassimConfig() !== null;
}
