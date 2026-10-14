// What a skill run actually retrieved, as recorded by the app (never by the
// model): one entry per page fetched with fetch_uscis_page or the server-side
// web_fetch tool, one per result the server-side web_search tool returned,
// and one per Passim tool call made through the MCP connector, with the
// authorities it returned. Stored on skill_runs.verification_log.
//
// Client-safe on purpose (pure imports only): the matter page uses the
// helpers below to show which sources a report cites that were really
// retrieved in the run, and which it cites without having retrieved them.

import { PASSIM_SEARCH_TOOLS } from "@/services/passim/tool-names";

export type VerificationSource = "fetch_uscis_page" | "web_fetch" | "web_search" | "passim";

/** One authority a Passim tool result named: a case, a statute or regulation section, a reference section, an update. */
export type PassimAuthority = {
  title: string | null;
  citation: string | null;
  /**
   * The official source URL Passim returned for it (a court, agency or
   * government site, or a free case-law site), exactly as returned; null when
   * it gave none. Passim's own reader links are never kept.
   */
  url: string | null;
  /** Passim's document id, when it gave one (check_validity takes it). */
  documentId: number | null;
  /** Passim's treatment status for a case (ImmCite: caution, negative, overruled, ...), verbatim; null when none came back. */
  validityStatus: string | null;
  /** Passim's own meaning of that status, verbatim. */
  validityMeaning: string | null;
  /** True when the status came from check_validity in this run (its treatment evidence was returned), not only carried on a lookup. */
  validityChecked: boolean;
  /** Passim marks the decision non-precedential (unpublished BIA or AAO, for example); null when it does not say. */
  nonPrecedential: boolean | null;
};

export type VerificationLogEntry = {
  /** Which tool produced the entry. Rows written before the web tools existed have none: they are fetch_uscis_page. */
  source?: VerificationSource;
  /**
   * The page fetched (for fetch_uscis_page, the page the content came from,
   * after any redirects), or the search result's URL. Empty for a search that
   * failed outright.
   */
  url: string;
  /** fetch_uscis_page only, when it differs from url: the URL the model asked for. */
  requestedUrl?: string;
  /** fetch_uscis_page only: each URL that redirected, in order, before url. */
  redirects?: string[];
  /** ISO time the page was retrieved (web_fetch's own retrieved_at when the API gives one) or the search result came back. */
  fetchedAt: string;
  /**
   * HTTP status for fetch_uscis_page (0 when the request failed, or
   * "redirect_blocked" / "too_many_redirects"); "ok" or the API's error code
   * (e.g. "url_not_accessible") for web_fetch and web_search.
   */
  status: number | string;
  /** First 16 hex characters of the sha256 of the content the model was given (fetches only). */
  contentHash?: string;
  title?: string | null;
  /** web_search only: the result's age as the search engine reported it (e.g. "March 3, 2025"). */
  pageAge?: string | null;
  /** web_search, and web_fetch errors: the query or URL the model asked for. Passim: the citation, query or document id asked for. */
  query?: string;
  /** passim only: the Passim tool called (get_case_by_citation, check_validity, search_cases, ...). */
  passimTool?: string;
  /** passim only: the authorities the call returned, in Passim's order (capped per call). */
  authorities?: PassimAuthority[];
  /**
   * passim only: the call was made in a turn the runner discarded (cut off at
   * the output limit or past the context window), so its results never
   * reached the report. Kept because the query still went to Passim.
   */
  discardedTurn?: boolean;
};

/**
 * A cited URL's standing against the run's log. "reader_link" is a link to
 * Passim's own reader, which is never an official source and never rendered
 * as a link.
 */
export type CitedUrlStatus = "fetched" | "search_result_only" | "not_retrieved" | "reader_link";

export type RetrievedSourcesSummary = {
  /** Pages whose content the model was given, newest entry per URL. */
  fetched: VerificationLogEntry[];
  /** Search results (title and snippet only) not also fetched. */
  searchResults: VerificationLogEntry[];
  /** Fetches and searches that failed (Passim calls are summarized apart, in summarizePassimRetrieval). */
  failed: VerificationLogEntry[];
};

/** Treatment Passim reported for an authority in this run. */
export type AuthorityValidity = {
  status: string;
  meaning: string | null;
  /** From check_validity in this run, rather than only the status a lookup carried. */
  checked: boolean;
};

