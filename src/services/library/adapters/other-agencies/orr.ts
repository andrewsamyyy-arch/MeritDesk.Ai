import { parseStatedDate } from "@/services/monitoring/parse/dates";
import { LibraryLayoutError, type BackfillChunk, type DocumentRef, type FetchDocumentResult, type LibraryAdapterContext, type LibrarySourceAdapter } from "../../types";
import { sha256Hex } from "../../text";
import { cachedPage, chunkOf, fetchFileText, fileFields, fileMetadata, fingerprintOf, isPdfUrl, pageText, type FileText } from "./common";
import { acfArticle, acfBody, acfDates, acfLead, parseAcfGuideToc, parseOrrLetterTables, parseShortUsDate, pathId, type OrrLetterRow } from "./parse";

// HHS's Office of Refugee Resettlement (ORR), on acf.gov:
//
// - the Unaccompanied Alien Children Bureau Policy Guide (one document per
//   guide page its table of contents links: the introduction, the guide to
//   terms, each section, the record of posting and revision dates) and the
//   UAC Bureau's field guidance (PDFs);
// - the Unaccompanied Refugee Minors (URM) policy guide and the 1987 URM
//   guidelines;
// - the Refugee Program Bureau's Policy Letters, Dear Colleague Letters
//   and State Letters on refugee benefits and eligibility (cash and
//   medical assistance, eligible populations, Afghan, Ukrainian and Cuban
//   and Haitian entrants), each letter as ORR's tables list it.
//
// Pages carry ORR's PUBLISHED and UPDATED dates in the right rail; a page's
// UPDATED date is kept in metadata. The letter tables state dates as
// MM/DD/YY; a date is kept only when it falls within a year of the fiscal
// year the letter's number names (the tables carry a few typos, such as a
// 2017 letter dated 03/03/27), else it is left null with the stated text.
//
// acf.gov's robots.txt (Drupal's standard rules) sets no Crawl-delay and
// allows these pages. acf.gov's firewall answers a User-Agent without the
// "Mozilla/5.0 (compatible; ...)" form with a 403 or a JavaScript
// challenge, robots.txt included, so this collector needs the library's
// User-Agent in that form (see the hand-off note); it never tries to pass a
// challenge. US government work: public domain, stored in full.

const HOSTS = ["acf.gov", "www.acf.gov", "www.acf.hhs.gov"] as const;
const AGENCY = "U.S. Department of Health and Human Services, Administration for Children and Families, Office of Refugee Resettlement";
const UAC_GUIDE_URL = "https://acf.gov/orr/policy-guidance/uac-bureau-policy-guide";
const UAC_FIELD_GUIDANCE_URL = "https://acf.gov/orr/policy-guidance/uac-program-field-guidance";
const URM_POLICY_URL = "https://acf.gov/orr/policy-guidance/refugees";
const URM_GUIDE_URL = "https://acf.gov/orr/policy-guidance/guide-eligibility-placement-services-URM";
const LETTER_PAGES = [
  { series: "PL", name: "Policy Letter", url: "https://acf.gov/orr/policy-guidance/refugees/policy-instructions/pl" },
  { series: "DCL", name: "Dear Colleague Letter", url: "https://acf.gov/orr/policy-guidance/refugees/policy-instructions/dcl" },
  { series: "SL", name: "State Letter", url: "https://acf.gov/orr/policy-guidance/refugees/policy-instructions/sl" },
] as const;

type PageListing = { label: string; listedOn: string; guide: string };

/** A guide page (or a PDF it links) as a document: the page's lead title, body and right-rail dates. */
async function fetchGuidePage(ctx: LibraryAdapterContext, ref: DocumentRef, docType: "manual_section" | "policy_memorandum"): Promise<FetchDocumentResult> {
  const listing = ref.listing as PageListing | undefined;
  let lead: { title: string | null; subtitle: string | null } = { title: null, subtitle: null };
  let dates: { published: string | null; updated: string | null } = { published: null, updated: null };
  const htmlContent = (html: string) => {
    lead = acfLead(html);
    dates = acfDates(html);
    return acfBody(html);
  };
  let file: FileText | "not_modified";
  if (isPdfUrl(ref.url)) file = await fetchFileText(ctx, ref.url, ref.known);
  else {
    // Guide pages were read for the listing (to find where each link lands); the run's copy is used.
    const { text, response } = await cachedPage(ctx, ref.url);
    const body = pageText(htmlContent(text) ?? "");
    file = { response, text: body, textKind: body ? "full" : "none", kind: "html", pageCount: null, noTextReason: body ? null : "The page has no text.", extraction: null, original: null };
  }
  if (file === "not_modified") return { kind: "not_modified" };
  const title = lead.title ?? listing?.label ?? ref.externalId;
  return {
    kind: "document",
    document: {
      externalId: ref.externalId,
      docType,
      title: lead.subtitle && !title.includes(lead.subtitle) ? `${title} (${lead.subtitle})` : title,
      citations: [],
      agency: AGENCY,
      publishedDate: parseStatedDate(dates.published),
      precedentialStatus: "not_applicable",
      ...fileFields(file),
      metadata: {
        ...(listing?.guide ? { guide: listing.guide } : {}),
        ...(listing?.label ? { linkLabel: listing.label } : {}),
        ...(listing?.listedOn ? { listedOn: listing.listedOn } : {}),
        ...(lead.subtitle ? { subtitle: lead.subtitle } : {}),
        ...(parseStatedDate(dates.updated) ? { updatedDate: parseStatedDate(dates.updated) } : {}),
        statedDates: { ...(dates.published ? { published: dates.published } : {}), ...(dates.updated ? { updated: dates.updated } : {}) },
        ...fileMetadata(file),
      },
    },
  };
}

