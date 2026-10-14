import "server-only";
import type { PassimProblemSource } from "@/db/schema";
import { describeErrorForLog } from "@/lib/errors/safe-error";
import { readPassimConfig, type PassimConfig } from "@/services/passim/config";
import { PassimCallError, withPassimClient, type PassimCall } from "@/services/passim/mcp-client";
import type { CollectResult } from "./collectors";
import { diffSourceItems, identityHashFor, listingHash } from "./diff";
import { libraryStatusFromCorpusInfo, parsePassimUpdatesPage, problemSourcesFromDetail } from "./parse/passim";
import { PASSIM_SOURCE } from "./sources";
import {
  loadKnownItems,
  loadSourceState,
  recordPassimLibraryStatus,
  recordSourceCheck,
  type RunTotals,
} from "./store";
import type { ParsedItem } from "./types";

// Passim AI in the daily legal-update check, only when the deployment has it
// configured (PASSIM_MCP_URL, PASSIM_MCP_TOKEN). One MCP session, two parts,
// each recorded on its own so one failing never hides the other:
//
// 1. Its update feed (get_regulatory_updates) as an additional source,
//    PASSIM_SOURCE: items are stored like any other source's, with the
//    official link and the text Passim returned, and go through the same
//    summary step. A new item another source already stored (same official
//    link or citation) is stored as a duplicate. The first successful check
//    records what is listed as the baseline, like every source.
// 2. The library status (get_corpus_info): the newest decision date,
//    reference sources by freshness grade, and every source Passim reports as
//    failed or stale, shown on /updates as "Library status".
//
// The requests carry no client data.

const DAY_MS = 24 * 60 * 60 * 1000;
/** The first check looks this far back, and records what it finds as the baseline. */
const FIRST_CHECK_DAYS = 30;
/** Later checks look back to two days before the last success, at most this far. */
const MAX_LOOKBACK_DAYS = 45;
const PAGE_LIMIT = 20;
const MAX_PAGES = 15;
/** get_corpus_info detail pages read per section for failed or stale sources. */
const DETAIL_SECTIONS = ["reference_sources", "statutes"] as const;
const DETAIL_PAGE_LIMIT = 100;
const MAX_DETAIL_PAGES = 3;

function passimErrorText(err: unknown): string {
  if (err instanceof PassimCallError) return err.message;
  if (err instanceof Error) return `Unexpected error: ${err.message}`.slice(0, 500);
  return "Unexpected error.";
}

async function checkUpdateFeed(params: {
  call: PassimCall;
  config: PassimConfig;
  runId: string;
  now: Date;
  startedAt: Date;
  totals: RunTotals;
}): Promise<void> {
  const { call, config, runId, now, startedAt, totals } = params;
  const state = await loadSourceState(PASSIM_SOURCE.key);
  const days = state.lastSuccessAt
    ? Math.min(MAX_LOOKBACK_DAYS, Math.max(2, Math.ceil((now.getTime() - state.lastSuccessAt.getTime()) / DAY_MS) + 2))
    : FIRST_CHECK_DAYS;

  const items: ParsedItem[] = [];
  const notes: string[] = [];
  let rowsSeen = 0;
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = await call(
      "get_regulatory_updates",
      cursor ? { cursor } : { days, limit: PAGE_LIMIT, category: "legal_update" }
    );
    const parsed = parsePassimUpdatesPage(payload, { readerHosts: config.readerHosts, documentHosts: PASSIM_SOURCE.documentHosts });
    if (!parsed.recognized) {
      throw new PassimCallError("Passim's update feed came back in a form the monitor does not read, so nothing from it was used.");
    }
    items.push(...parsed.items);
    notes.push(...parsed.notes);
    rowsSeen += parsed.rowsSeen;
    cursor = parsed.nextCursor;
    if (!cursor) break;
  }
  if (cursor) {
    notes.push(`Passim listed more than ${MAX_PAGES * PAGE_LIMIT} updates in the last ${days} days; the rest were not read in this check.`);
  }

  const collected: CollectResult = {
    items,
    rowsSeen,
    indexUrls: [],
    indexContentHash: listingHash(items.map((i) => `${i.externalId} ${i.title} ${i.officialUrl}`).join("\n")),
    notes: [`Looked back ${days} day(s).`, ...notes],
  };
  const diff = diffSourceItems({
    current: items,
    known: await loadKnownItems(PASSIM_SOURCE.key),
    baselineEstablished: state.baselineEstablished,
    // Passim may regenerate an item's snippet; only a change to its title, citation, link or date is a revision.
    hashFor: identityHashFor,
  });
  const counts = await recordSourceCheck({
    runId,
    source: PASSIM_SOURCE.key,
    startedAt,
    status: state.baselineEstablished ? "ok" : "baseline",
    collected,
    diff,
    notes: state.baselineEstablished
      ? []
      : ["First successful check: everything listed was recorded as already published (the baseline), not as new."],
    dedupeByLinkOrCitation: true,
  });
  totals.sourcesChecked++;
  totals.baselined += counts.baselined;
  totals.newItems += counts.newItems;
  totals.revisedItems += counts.revisedItems;
  totals.duplicates += counts.duplicates;
  console.log(
    `[legal-updates] ${PASSIM_SOURCE.key}: ${items.length} listed, ${counts.newItems} new, ${counts.duplicates} already listed by an official source, ${counts.baselined} baseline`
  );
}