/** One authority Passim returned in the run, merged across calls. */
export type RetrievedAuthority = {
  title: string | null;
  citation: string | null;
  /** The official source URL Passim returned; null when none ("no verified external source URL"). */
  url: string | null;
  documentId: number | null;
  /** Looked up and read with a lookup tool (get_case_by_citation, get_document, fetch, ...), not only seen as a search hit. */
  retrieved: boolean;
  validity: AuthorityValidity | null;
  nonPrecedential: boolean | null;
  /** The Passim tools that returned it. */
  tools: string[];
};

export type PassimRetrievalSummary = {
  /** Passim tool calls whose results reached the report (discarded turns excluded). */
  calls: number;
  authorities: RetrievedAuthority[];
  /** Calls that returned an error. */
  failedCalls: VerificationLogEntry[];
  /** Calls made in turns the runner discarded. */
  discardedCalls: number;
};

/**
 * Lowercased scheme and host without "www.", no fragment, no trailing slash;
 * path and query kept. Used only to compare URLs, never to fetch them.
 */
export function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol.toLowerCase()}//${host}${url.port ? `:${url.port}` : ""}${path}${url.search}`;
  } catch {
    return raw.trim();
  }
}

/** The log as stored (jsonb, so untyped), keeping only well-formed entries. */
export function readVerificationLog(value: unknown): VerificationLogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (e): e is VerificationLogEntry =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as VerificationLogEntry).url === "string" &&
      typeof (e as VerificationLogEntry).fetchedAt === "string"
  );
}

function succeeded(entry: VerificationLogEntry): boolean {
  if (typeof entry.status === "number") return entry.status >= 200 && entry.status < 400;
  return entry.status === "ok";
}

function isFetch(entry: VerificationLogEntry): boolean {
  return entry.source === undefined || entry.source === "fetch_uscis_page" || entry.source === "web_fetch";
}

/**
 * Whether a URL points at Passim's own pages (its reader), judged from the
 * host alone so the browser can apply it: a host with "passim" in it. The
 * worker also drops URLs on the configured server's own hosts when it records
 * a call (src/services/passim/results.ts).
 */
export function isPassimReaderUrl(raw: string): boolean {
  try {
    return new URL(raw.trim()).hostname.toLowerCase().includes("passim");
  } catch {
    return false;
  }
}

export function summarizeRetrievedSources(log: VerificationLogEntry[]): RetrievedSourcesSummary {
  const fetched = new Map<string, VerificationLogEntry>();
  const search = new Map<string, VerificationLogEntry>();
  const failed: VerificationLogEntry[] = [];
  for (const entry of log) {
    if (entry.source === "passim") continue;
    if (!succeeded(entry)) {
      failed.push(entry);
      continue;
    }
    const key = normalizeUrl(entry.url);
    if (isFetch(entry)) fetched.set(key, entry);
    else if (!search.has(key)) search.set(key, entry);
  }
  for (const key of fetched.keys()) search.delete(key);
  return { fetched: [...fetched.values()], searchResults: [...search.values()], failed };
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'()[\]{}]+/gi;

/** Every http(s) URL anywhere in a report's strings, in first-seen order, trailing punctuation trimmed. */
export function collectUrls(output: unknown): string[] {
  const seen = new Map<string, string>();
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      for (const match of node.match(URL_IN_TEXT) ?? []) {
        const url = match.replace(/[.,;:!?]+$/, "");
        const key = normalizeUrl(url);
        if (!seen.has(key)) seen.set(key, url);
      }
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      Object.values(node).forEach(walk);
    }
  };
  walk(output);
  return [...seen.values()];
}

const PASSIM_SEARCH_TOOL_SET = new Set<string>(PASSIM_SEARCH_TOOLS);

function authorityKey(a: PassimAuthority): string | null {
  if (a.documentId !== null) return `doc:${a.documentId}`;
  if (a.url) return `url:${normalizeUrl(a.url)}`;
  if (a.citation) return `cite:${citationKey(a.citation).trim()}`;
  return null;
}

/**
 * Every authority Passim returned in calls that reached the report, merged by
 * document id (else URL, else citation): whether a lookup tool retrieved it or
 * only a search listed it, and the treatment status, preferring one that
 * check_validity returned in this run.
 */
