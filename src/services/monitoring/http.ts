import "server-only";
import crypto from "node:crypto";

// Fetches official listing pages and documents for the monitor, the same
// way fetch_uscis_page does for skill runs (src/services/skill-runner/tools.ts):
// https only, the source's host allow list checked on the first URL and on
// every redirect (followed by hand, at most MAX_REDIRECTS), a timeout, a
// byte cap, and the content type checked against what the caller expects.
// Requests to one host are spaced out and carry a User-Agent that says what
// the monitor is; the monitor checks each source about once a week.

export const MONITOR_USER_AGENT =
  "ImmigrationPracticePlatform-LegalUpdateMonitor/1.0 (weekly check of official immigration law sources)";

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Gap between two requests to the same host within a run.
const PER_HOST_SPACING_MS = 1_000;
// One more try after a network error, a timeout or a 502/503/504.
const RETRY_DELAY_MS = 3_000;

export const MAX_LISTING_BYTES = 4 * 1024 * 1024;
// A PDF goes to the API base64-encoded (a third larger) in a 32 MB request.
export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

export type Expected = "html" | "xml" | "json" | "pdf";

const CONTENT_TYPES: Record<Expected, readonly string[]> = {
  html: ["text/html", "application/xhtml+xml"],
  xml: ["application/rss+xml", "application/xml", "text/xml", "application/atom+xml"],
  json: ["application/json"],
  pdf: ["application/pdf"],
};

export type FetchPolicy = {
  allowedHosts: readonly string[];
  expect: Expected;
  maxBytes: number;
  timeoutMs?: number;
};

export type FetchedResource = {
  /** The URL the content came from (after redirects). */
  url: string;
  requestedUrl: string;
  redirects: string[];
  status: number;
  contentType: string;
  body: Buffer;
  sha256: string;
  retrievedAt: Date;
};

/** A fetch the monitor refused or could not complete; the message is safe to store and show. */
export class OfficialFetchError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = "OfficialFetchError";
  }
}

function urlProblem(url: URL, allowedHosts: readonly string[]): string | null {
  if (url.protocol !== "https:") return `only https is fetched (got ${url.protocol}//${url.hostname})`;
  if (url.username || url.password) return "URLs with credentials are not fetched";
  if (url.port && url.port !== "443") return `only the standard https port is fetched (got ${url.port})`;
  if (!allowedHosts.includes(url.hostname.toLowerCase())) return `${url.hostname} is not on this source's host list`;
  return null;
}

const lastRequestAt = new Map<string, number>();

async function spaceRequests(host: string): Promise<void> {
  const last = lastRequestAt.get(host);
  const wait = last === undefined ? 0 : last + PER_HOST_SPACING_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt.set(host, Date.now());
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body.cancel().catch(() => {});
    throw new OfficialFetchError(`The response is ${declared} bytes, over the ${maxBytes}-byte limit.`, "too_large");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new OfficialFetchError(`The response passed the ${maxBytes}-byte limit; nothing from it was used.`, "too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function fetchOnce(url: string, policy: FetchPolicy): Promise<FetchedResource> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new OfficialFetchError(`Not a URL: ${url}`, "invalid_url");
  }
  const first = urlProblem(current, policy.allowedHosts);
  if (first) throw new OfficialFetchError(`Fetch refused: ${first}.`, "blocked");

  const requestedUrl = current.toString();
  const redirects: string[] = [];
  const signal = AbortSignal.timeout(policy.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    await spaceRequests(current.hostname);
    const res = await fetch(current.toString(), {
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": MONITOR_USER_AGENT,
        Accept: policy.expect === "pdf" ? "application/pdf" : policy.expect === "json" ? "application/json" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5",
      },
    });
    if (REDIRECT_STATUSES.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (!location) throw new OfficialFetchError(`HTTP ${res.status} redirect with no Location from ${current}.`, "bad_redirect");
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new OfficialFetchError(`${current} redirected to an invalid URL.`, "bad_redirect");
      }
      const problem = urlProblem(next, policy.allowedHosts);
      if (problem) throw new OfficialFetchError(`${current} redirected to ${next}, and ${problem}; nothing was read.`, "redirect_blocked");
      if (hop >= MAX_REDIRECTS) throw new OfficialFetchError(`More than ${MAX_REDIRECTS} redirects from ${requestedUrl}.`, "too_many_redirects");
      redirects.push(current.toString());
      current = next;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new OfficialFetchError(`HTTP ${res.status} from ${current}.`, `http_${res.status}`);
    }
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // RSS is often served as text/html or text/plain; the parser then decides whether it is a feed.
    const acceptable =
      CONTENT_TYPES[policy.expect].includes(contentType) ||
      (policy.expect === "xml" && (contentType === "text/html" || contentType === "text/plain"));
    if (!acceptable) {
      await res.body?.cancel().catch(() => {});
      throw new OfficialFetchError(`${current} returned ${contentType || "no content type"}, not ${policy.expect}.`, "unexpected_content_type");
    }
    const body = await readCapped(res, policy.maxBytes);
    if (policy.expect === "pdf" && body.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new OfficialFetchError(`${current} did not return a PDF file.`, "not_pdf");
    }
    return {
      url: current.toString(),
      requestedUrl,
      redirects,
      status: res.status,
      contentType,
      body,
      sha256: crypto.createHash("sha256").update(body).digest("hex"),
      retrievedAt: new Date(),
    };
  }
}

function isTransient(err: unknown): boolean {
  if (err instanceof OfficialFetchError) return ["http_502", "http_503", "http_504"].includes(err.code);
  return true; // network errors and timeouts
}

/** Fetches one official resource under `policy`, retrying once after a transient failure. */
export async function fetchOfficial(url: string, policy: FetchPolicy): Promise<FetchedResource> {
  try {
    return await fetchOnce(url, policy);
  } catch (err) {
    if (!isTransient(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    try {
      return await fetchOnce(url, policy);
    } catch (retryErr) {
      if (retryErr instanceof OfficialFetchError) throw retryErr;
      const reason = retryErr instanceof Error ? (retryErr.name === "TimeoutError" ? "timed out" : retryErr.message) : String(retryErr);
      throw new OfficialFetchError(`Could not fetch ${url}: ${reason}.`, "network");
    }
  }
}

/** The body as text (UTF-8). */
export function bodyText(resource: FetchedResource): string {
  return resource.body.toString("utf-8");
}
