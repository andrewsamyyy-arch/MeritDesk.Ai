import { LibraryLayoutError, type BackfillChunk, type DocumentRef, type FetchDocumentResult, type LibraryAdapterContext, type LibrarySourceAdapter } from "../../types";
import { chunkOf } from "./chunk";
import { readTravelIndex, readTravelPage, travelDocument, travelRef, uniqueRefs, TRAVEL_HOSTS, type TravelListing } from "./travel";

// Intercountry adoption guidance from travel.state.gov: the State
// Department's adoption pages (the adoption process, adoption service
// providers, post-adoption, adoptions from the United States, guidance for
// adoption professionals, reference) and its country information pages
// (whether the country is a Hague Adoption Convention party, who may adopt
// and who may be adopted, the country's process, and the U.S. immigrant
// visa process for the child), each page a document.
//
// - Daily and backfill read the Intercountry Adoption page (its sections)
//   and the country information index (its countries). Country pages embed
//   the country's travel-advisory banner, a separate publication left out of
//   the text (./parse.ts travelDocumentHtml). The pages carry no date, so a
//   listed page is checked again (conditional GET) every RECHECK_DAYS days.
// - travel.state.gov's bot protection: see ./travel.ts.
//
// US government work: public domain, stored in full.

const HOME_URL = "https://travel.state.gov/content/travel/en/Intercountry-Adoption.html";
const COUNTRIES_URL = "https://travel.state.gov/content/travel/en/Intercountry-Adoption/Intercountry-Adoption-Country-Information.html";
const SECTION_PAGE = /^\/content\/travel\/en\/Intercountry-Adoption\/[^/]+\.html$/i;
const COUNTRY_PAGE = /^\/content\/travel\/en\/Intercountry-Adoption\/Intercountry-Adoption-Country-Information\/[^/]+\.html$/i;
const PAGE_SIZE = 100;
const RECHECK_DAYS = 14;

async function listPages(ctx: LibraryAdapterContext): Promise<DocumentRef[]> {
  const home = await readTravelIndex(ctx, HOME_URL, SECTION_PAGE);
  if (home.links.length < 3) throw new LibraryLayoutError(HOME_URL, `only ${home.links.length} section links found`);
  const countries = await readTravelIndex(ctx, COUNTRIES_URL, COUNTRY_PAGE);
  if (countries.links.length < 50) throw new LibraryLayoutError(COUNTRIES_URL, `only ${countries.links.length} country links found`);
  const refs: DocumentRef[] = [travelRef(home.url, { kind: "intercountry adoption", listedText: home.heading ?? "Intercountry Adoption", listedOn: home.url, indexHeading: home.heading })];
  for (const link of home.links) refs.push(travelRef(link.url, { kind: "intercountry adoption", listedText: link.text, listedOn: home.url, indexHeading: home.heading }));
  for (const link of countries.links) {
    refs.push(travelRef(link.url, { kind: "country information", listedText: link.text, listedOn: countries.url, indexHeading: countries.heading, country: link.text }));
  }
  return uniqueRefs(refs);
}

export const dosAdoptionAdapter: LibrarySourceAdapter = {
  code: "dos_intercountry_adoption",
  group: "other-agency-guidance",
  name: "Intercountry adoption guidance (State Department)",
  description:
    "The State Department's intercountry adoption guidance and its country information pages (Hague Convention status, eligibility, the country's process and the child's immigrant visa), from travel.state.gov.",
  coverage: "The sections the Intercountry Adoption page links and every country information page its country index links (about 200).",
  cadence: `Daily (each page checked again every ${RECHECK_DAYS} days)`,
  officialUrl: HOME_URL,
  hosts: TRAVEL_HOSTS,
  license: "public_domain",
  staleAfterHours: 48,
  recheckAfterDays: RECHECK_DAYS,

  async listUpdates(ctx) {
    return { refs: await listPages(ctx) };
  },

  async backfill(ctx, cursor): Promise<BackfillChunk> {
    return chunkOf(await listPages(ctx), cursor, PAGE_SIZE);
  },

  async fetchDocument(ctx, ref): Promise<FetchDocumentResult> {
    const page = await readTravelPage(ctx, ref);
    if (!page) return { kind: "not_modified" };
    const listing = ref.listing as TravelListing | undefined;
    const hague = /Hague Adoption Convention Country\?\s*\n+\s*(Yes|No)\b/i.exec(page.text)?.[1] ?? null;
    // Country pages are titled "Albania Intercountry Adoption Information" (their <title>); the others by their heading.
    const title = listing?.kind === "country information" && page.pageTitle ? page.pageTitle : (page.heading ?? page.pageTitle ?? listing?.listedText ?? ref.externalId);
    return travelDocument(ref, page, {
      docType: "web_guidance",
      title,
      metadata: {
        section: listing?.kind ?? null,
        ...(hague ? { hagueAdoptionConventionCountry: hague } : {}),
      },
    });
  },
};