export function summarizePassimRetrieval(log: VerificationLogEntry[]): PassimRetrievalSummary {
  const merged = new Map<string, RetrievedAuthority>();
  const failedCalls: VerificationLogEntry[] = [];
  let calls = 0;
  let discardedCalls = 0;
  for (const entry of log) {
    if (entry.source !== "passim") continue;
    if (entry.discardedTurn) {
      discardedCalls++;
      continue;
    }
    calls++;
    if (!succeeded(entry)) {
      failedCalls.push(entry);
      continue;
    }
    const tool = entry.passimTool ?? "";
    const isLookup = !PASSIM_SEARCH_TOOL_SET.has(tool);
    for (const a of entry.authorities ?? []) {
      const key = authorityKey(a);
      if (!key) continue;
      const validity: AuthorityValidity | null = a.validityStatus
        ? { status: a.validityStatus, meaning: a.validityMeaning, checked: a.validityChecked }
        : null;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, {
          title: a.title,
          citation: a.citation,
          url: a.url,
          documentId: a.documentId,
          retrieved: isLookup,
          validity,
          nonPrecedential: a.nonPrecedential,
          tools: tool ? [tool] : [],
        });
        continue;
      }
      existing.title ??= a.title;
      existing.citation ??= a.citation;
      existing.url ??= a.url;
      existing.retrieved ||= isLookup;
      existing.nonPrecedential ??= a.nonPrecedential;
      if (tool && !existing.tools.includes(tool)) existing.tools.push(tool);
      // A later check_validity result replaces an earlier one; an unchecked status never replaces a checked one.
      if (validity && (validity.checked || !existing.validity?.checked)) existing.validity = validity;
    }
  }
  return { calls, authorities: [...merged.values()], failedCalls, discardedCalls };
}

/** Each URL the report cites, checked against what the run retrieved, with Passim's treatment status when it returned one. */
export function classifyCitedUrls(
  output: unknown,
  log: VerificationLogEntry[]
): { url: string; status: CitedUrlStatus; validity: AuthorityValidity | null }[] {
  const { fetched, searchResults } = summarizeRetrievedSources(log);
  // A page reached through an allowed redirect counts under the URL asked for too.
  const fetchedKeys = new Set(
    fetched.flatMap((e) => (e.requestedUrl ? [e.url, e.requestedUrl] : [e.url])).map((url) => normalizeUrl(url))
  );
  const searchKeys = new Set(searchResults.map((e) => normalizeUrl(e.url)));
  const passimByUrl = new Map<string, RetrievedAuthority>();
  for (const authority of summarizePassimRetrieval(log).authorities) {
    if (authority.url) passimByUrl.set(normalizeUrl(authority.url), authority);
  }
  return collectUrls(output).map((url) => {
    const key = normalizeUrl(url);
    const passim = passimByUrl.get(key);
    const status: CitedUrlStatus = isPassimReaderUrl(url)
      ? "reader_link"
      : fetchedKeys.has(key) || passim?.retrieved
        ? "fetched"
        : searchKeys.has(key) || passim
          ? "search_result_only"
          : "not_retrieved";
    return { url, status, validity: passim?.validity ?? null };
  });
}

/**
 * A citation in comparable form: lowercase, periods dropped (C.F.R. = CFR),
 * "I & N" = "I&N", every other run of punctuation or space one space, padded
 * with spaces so a containment test matches whole tokens only ("1 I&N Dec. 1"
 * is not found inside "11 I&N Dec. 12").
 */
function citationKey(text: string): string {
  const key = text
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s*&\s*/g, "&")
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
  return ` ${key} `;
}

/** A citation key specific enough to match on: it has a number and some length. */
function matchableCitation(key: string): boolean {
  return /\d/.test(key) && key.replace(/\s/g, "").length >= 5;
}

/** Every string under a key named "citation" anywhere in a report, in first-seen order. */
export function collectCitations(output: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "citation" && typeof value === "string" && value.trim() && !seen.has(value.trim())) {
          seen.add(value.trim());
          out.push(value.trim());
        } else {
          walk(value);
        }
      }
    }
  };
  walk(output);
  return out;
}

/**
 * Each citation the report gives (its "citation" fields), matched against the
 * authorities Passim returned in the run: the Passim authority whose citation
 * appears in it, or null when none does (cited from the case file, an earlier
 * report, a web source, or memory).
 */
export function classifyCitedAuthorities(
  output: unknown,
  log: VerificationLogEntry[]
): { citation: string; authority: RetrievedAuthority | null }[] {
  const authorities = summarizePassimRetrieval(log).authorities
    .filter((a) => a.citation)
    .map((a) => ({ a, key: citationKey(a.citation ?? "") }))
    .filter(({ key }) => matchableCitation(key));
  return collectCitations(output).map((citation) => {
    const key = citationKey(citation);
    const matches = authorities.filter(({ key: k }) => key.includes(k)).map(({ a }) => a);
    // Prefer a retrieved, validity-checked match over a search hit.
    matches.sort((x, y) => Number(y.retrieved) - Number(x.retrieved) || Number(y.validity?.checked ?? false) - Number(x.validity?.checked ?? false));
    return { citation, authority: matches[0] ?? null };
  });
}