/**
 * The pages a table of contents links, each read once so that two links
 * landing on the same page (the guide links some sections both by an
 * older /orr/resource/ address and by its current one) make one document,
 * identified by where it landed; the fingerprint covers the page body, so
 * an edited section is fetched again. PDFs are listed as linked.
 */
async function resolvedRefs(ctx: LibraryAdapterContext, links: { url: string; label: string }[], listedOn: string, guide: string): Promise<DocumentRef[]> {
  const refs = new Map<string, DocumentRef>();
  for (const p of links) {
    let id = pathId(p.url);
    let fingerprint = fingerprintOf(p.label, p.url);
    if (!isPdfUrl(p.url)) {
      const { text, response } = await cachedPage(ctx, p.url);
      id = pathId(response.url);
      fingerprint = fingerprintOf(acfLead(text).title, sha256Hex(acfBody(text) ?? text));
    }
    if (refs.has(id)) continue;
    refs.set(id, { externalId: id, url: p.url, title: p.label, fingerprint, listing: { label: p.label, listedOn, guide } satisfies PageListing });
  }
  return [...refs.values()];
}

async function guideRefs(ctx: LibraryAdapterContext, tocUrl: string, guide: string): Promise<DocumentRef[]> {
  const { text, response } = await cachedPage(ctx, tocUrl);
  const article = acfArticle(text);
  const pages = article ? parseAcfGuideToc(article, response.url) : [];
  if (pages.length === 0) throw new LibraryLayoutError(tocUrl, "no guide pages in the table of contents");
  return resolvedRefs(ctx, pages, tocUrl, guide);
}

async function uacRefs(ctx: LibraryAdapterContext): Promise<DocumentRef[]> {
  const guide = await guideRefs(ctx, UAC_GUIDE_URL, "Unaccompanied Alien Children Bureau Policy Guide");
  const field = await guideRefs(ctx, UAC_FIELD_GUIDANCE_URL, "Unaccompanied Alien Children Bureau Field Guidance");
  const seen = new Set(guide.map((r) => r.externalId));
  return [...guide, ...field.filter((r) => !seen.has(r.externalId))];
}

async function urmRefs(ctx: LibraryAdapterContext): Promise<DocumentRef[]> {
  const guide = await guideRefs(ctx, URM_GUIDE_URL, "Unaccompanied Refugee Minors Policy Guide");
  // The 1987 URM guidelines are linked from the Refugee Program Bureau's policy page, next to the guide.
  const { text, response } = await cachedPage(ctx, URM_POLICY_URL);
  const article = acfArticle(text) ?? "";
  const extra = parseAcfGuideToc(article, response.url).filter((p) => /URM Guidelines|statement-goals-priorities-standards-and-guidelines/i.test(`${p.label} ${p.url}`));
  const seen = new Set(guide.map((r) => r.externalId));
  const more = await resolvedRefs(ctx, extra, URM_POLICY_URL, "Unaccompanied Refugee Minors guidelines (1987)");
  return [...guide, ...more.filter((r) => !seen.has(r.externalId))];
}

export const orrUacPolicyGuideAdapter: LibrarySourceAdapter = {
  code: "orr_uac_policy_guide",
  group: "other-agency-guidance",
  name: "ORR Unaccompanied Alien Children Bureau Policy Guide",
  description:
    "The Office of Refugee Resettlement's policy guide for the care and release of unaccompanied children (placement, release to sponsors, legal services, case management, health, and the record of revisions), with the bureau's field guidance.",
  coverage: "Every page the guide's table of contents on acf.gov links, and every field guidance document on ORR's UAC field guidance page.",
  cadence: "Daily",
  officialUrl: UAC_GUIDE_URL,
  hosts: HOSTS,
  license: "public_domain",
  staleAfterHours: 48,
  recheckAfterDays: 14,

  async listUpdates(ctx) {
    return { refs: await uacRefs(ctx) };
  },
  async backfill(ctx, cursor): Promise<BackfillChunk> {
    const { items, nextCursor, progress } = chunkOf(await uacRefs(ctx), cursor, 200);
    return { refs: items, nextCursor, progress };
  },
  fetchDocument(ctx, ref) {
    return fetchGuidePage(ctx, ref, "manual_section");
  },
};

