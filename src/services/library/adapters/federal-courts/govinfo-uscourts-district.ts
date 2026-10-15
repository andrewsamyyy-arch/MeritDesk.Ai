import { LibraryLayoutError, type BackfillChunk, type DocumentRef, type LibraryAdapterContext, type LibrarySourceAdapter } from "../../types";
import { fetchGranule, granuleRefs, GOVINFO_HOST, readPackageMods } from "./govinfo";
import { isoDateOrNull, parseGovinfoPackageList, type GovinfoPackageEntry } from "./parse";

// Immigration decisions of the federal district courts from GovInfo's
// United States Courts Opinions collection (USCOURTS;
// https://www.govinfo.gov/app/collection/uscourts), found with the GovInfo
// API (api.govinfo.gov, an api.data.gov key in API_DATA_GOV_KEY, sent as the
// X-Api-Key header) by the civil nature-of-suit code the court gave the case
// on its civil cover sheet (JS 44), one stream per code:
//
//   463  Habeas Corpus - Alien Detainee   (immigration detention habeas)
//   462  Naturalization Application       (including 8 U.S.C. 1447(b) delay suits)
//   465  Other Immigration Actions         (mandamus and APA suits over
//                                           immigration benefits and visas)
//
// Each case's MODS record (www.govinfo.gov, see ./govinfo.ts) gives its
// orders and opinions, each read from its PDF. Suits filed under other
// codes (an APA suit coded 890 or 899, a detention habeas from before code
// 463 was used, coded 530) are not identified: the API offers no full-text
// filter by GET, and the framework's client makes GET requests only.
//
// - Daily: /collections/USCOURTS/<since> per code (cases GovInfo added or
//   changed), each case's MODS record.
// - Backfill: /published/1900-01-01/<walk start> per code, newest first, one
//   API page (PAGE_SIZE cases) a chunk; the API's own nextPage link is the
//   cursor. A cursor the API no longer accepts restarts that code at the
//   last date reached.
// - District court decisions bind no other court: stored non-precedential.
// - US government work: public domain. No legal-update feed (the feed does
//   not follow the district courts).

const API = "https://api.govinfo.gov";
const COLLECTION_URL = "https://www.govinfo.gov/app/collection/uscourts";
const KEY_ENV = "API_DATA_GOV_KEY";
const NATURES_OF_SUIT: { code: string; name: string }[] = [
  { code: "463", name: "Habeas Corpus - Alien Detainee" },
  { code: "462", name: "Naturalization Application" },
  { code: "465", name: "Other Immigration Actions" },
];
const PAGE_SIZE = 100;
const DAILY_MARGIN_DAYS = 2;
/** Daily: pages read per code at most (a GovInfo-wide reprocessing would list everything as changed). */
const DAILY_MAX_PAGES = 20;

type Cursor = { codes: string[]; next: string | null; endDate: string; lastDate: string | null };

function isCursor(value: unknown): value is Cursor {
  const c = value as Cursor;
  return (
    Boolean(c) &&
    Array.isArray(c.codes) &&
    c.codes.every((s) => typeof s === "string") &&
    (c.next === null || typeof c.next === "string") &&
    isoDateOrNull(c.endDate) !== null &&
    (c.lastDate === null || isoDateOrNull(c.lastDate) !== null)
  );
}

function apiHeaders(ctx: LibraryAdapterContext): Record<string, string> {
  const key = ctx.env(KEY_ENV);
  if (!key) throw new Error(`${KEY_ENV} is not set.`);
  return { "X-Api-Key": key };
}

async function readPackagePage(ctx: LibraryAdapterContext, url: string) {
  const { data } = await ctx.http.getJson(url, { headers: apiHeaders(ctx) });
  const page = parseGovinfoPackageList(data);
  if (!page) throw new LibraryLayoutError(url.replace(/[?&]api_key=[^&]*/i, ""), "not a GovInfo package list (no packages array)");
  return page;
}

/** Every opinion of these cases, as refs (the nature of suit confirmed from each case's record). */
async function refsForPackages(ctx: LibraryAdapterContext, packages: GovinfoPackageEntry[], code: string): Promise<DocumentRef[]> {
  const refs: DocumentRef[] = [];
  for (const p of packages) {
    const read = await readPackageMods(ctx, p.packageId);
    if (!read) continue;
    const nos = NATURES_OF_SUIT.find((n) => n.code === read.case.natureSuitCode);
    if (!nos) {
      ctx.note(`${p.packageId}: listed under nature of suit ${code} but its record says ${read.case.natureSuitCode ?? "none"}; left out.`);
      continue;
    }
    refs.push(...granuleRefs(read.case, read.modsUrl, [`nature of suit ${nos.code} ${nos.name}`], false, (m) => ctx.note(m)));
  }
  return refs;
}

