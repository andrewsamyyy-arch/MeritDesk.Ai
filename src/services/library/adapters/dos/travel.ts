import { htmlToDocumentText, pageTitle } from "../../extract/html";
import { sha256Hex } from "../../text";
import {
  LibraryLayoutError,
  type DocumentRef,
  type FetchDocumentResult,
  type LibraryAdapterContext,
  type LibraryDocType,
  type LibraryHttpResponse,
} from "../../types";
import { collapse, decodeHtml, travelDocumentHtml, travelHeading, travelLinks, travelMainCopy, travelPageId, type PageLink } from "./parse";

// What the travel.state.gov collectors in this folder share (consular post
// and NVC instructions, reciprocity and civil documents, intercountry
// adoption): reading an index page's links and turning one of the site's
// guidance pages into a document. Every page of the site uses the same
// template, so the main copy is found the same way on each.
//
// travel.state.gov sits behind a bot-protection service that, when this
// collector was written, refused automated requests from the test machine
// (HTTP 403 with a challenge page), so the parsers were checked against
// archived copies of the pages instead. The collectors do not try to get
// around it: the request fails, the run fails with the site's answer, and
// /library shows the source as failing until the site lets the collector's
// declared User-Agent through.

export const TRAVEL_HOSTS = ["travel.state.gov"] as const;
export const CONSULAR_AFFAIRS = "U.S. Department of State, Bureau of Consular Affairs";

export type TravelIndex = { url: string; heading: string | null; links: PageLink[] };

/** An index page's heading and its links to pages whose path matches `pattern`; a page without the site's main copy fails the run. */
export async function readTravelIndex(ctx: LibraryAdapterContext, url: string, pattern: RegExp): Promise<TravelIndex> {
  const { text, response } = await ctx.http.getText(url, { expect: "html" });
  const main = travelMainCopy(text);
  if (!main) throw new LibraryLayoutError(url, "no main copy (tsg-rwd-main-copy-body-frame)");
  return { url: response.url, heading: travelHeading(text, main), links: travelLinks(main, response.url, pattern) };
}

/** What a travel.state.gov ref carries from its listing. */
export type TravelListing = {
  /** Which list it came from ("post instructions", "country information"). */
  kind: string;
  listedText: string;
  listedOn: string;
  indexHeading: string | null;
  /** Set for country pages: the country as the index names it. */
  country?: string;
};

export function travelRef(url: string, listing: TravelListing): DocumentRef {
  return {
    externalId: travelPageId(url),
    url,
    title: listing.listedText || travelPageId(url),
    fingerprint: sha256Hex([url, listing.listedText, listing.kind].join("\u0000")).slice(0, 32),
    listing,
  };
}

/** Refs from several lists, each page once (the first list that names it wins). */
export function uniqueRefs(refs: DocumentRef[]): DocumentRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => (seen.has(r.externalId) ? false : (seen.add(r.externalId), true)));
}

export type TravelPage = { html: string; main: string; heading: string | null; pageTitle: string | null; text: string; response: LibraryHttpResponse };

/** Fetches one guidance page (conditional) and reads its main copy; null when it came back 304. */
export async function readTravelPage(ctx: LibraryAdapterContext, ref: DocumentRef): Promise<TravelPage | null> {
  const response = await ctx.http.get(ref.url, { expect: "html", conditional: ref.known ?? null });
  if (response.notModified) return null;
  const html = decodeHtml(response.body, response.charset);
  const main = travelMainCopy(html);
  if (!main) throw new LibraryLayoutError(response.url, "no main copy (tsg-rwd-main-copy-body-frame)");
  return {
    html,
    main,
    heading: travelHeading(html, main),
    pageTitle: pageTitle(html),
    text: htmlToDocumentText(travelDocumentHtml(main)),
    response,
  };
}

/** A guidance page as a document, with the type, title and metadata one source knows; a page with no text is skipped. */
export function travelDocument(
  ref: DocumentRef,
  page: TravelPage,
  params: { docType: LibraryDocType; title: string; metadata?: Record<string, unknown> }
): FetchDocumentResult {
  const listing = ref.listing as TravelListing | undefined;
  if (!page.text) return { kind: "skip", reason: `${ref.externalId}: the page has no text in its main copy.` };
  return {
    kind: "document",
    document: {
      externalId: ref.externalId,
      docType: params.docType,
      title: collapse(params.title),
      citations: [],
      agency: CONSULAR_AFFAIRS,
      precedentialStatus: "not_applicable",
      officialUrl: page.response.url,
      text: page.text,
      metadata: {
        ...(page.heading ? { pageHeading: page.heading } : {}),
        ...(listing?.listedText ? { listedAs: listing.listedText } : {}),
        ...(listing?.listedOn ? { listedOn: listing.listedOn } : {}),
        ...(listing?.country ? { country: listing.country } : {}),
        ...params.metadata,
      },
      fetch: { response: page.response },
    },
  };
}