async function checkLibraryStatus(call: PassimCall, runId: string): Promise<void> {
  const summary = await call("get_corpus_info", {});
  const problems: PassimProblemSource[] = [];
  let detailError: string | null = null;
  try {
    for (const section of DETAIL_SECTIONS) {
      let offset = 0;
      for (let page = 0; page < MAX_DETAIL_PAGES; page++) {
        const detail = await call("get_corpus_info", { section, view: "detail", limit: DETAIL_PAGE_LIMIT, offset });
        const { problems: found, nextOffset } = problemSourcesFromDetail(detail, section);
        problems.push(...found);
        if (nextOffset === null || nextOffset <= offset) break;
        offset = nextOffset;
      }
    }
  } catch (err) {
    // The summary alone still says how current the library is; the per-source list is incomplete.
    detailError = `The per-source freshness detail could not be read: ${passimErrorText(err)}`;
  }
  const status = libraryStatusFromCorpusInfo(summary, problems);
  await recordPassimLibraryStatus({
    runId,
    status: detailError ? "warning" : status.status,
    latestDecisionDate: status.latestDecisionDate,
    referenceFreshnessGrades: status.referenceFreshnessGrades,
    problemSources: status.problemSources,
    summary: status.summary,
    errorMessage: detailError,
  });
  console.log(
    `[legal-updates] Passim library status: ${detailError ? "warning" : status.status}, latest decision ${status.latestDecisionDate ?? "not stated"}, ${problems.length} failed or stale source(s)`
  );
}

/**
 * Passim's part of one legal-update check. Does nothing when Passim is not
 * configured. Never throws: each failure is recorded (the feed as a failed
 * source check, the library status as a failed status row) and the run goes
 * on.
 */
export async function checkPassim(runId: string, now: Date, totals: RunTotals): Promise<void> {
  const config = readPassimConfig();
  if (!config) return;
  const startedAt = new Date();
  let feedRecorded = false;
  let statusRecorded = false;

  const failFeed = async (message: string) => {
    totals.sourcesFailed++;
    feedRecorded = true;
    await recordSourceCheck({ runId, source: PASSIM_SOURCE.key, startedAt, status: "failed", errorMessage: message }).catch((err) =>
      console.error(`[legal-updates] could not record the failed check of ${PASSIM_SOURCE.key}: ${describeErrorForLog(err)}`)
    );
  };
  const failStatus = async (message: string) => {
    statusRecorded = true;
    await recordPassimLibraryStatus({ runId, status: "failed", errorMessage: message }).catch((err) =>
      console.error(`[legal-updates] could not record the failed Passim library status check: ${describeErrorForLog(err)}`)
    );
  };

  try {
    await withPassimClient(config, async (call) => {
      try {
        await checkUpdateFeed({ call, config, runId, now, startedAt, totals });
        feedRecorded = true;
      } catch (err) {
        console.warn(`[legal-updates] ${PASSIM_SOURCE.key} failed: ${describeErrorForLog(err)}`);
        await failFeed(passimErrorText(err));
      }
      try {
        await checkLibraryStatus(call, runId);
        statusRecorded = true;
      } catch (err) {
        console.warn(`[legal-updates] Passim library status failed: ${describeErrorForLog(err)}`);
        await failStatus(passimErrorText(err));
      }
    });
  } catch (err) {
    // The session itself failed (connection refused, token rejected): both parts are recorded as failed.
    const message = passimErrorText(err);
    console.warn(`[legal-updates] Passim session failed: ${describeErrorForLog(err)}`);
    if (!feedRecorded) await failFeed(message);
    if (!statusRecorded) await failStatus(message);
  }
}
