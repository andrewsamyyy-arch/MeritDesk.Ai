import type { PassimAuthority } from "@/services/skill-runner/verification-log";

// Reads Passim tool results (the JSON text its MCP tools return) into what
// the app records: the authorities a call named, with the official URL, the
// document id and any treatment status, and the call's error code when it
// failed. Pure, so the skill runner's recorder and the legal-update monitor
// share it and a test can feed it saved results.
//
// Passim's results are JSON objects with a `records` array; each record may
// carry `title`, `citation`, `url` (the official source), `document_id`,
// `validity_status` and `metadata` (`status`, `status_meaning`,
// `authority.non_precedential`). Anything else is ignored, and nothing here
// ever invents a field the result did not have.

/** At most this many authorities are kept from one call (search results can list many). */
export const MAX_AUTHORITIES_PER_CALL = 25;
const MAX_TEXT_FIELD = 500;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, MAX_TEXT_FIELD) : null;
}

/**
 * The JSON payload of a tool result: the API's mcp_tool_result content (a
 * string or text blocks) or an MCP CallToolResult's text content, parsed.
 * Null when it is not JSON (the call is then recorded without authorities).
 */
export function parsePassimPayload(content: unknown): unknown {
  let raw: string;
  if (typeof content === "string") {
    raw = content;
  } else if (Array.isArray(content)) {
    raw = content
      .map((block) => (isObject(block) && block.type === "text" && typeof block.text === "string" ? block.text : ""))
      .join("");
  } else {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Whether a URL is one of Passim's own pages: on a configured reader host (or
 * a subdomain of one), or on any host with "passim" in it. Those are never an
 * official source and are dropped.
 */
export function isReaderLink(url: string, readerHosts: readonly string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (host.includes("passim")) return true;
  return readerHosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/** The record's URL when it is an http(s) official source, else null. */
export function officialUrl(value: unknown, readerHosts: readonly string[]): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 2_000) return null;
  return isReaderLink(url, readerHosts) ? null : url;
}

function documentIdOf(record: JsonObject): number | null {
  const id = record.document_id;
  if (typeof id === "number" && Number.isInteger(id)) return id;
  if (typeof id === "string" && /^\d{1,12}$/.test(id)) return Number(id);
  return null;
}

/** The authorities a Passim result names, from its `records`, at most MAX_AUTHORITIES_PER_CALL. */
export function authoritiesFromPayload(
  payload: unknown,
  opts: { tool: string; readerHosts: readonly string[] }
): PassimAuthority[] {
  if (!isObject(payload) || !Array.isArray(payload.records)) return [];
  const out: PassimAuthority[] = [];
  for (const record of payload.records) {
    if (!isObject(record)) continue;
    const metadata = isObject(record.metadata) ? record.metadata : {};
    const authority = isObject(metadata.authority) ? metadata.authority : {};
    const title = text(record.title);
    const citation = text(record.citation);
    const url = officialUrl(record.url, opts.readerHosts);
    const documentId = documentIdOf(record);
    if (!title && !citation && !url && documentId === null) continue;
    const validityStatus = text(record.validity_status) ?? (opts.tool === "check_validity" ? text(metadata.status) : null);
    out.push({
      title,
      citation,
      url,
      documentId,
      validityStatus,
      validityMeaning: validityStatus ? text(metadata.status_meaning) : null,
      validityChecked: opts.tool === "check_validity" && validityStatus !== null,
      nonPrecedential: typeof authority.non_precedential === "boolean" ? authority.non_precedential : null,
    });
    if (out.length >= MAX_AUTHORITIES_PER_CALL) break;
  }
  return out;
}

/**
 * "ok", or an error code for a failed call: the API's is_error flag, or a
 * payload with ok false (Passim's first error code when it gives one).
 */
export function passimCallStatus(payload: unknown, isError: boolean): string {
  if (isObject(payload) && payload.ok === false) {
    const first = Array.isArray(payload.errors) ? payload.errors.find(isObject) : undefined;
    const code = first && typeof first.code === "string" ? first.code : null;
    return code ? `error:${code.slice(0, 80)}` : "error";
  }
  return isError ? "error" : "ok";
}

/**
 * What a call asked for, for the log: the citation, query, document id or
 * item id in its input, in that order of preference, cut to 300 characters.
 */
export function describePassimInput(input: unknown): string | undefined {
  if (!isObject(input)) return undefined;
  for (const key of ["citation", "query", "document_id", "document_ids", "item_id", "id", "provision", "form", "topic", "section"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 300);
    if (typeof value === "number") return String(value);
    if (Array.isArray(value) && value.length) return value.slice(0, 10).map(String).join(", ").slice(0, 300);
  }
  return undefined;
}
