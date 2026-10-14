import type { PassimProblemSource } from "@/db/schema";
import { officialUrl } from "@/services/passim/results";
import { isAllowedHttpsUrl } from "../text";
import type { LegalUpdateItemType, ParsedItem } from "../types";

// Reads Passim AI's get_regulatory_updates and get_corpus_info results (JSON
// over MCP) into what the monitor stores: legal_updates items with the
// official link and the text Passim returned, and the daily library status.
// Pure, like the other parsers, so saved results can be replayed in a test.
// Nothing is filled in from anywhere but the result: an item Passim lists
// without an official link or a title is left out, with a note.

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, max = 2_000): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Passim marks text it wrote itself (not the publication's words) with this prefix. */
const DERIVED_TEXT = /^\[derived summary\b/i;

/** The Federal Register document number in a federalregister.gov or govinfo.gov link, for the cross-source key. */
export function federalRegisterDocumentNumber(url: string): string | null {
  const fr = /federalregister\.gov\/(?:documents|d)\/(?:\d{4}\/\d{2}\/\d{2}\/)?(\d{4}-\d{4,6})(?:\/|$)/i.exec(url);
  if (fr) return fr[1];
  const govinfo = /govinfo\.gov\/.*FR-\d{4}-\d{2}-\d{2}\/(?:pdf\/)?(\d{4}-\d{4,6})\.pdf/i.exec(url);
  return govinfo ? govinfo[1] : null;
}

/**
 * The item type the app's feed and summary step use, from what Passim says
 * about the item (its court, source and update type) and its link. Falls
 * back to "Other official publication" rather than guessing.
 */
export function passimItemType(meta: JsonObject, url: string): { itemType: LegalUpdateItemType; circuit: string | null } {
  const court = (str(meta.court, 40) ?? "").toLowerCase();
  const display = (str(meta.source_display, 200) ?? "").toLowerCase();
  const updateType = (str(meta.update_type, 60) ?? "").toLowerCase();
  const circuit = /^ca(\d{1,2})$/.exec(court)?.[1] ?? null;
  if (circuit) return { itemType: "Court of appeals published opinion", circuit };
  if (court === "scotus" || display.includes("supreme court")) return { itemType: "Supreme Court decision", circuit: null };
  if (display.includes("attorney general")) return { itemType: "AG precedent", circuit: null };
  if (display.includes("board of immigration appeals")) return { itemType: "BIA precedent", circuit: null };
  if (display.includes("federal register") || display.includes("code of federal regulations") || /federalregister\.gov|govinfo\.gov/i.test(url)) {
    return { itemType: "Federal Register", circuit: null };
  }
  if (display.includes("policy manual") && display.includes("uscis")) return { itemType: "USCIS Policy Manual update", circuit: null };
  if (display.includes("practice manual")) return { itemType: "Practice Manual", circuit: null };
  if (display.includes("memo") || updateType === "new_policy") return { itemType: "Policy memorandum", circuit: null };
  return { itemType: "Other official publication", circuit: null };
}

/**
 * One get_regulatory_updates record as a ParsedItem, or a note saying why it
 * was left out. `documentHosts` are the official document hosts a summary
 * may read a PDF from; a PDF link elsewhere is kept as the official link only.
 */
export function passimRecordToItem(
  record: unknown,
  opts: { readerHosts: readonly string[]; documentHosts: readonly string[] }
): { item: ParsedItem } | { note: string } {
  if (!isObject(record)) return { note: "A record that was not an object was left out." };
  const meta = isObject(record.metadata) ? record.metadata : {};
  const externalId = str(record.source_id, 200);
  const title = str(record.title, 1_000);
  const url = officialUrl(record.url, opts.readerHosts);
  if (!externalId || !title) return { note: "An item without an id or a title was left out." };
  if (!url) return { note: `"${title.slice(0, 120)}" was left out: Passim gave no official source link for it.` };

  const { itemType, circuit } = passimItemType(meta, url);
  const displayDate = str(meta.display_date, 40);
  const text = str(record.text, 8_000);
  const derived = text !== null && DERIVED_TEXT.test(text);
  const frNumber = federalRegisterDocumentNumber(url);
  let path = "";
  try {
    const parsed = new URL(url);
    path = parsed.pathname + parsed.search;
  } catch {
    return { note: `"${title.slice(0, 120)}" was left out: its link is not a valid URL.` };
  }
  // A PDF, or a justice.gov ".../dl" download link: the summary step may read it.
  const looksLikeDocument = /\.pdf(\?|$)/i.test(path) || /\/dl(\?|$)/i.test(path);
  const facts: Record<string, string> = { passimItemId: externalId };
  const factFields: [string, unknown][] = [
    ["passimUpdateType", meta.update_type],
    ["passimSource", meta.source_display],
    ["passimDateBasis", meta.date_basis],
    ["passimEffectiveDate", meta.effective_date],
    ["passimTextConfidence", record.text_confidence],
  ];
  for (const [key, value] of factFields) {
    const v = str(value, 200);
    if (v) facts[key] = v;
  }
  facts.passimText = derived
    ? "derived_summary (Passim's own summary, not the publication's words)"
    : "source_text (the publication's text as Passim returned it, possibly cut short)";

  return {
    item: {
      externalId,
      crossSourceKey: frNumber ? `fr:${frNumber}` : null,
      itemType,
      title,
      citation: str(record.citation, 300),
      officialUrl: url,
      documentUrl: looksLikeDocument && isAllowedHttpsUrl(url, opts.documentHosts) ? url : null,
      publishedDateText: displayDate,
      publishedOn: displayDate && ISO_DATE.test(displayDate) ? displayDate : null,
      excerpt: text ?? title,
      circuit,
      listingFacts: facts,
      listedOnUrl: url,
    },
  };
}

/** Whether a stored Passim item's excerpt is Passim's own summary rather than the publication's text. */
export function passimExcerptIsDerived(listingFacts: unknown): boolean {
  return isObject(listingFacts) && typeof listingFacts.passimText === "string" && listingFacts.passimText.startsWith("derived_summary");
}

/** One page of get_regulatory_updates: its items, notes, and the cursor for the next page. */
export function parsePassimUpdatesPage(
  payload: unknown,
  opts: { readerHosts: readonly string[]; documentHosts: readonly string[] }
): { items: ParsedItem[]; rowsSeen: number; notes: string[]; nextCursor: string | null; recognized: boolean } {
  if (!isObject(payload) || !Array.isArray(payload.records)) {
    return { items: [], rowsSeen: 0, notes: [], nextCursor: null, recognized: false };
  }
  const items: ParsedItem[] = [];
  const notes: string[] = [];
  for (const record of payload.records) {
    const result = passimRecordToItem(record, opts);
    if ("item" in result) items.push(result.item);
    else notes.push(result.note);
  }
  const meta = isObject(payload.meta) ? payload.meta : {};
  const nextCursor = meta.has_more === true ? str(meta.next_cursor, 8_000) : null;
  return { items, rowsSeen: payload.records.length, notes, nextCursor, recognized: true };
}

// --- Library status (get_corpus_info) ----------------------------------------

/** Freshness grades and statuses that make a source a problem the page warns about. */
const PROBLEM_GRADE = /fail|stale|error|expired|unavailable/i;

export type LibraryStatus = {
  status: "ok" | "warning";
  latestDecisionDate: string | null;
  referenceFreshnessGrades: Record<string, number> | null;
  problemSources: PassimProblemSource[];
  summary: Record<string, unknown>;
};

function gradeCounts(value: unknown): Record<string, number> | null {
  if (!isObject(value)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "number" && Number.isFinite(v)) out[k.slice(0, 60)] = v;
  return out;
}

/** Sources a get_corpus_info detail page lists with a problem grade or status, as Passim reports them. */
export function problemSourcesFromDetail(payload: unknown, section: string): { problems: PassimProblemSource[]; nextOffset: number | null } {
  if (!isObject(payload)) return { problems: [], nextOffset: null };
  const rows = Array.isArray(payload[section]) ? (payload[section] as unknown[]) : [];
  const problems: PassimProblemSource[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const freshness = isObject(row.freshness) ? row.freshness : row;
    const grade = str(freshness.freshness_grade, 60);
    const status = str(freshness.status, 60);
    const problemGrade = grade && PROBLEM_GRADE.test(grade) ? grade : status && status !== "available" ? status : null;
    if (!problemGrade) continue;
    problems.push({
      section,
      code: str(row.source_code ?? row.source ?? freshness.source_code, 120) ?? "",
      name: str(row.source_name ?? row.display_name ?? freshness.source_name, 200) ?? "",
      grade: problemGrade,
      reason: str(freshness.stale_reason ?? freshness.error ?? freshness.last_error, 400),
      lastSuccessfulAt: str(freshness.last_successful_at, 40),
      officialUrl: str(freshness.official_url, 500),
    });
  }
  const pagination = isObject(payload.pagination) ? payload.pagination : {};
  const nextOffset = typeof pagination.next_offset === "number" ? pagination.next_offset : null;
  return { problems, nextOffset };
}

/**
 * The library status from get_corpus_info's summary and the problem sources
 * found on its detail pages. "warning" when Passim reports a failed or stale
 * source (by grade count, by a source's grade or status, or the USCIS Policy
 * Manual graph marked stale) or says its summary is partial.
 */
export function libraryStatusFromCorpusInfo(summaryPayload: unknown, problems: PassimProblemSource[]): LibraryStatus {
  const root = isObject(summaryPayload) ? summaryPayload : {};
  const sections = isObject(root.sections) ? root.sections : {};
  const cases = isObject(sections.case_sources) ? sections.case_sources : {};
  const refs = isObject(sections.reference_sources) ? sections.reference_sources : {};
  const statutes = isObject(sections.statutes) ? sections.statutes : {};
  const uscis = isObject(sections.uscis_policy_currentness) ? sections.uscis_policy_currentness : {};
  const visa = isObject(sections.visa_bulletin) ? sections.visa_bulletin : {};
  const visaLatest = isObject(visa.latest) ? visa.latest : {};

  const referenceFreshnessGrades = gradeCounts(refs.freshness_grade_counts);
  const statuteFreshnessGrades = gradeCounts(statutes.freshness_grade_counts);
  const countedProblems = [referenceFreshnessGrades, statuteFreshnessGrades].some(
    (counts) => counts && Object.entries(counts).some(([grade, n]) => n > 0 && PROBLEM_GRADE.test(grade))
  );
  const uscisStale = uscis.stale === true;
  const partial = root.partial === true;

  const summary: Record<string, unknown> = {
    caseSourceCount: typeof cases.item_count === "number" ? cases.item_count : null,
    caseDocumentCount: typeof cases.total_document_count === "number" ? cases.total_document_count : null,
    caseLatestUpdatedAt: str(cases.latest_updated_at, 40),
    unpublishedCoverageThrough: isObject(cases.unpublished_coverage_through) ? cases.unpublished_coverage_through : null,
    referenceSourceCount: typeof refs.item_count === "number" ? refs.item_count : null,
    statuteFreshnessGrades,
    uscisPolicyManualCurrentAsOf: str(uscis.current_as_of, 40),
    uscisPolicyManualStale: typeof uscis.stale === "boolean" ? uscis.stale : null,
    visaBulletinLatest: str(visaLatest.label, 40),
    partial,
  };

  return {
    status: problems.length > 0 || countedProblems || uscisStale || partial ? "warning" : "ok",
    latestDecisionDate: str(cases.latest_decision_date, 40),
    referenceFreshnessGrades,
    problemSources: problems,
    summary,
  };
}