export const orrUrmPolicyGuideAdapter: LibrarySourceAdapter = {
  code: "orr_urm_policy_guide",
  group: "other-agency-guidance",
  name: "ORR Unaccompanied Refugee Minors Policy Guide",
  description:
    "The Office of Refugee Resettlement's guide to eligibility, placement and services in the Unaccompanied Refugee Minors program, and ORR's 1987 URM guidelines.",
  coverage: "Every page the URM guide's table of contents on acf.gov links, and the 1987 URM guidelines page.",
  cadence: "Daily",
  officialUrl: URM_GUIDE_URL,
  hosts: HOSTS,
  license: "public_domain",
  staleAfterHours: 48,
  recheckAfterDays: 30,

  async listUpdates(ctx) {
    return { refs: await urmRefs(ctx) };
  },
  async backfill(ctx): Promise<BackfillChunk> {
    const refs = await urmRefs(ctx);
    return { refs, nextCursor: null, progress: `${refs.length} guide pages` };
  },
  fetchDocument(ctx, ref) {
    return fetchGuidePage(ctx, ref, "manual_section");
  },
};

type LetterListing = OrrLetterRow & { seriesName: string; listedOn: string };

async function letterRefs(ctx: LibraryAdapterContext): Promise<DocumentRef[]> {
  const refs = new Map<string, DocumentRef>();
  for (const page of LETTER_PAGES) {
    const { text, response } = await cachedPage(ctx, page.url);
    const article = acfArticle(text);
    const rows = article ? parseOrrLetterTables(article, response.url, page.series) : [];
    if (rows.length === 0) throw new LibraryLayoutError(page.url, `no ${page.name} rows (title link, number, date)`);
    for (const row of rows) {
      const id = `${page.series} ${row.number}`;
      // A number listed twice (a letter and its FAQ) keeps both, the second by its own page.
      const key = refs.has(id) ? `${id} ${pathId(row.url)}` : id;
      if (refs.has(key)) continue;
      refs.set(key, {
        externalId: key,
        url: row.url,
        title: `${page.name} ${row.number}: ${row.title}`,
        fingerprint: fingerprintOf(row.title, row.url, row.dateText, row.note),
        listing: { ...row, seriesName: page.name, listedOn: page.url } satisfies LetterListing,
      });
    }
  }
  return [...refs.values()];
}

/** Whether a letter's date falls within a year of the fiscal year its number names ("25-03": FY 2025, October 2024 to September 2025). */
function plausibleLetterDate(iso: string | null, number: string, now: Date): boolean {
  if (!iso) return false;
  const yy = Number(number.slice(0, 2));
  const fy = 2000 + yy > now.getUTCFullYear() + 1 ? 1900 + yy : 2000 + yy;
  const year = Number(iso.slice(0, 4));
  return year >= fy - 2 && year <= fy + 1;
}

export const orrRefugeeLettersAdapter: LibrarySourceAdapter = {
  code: "orr_refugee_policy_letters",
  group: "other-agency-guidance",
  name: "ORR refugee benefits and eligibility letters",
  description:
    "The Office of Refugee Resettlement's Policy Letters, Dear Colleague Letters and State Letters on refugee cash and medical assistance, the populations eligible for ORR benefits and services, and program administration.",
  coverage: "Every letter in ORR's Policy Letter, Dear Colleague Letter and State Letter tables on acf.gov (State Letters from 2000).",
  cadence: "Daily",
  officialUrl: "https://acf.gov/orr/policy-guidance/refugees",
  hosts: HOSTS,
  license: "public_domain",
  staleAfterHours: 48,
  recheckAfterDays: 30,

  async listUpdates(ctx) {
    return { refs: await letterRefs(ctx) };
  },
  async backfill(ctx, cursor): Promise<BackfillChunk> {
    const { items, nextCursor, progress } = chunkOf(await letterRefs(ctx), cursor, 200);
    return { refs: items, nextCursor, progress };
  },
  async fetchDocument(ctx, ref): Promise<FetchDocumentResult> {
    const listing = ref.listing as LetterListing | undefined;
    if (!listing?.number) return { kind: "skip", reason: `${ref.externalId}: the listing data is missing.` };
    const result = await fetchGuidePage(ctx, ref, "policy_memorandum");
    if (result.kind !== "document") return result;
    const listed = parseShortUsDate(listing.dateText, ctx.now);
    const date = plausibleLetterDate(listed, listing.number, ctx.now) ? listed : null;
    const doc = result.document;
    return {
      kind: "document",
      document: {
        ...doc,
        title: `${listing.seriesName} ${listing.number}: ${listing.title}`,
        citations: [`ORR ${listing.series} ${listing.number}`],
        publishedDate: date ?? doc.publishedDate ?? null,
        metadata: {
          ...doc.metadata,
          series: listing.seriesName,
          letterNumber: listing.number,
          ...(listing.group ? { table: listing.group } : {}),
          ...(listing.note ? { note: listing.note } : {}),
          listedOn: listing.listedOn,
          statedDates: {
            ...((doc.metadata?.statedDates as Record<string, string> | undefined) ?? {}),
            ...(listing.dateText ? { listedPublicationDate: listing.dateText } : {}),
          },
          ...(listed && !date ? { dateNote: `The table's date ${listing.dateText} does not fall in the fiscal year of letter ${listing.number}; it is not used as the publication date.` } : {}),
        },
      },
    };
  },
};
