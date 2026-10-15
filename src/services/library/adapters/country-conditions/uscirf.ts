import { parseStatedDate } from "@/services/monitoring/parse/dates";
import { htmlToDocumentText, resolveUrl } from "../../extract/html";
import { extractPdfText } from "../../extract/pdf";
import { sha256Hex } from "../../text";
import {
  LibraryLayoutError,
  type BackfillChunk,
  type DocumentRef,
  type FetchDocumentResult,
  type LibraryAdapterContext,
  type LibrarySourceAdapter,
} from "../../types";
import { countryFields } from "./country";
import { countryOpeningTitle, parseUscirfList, parseUscirfPublication, type UscirfListItem, type UscirfListPage } from "./parse";

// The U.S. Commission on International Religious Freedom's publications:
// its annual reports and their country chapters, country updates,
// factsheets, policy briefs and hearing summaries, read from
// https://www.uscirf.gov/publications (newest first, ten a page, the pager's
// "next" link to the following page) and each publication's page, whose
// text is the PDF it links ("View PDF"); a publication with no PDF keeps the
// description its page prints.
//
// - Daily: the first list page, and following pages while every
//   publication on a page is newer than the last run. Backfill:
//   PAGES_PER_CHUNK list pages per chunk, following the "next" links (the
//   cursor is the next page's URL as the pager gave it).
// - Country: the list's own country filter names the countries USCIRF
//   reports on; a publication whose title opens with one of those names
//   ("Iraq Country Update", "Burma Chapter - 2019 Annual Report") is filed
//   under it (metadata.country). Other publications (thematic reports, the
//   annual report as a whole) have no country.
// - www.uscirf.gov answered automated requests from the test machine with
//   HTTP 403 when this collector was written (the page layouts were read
//   from saved copies); the collector does not try to get around it, the
//   run fails with the site's answer, and /library shows the source as
//   failing until the site lets the library's User-Agent through.
//
// USCIRF is an independent U.S. federal government commission (22 U.S.C.
// 6431); its publications are U.S. government works: public domain, stored
// in full.

const LIST_URL = "https://www.uscirf.gov/publications";
const HOSTS = ["www.uscirf.gov", "uscirf.gov"] as const;
const AGENCY = "U.S. Commission on International Religious Freedom";
const PAGES_PER_CHUNK = 4;
const DAILY_MAX_PAGES = 5;

type Listing = { title: string; dateText: string | null; datetime: string | null; pdfUrl: string | null; country: string | null; listedOn: string };
type Cursor = { url: string; page: number };

function isCursor(value: unknown): value is Cursor {
  const c = value as Cursor;
  return Boolean(c) && typeof c.url === "string" && Number.isInteger(c.page);
}

async function readListPage(ctx: LibraryAdapterContext, url: string, first: boolean): Promise<UscirfListPage> {
  const { text, response } = await ctx.http.getText(url, { expect: "html" });
  const page = parseUscirfList(text, response.url);
  if (!page) throw new LibraryLayoutError(url, "no publications view");
  if (first && page.items.length === 0) throw new LibraryLayoutError(url, "the publications list shows no publications");
  return page;
}

function refFor(item: UscirfListItem, countries: readonly string[], listedOn: string): DocumentRef {
  const listing: Listing = {
    title: item.title,
    dateText: item.dateText,
    datetime: item.datetime,
    pdfUrl: item.pdfUrl,
    country: countryOpeningTitle(item.title, countries),
    listedOn,
  };
  return {
    // The list links most publications at /publications/<slug> and some at /publication/<slug>; the id is the same either way.
    externalId: new URL(item.url).pathname.replace(/^\/publication\//, "/publications/"),
    url: item.url,
    title: item.title,
    fingerprint: sha256Hex([item.url, item.title, item.dateText ?? "", item.pdfUrl ?? ""].join("\u0000")).slice(0, 32),
    listing,
  };
}

function itemTime(item: UscirfListItem): number {
  return new Date(item.datetime ?? parseStatedDate(item.dateText) ?? "").getTime();
}

function unique(refs: DocumentRef[]): DocumentRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => (seen.has(r.externalId) ? false : (seen.add(r.externalId), true)));
}