function firstPageUrl(code: string, endDate: string): string {
  return `${API}/published/1900-01-01/${endDate}?collection=USCOURTS&natureSuitCode=${code}&pageSize=${PAGE_SIZE}&offsetMark=*`;
}

export const govinfoUscourtsDistrictAdapter: LibrarySourceAdapter = {
  code: "govinfo_uscourts_district_immigration",
  group: "district-courts",
  name: "District court immigration decisions (GovInfo)",
  description:
    "Orders and opinions of the federal district courts in immigration detention habeas, naturalization and other immigration suits (mandamus, APA), found on GovInfo's United States Courts Opinions collection by the case's nature of suit, each from its official PDF.",
  coverage:
    "Every opinion GovInfo holds in district court cases with nature of suit 463 (habeas corpus, alien detainee), 462 (naturalization) or 465 (other immigration actions), for the district courts that send GovInfo their opinions, from about 2004. Suits coded otherwise are not included.",
  cadence: "Daily",
  officialUrl: COLLECTION_URL,
  hosts: ["api.govinfo.gov", GOVINFO_HOST],
  license: "public_domain",
  requiredEnv: [KEY_ENV],
  staleAfterHours: 48,
  recheckAfterDays: 90,

  async listUpdates(ctx, since) {
    const from = new Date((since ?? ctx.now).getTime() - DAILY_MARGIN_DAYS * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const refs: DocumentRef[] = [];
    for (const nos of NATURES_OF_SUIT) {
      let url: string | null = `${API}/collections/USCOURTS/${from}?natureSuitCode=${nos.code}&pageSize=${PAGE_SIZE}&offsetMark=*`;
      for (let pages = 0; url && pages < DAILY_MAX_PAGES; pages++) {
        const page = await readPackagePage(ctx, url);
        refs.push(...(await refsForPackages(ctx, page.packages, nos.code)));
        url = page.nextPage;
        if (url && pages + 1 === DAILY_MAX_PAGES) ctx.note(`Nature of suit ${nos.code}: more than ${DAILY_MAX_PAGES * PAGE_SIZE} changed cases; the rest waits for backfill.`);
      }
    }
    return { refs };
  },

  async backfill(ctx, cursor): Promise<BackfillChunk> {
    const today = ctx.now.toISOString().slice(0, 10);
    const state: Cursor = isCursor(cursor) ? cursor : { codes: NATURES_OF_SUIT.map((n) => n.code), next: null, endDate: today, lastDate: null };
    const code = state.codes[0];
    if (code === undefined) return { refs: [], nextCursor: null, progress: "every nature of suit is done" };
    let url = state.next ?? firstPageUrl(code, state.endDate);
    let page;
    try {
      page = await readPackagePage(ctx, url);
    } catch (err) {
      // The API's deep-paging cursor is no longer accepted (a stale cursor):
      // start this code again from the last date reached.
      if (!state.next || (err as { code?: unknown }).code !== "http_400") throw err;
      const endDate = state.lastDate ?? state.endDate;
      ctx.note(`The saved GovInfo page for nature of suit ${code} was refused; the walk restarts at ${endDate}.`);
      url = firstPageUrl(code, endDate);
      page = await readPackagePage(ctx, url);
    }
    const refs = await refsForPackages(ctx, page.packages, code);
    const dates = page.packages.map((p) => p.dateIssued).filter((d): d is string => Boolean(d)).sort();
    const lastDate = dates[0] ?? state.lastDate;
    const rest = state.codes.slice(1);
    const nextCursor: Cursor | null = page.nextPage
      ? { codes: state.codes, next: page.nextPage, endDate: state.endDate, lastDate }
      : rest.length
        ? { codes: rest, next: null, endDate: state.endDate, lastDate: null }
        : null;
    return {
      refs,
      nextCursor,
      progress: `nature of suit ${code}: ${page.packages.length} case(s) issued ${dates[0] ?? "?"} to ${dates[dates.length - 1] ?? "?"}${page.count !== null ? ` (${page.count} in all)` : ""}, ${refs.length} opinion(s); ${rest.length} more code(s) after this one`,
    };
  },

  fetchDocument(ctx, ref) {
    return fetchGranule(ctx, ref, "district");
  },
};