export const uscirfReportsAdapter: LibrarySourceAdapter = {
  code: "uscirf_reports",
  group: "country-conditions",
  name: "USCIRF annual reports and country publications",
  description:
    "The U.S. Commission on International Religious Freedom's annual reports, country chapters, country updates, factsheets and other publications, read from its publications list and each publication's PDF.",
  coverage: "Every publication USCIRF's publications list shows, as far back as its pages go.",
  cadence: "Daily",
  officialUrl: LIST_URL,
  hosts: HOSTS,
  license: "public_domain",
  staleAfterHours: 72,
  recheckAfterDays: 90,

  async listUpdates(ctx, since) {
    const cutoff = since ? since.getTime() - 2 * 24 * 60 * 60 * 1000 : null;
    const refs: DocumentRef[] = [];
    let url: string | null = LIST_URL;
    for (let n = 0; url && n < (cutoff ? DAILY_MAX_PAGES : 1); n++) {
      const page = await readListPage(ctx, url, n === 0);
      refs.push(...page.items.map((i) => refFor(i, page.countries, url!)));
      const times = page.items.map(itemTime).filter((t) => !Number.isNaN(t));
      if (!cutoff || times.length === 0 || Math.min(...times) < cutoff) break;
      url = page.nextUrl;
    }
    return { refs: unique(refs) };
  },

  async backfill(ctx, cursor): Promise<BackfillChunk> {
    const start: Cursor = isCursor(cursor) ? cursor : { url: LIST_URL, page: 0 };
    const refs: DocumentRef[] = [];
    let url: string | null = start.url;
    let page = start.page;
    let lastPage = 0;
    for (let n = 0; url && n < PAGES_PER_CHUNK; n++) {
      const list = await readListPage(ctx, url, page === 0);
      lastPage = Math.max(lastPage, list.lastPage);
      if (list.items.length === 0) {
        ctx.note(`List page ${page + 1} shows no publications; the walk ends there.`);
        url = null;
        break;
      }
      refs.push(...list.items.map((i) => refFor(i, list.countries, url!)));
      url = list.nextUrl;
      page++;
    }
    return {
      refs: unique(refs),
      nextCursor: url ? { url, page } : null,
      progress: `list pages ${start.page + 1} to ${page}${lastPage ? ` of about ${lastPage + 1}` : ""}`,
    };
  },

  async fetchDocument(ctx, ref): Promise<FetchDocumentResult> {
    const listing = ref.listing as Listing | undefined;
    const { text: html, response: pageResponse } = await ctx.http.getText(ref.url, { expect: "html" });
    const pub = parseUscirfPublication(html);
    if (!pub) throw new LibraryLayoutError(ref.url, "no main content block");
    const title = pub.title ?? listing?.title;
    if (!title) throw new LibraryLayoutError(ref.url, "no publication title");
    // The page's "View PDF" button, else the list's "View PDF" link, else the first PDF the description links
    // (the description can also link related earlier publications, so it comes last).
    const pdfUrl =
      (pub.pdfHref ? resolveUrl(pub.pdfHref, pageResponse.url) : null) ??
      listing?.pdfUrl ??
      (pub.descriptionPdfHref ? resolveUrl(pub.descriptionPdfHref, pageResponse.url) : null);
    const description = pub.descriptionHtml ? htmlToDocumentText(pub.descriptionHtml) : "";
    const base = {
      externalId: ref.externalId,
      docType: "report" as const,
      title,
      citations: [],
      agency: AGENCY,
      publishedDate: parseStatedDate(listing?.dateText ?? null),
      precedentialStatus: "not_applicable" as const,
      officialUrl: pageResponse.url,
    };
    const metadata = {
      ...countryFields(listing?.country ?? null),
      ...(description ? { summary: description } : {}),
      ...(listing?.listedOn ? { listedOn: listing.listedOn } : {}),
      statedDates: listing?.dateText ? { listed: listing.dateText } : {},
    };
    if (!pdfUrl || !HOSTS.includes(new URL(pdfUrl).hostname as (typeof HOSTS)[number])) {
      if (pdfUrl) ctx.note(`${ref.externalId}: the PDF is on another host (${new URL(pdfUrl).hostname}); the page's description is kept.`);
      return { kind: "document", document: { ...base, text: description, metadata: { ...metadata, ...(pdfUrl ? { pdfUrl } : {}) }, fetch: { response: pageResponse } } };
    }
    const response = await ctx.http.get(pdfUrl, { expect: "pdf", conditional: ref.known ?? null });
    if (response.notModified) return { kind: "not_modified" };
    const pdf = await extractPdfText(response.body);
    if (pdf.truncated) ctx.note(`${ref.externalId}: only the first ${pdf.pagesRead} page(s) of ${pdf.pageCount} were read (size caps).`);
    return {
      kind: "document",
      document: {
        ...base,
        originalUrl: response.url,
        text: pdf.pagesWithText > 0 ? pdf.text : "",
        textKind: pdf.pagesWithText > 0 ? "full" : "none",
        metadata: {
          ...metadata,
          pdfUrl: response.url,
          pageCount: pdf.pageCount,
          ...(pdf.pagesWithText === 0 ? { textNote: "The PDF has no text layer (a scan); no OCR is run." } : {}),
        },
        original: { bytes: response.body, contentType: "application/pdf", extension: "pdf" },
        fetch: { response, extraction: { method: pdf.method, pages: pdf.pageCount, pagesWithText: pdf.pagesWithText, ms: pdf.ms, truncated: pdf.truncated } },
      },
    };
  },
};
