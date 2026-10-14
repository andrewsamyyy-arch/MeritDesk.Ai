import type { ReactNode } from "react";
import {
  classifyCitedAuthorities,
  classifyCitedUrls,
  isPassimReaderUrl,
  readVerificationLog,
  summarizePassimRetrieval,
  summarizeRetrievedSources,
  type AuthorityValidity,
  type CitedUrlStatus,
  type RetrievedAuthority,
  type VerificationLogEntry,
} from "@/services/skill-runner/verification-log";
import { Badge, Muted, Section, type Tone } from "./primitives";

// Shown under every run whose report cites a URL or whose tools touched the
// web or Passim: the run's verification log is written by the app as the
// tools run, so it is the record of what was really retrieved, independent
// of what the report says. Rendered by SkillRunPanel for any skill; no skill
// opts in. Passim's own reader links are never rendered as links: the log
// keeps only the official URLs Passim returned, and a reader link the report
// itself contains is shown as text and marked.

const citedLabel: Record<CitedUrlStatus, { label: string; tone: Tone }> = {
  fetched: { label: "retrieved in this run", tone: "green" },
  search_result_only: { label: "search result only", tone: "amber" },
  not_retrieved: { label: "not retrieved in this run", tone: "red" },
  reader_link: { label: "Passim reader link, not an official source", tone: "red" },
};

/**
 * Passim's treatment statuses. Never green: Passim's own rule is that
 * treatment history is not clearance and no warning is not good law.
 */
function validityTone(status: string): Tone {
  if (/^(negative|overruled|vacated)$/i.test(status)) return "red";
  if (/^(caution|superseded)/i.test(status)) return "amber";
  return "neutral";
}

function ValidityBadge({ validity }: { validity: AuthorityValidity | null }) {
  if (!validity) return <Badge label="treatment not checked in this run" tone="neutral" />;
  return (
    <span title={validity.meaning ?? undefined}>
      <Badge
        label={`${validity.checked ? "check_validity" : "status on lookup, not checked"}: ${validity.status}`}
        tone={validityTone(validity.status)}
      />
    </span>
  );
}

const sourceLabel: Record<string, string> = {
  fetch_uscis_page: "government page",
  web_fetch: "web page",
  web_search: "search result",
};

/** A link only for http(s) and never to Passim's reader; anything else (the log holds web content) is shown as text. */
function SourceLink({ url, children }: { url: string; children?: ReactNode }) {
  if (!/^https?:\/\//i.test(url) || isPassimReaderUrl(url)) return <span className="break-all">{children ?? url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline">
      {children ?? url}
    </a>
  );
}

function day(iso: string): string {
  return iso.slice(0, 10);
}

function EntryLine({ entry }: { entry: VerificationLogEntry }) {
  return (
    <li>
      <SourceLink url={entry.url}>{entry.title || entry.url}</SourceLink>{" "}
      <Muted>
        ({sourceLabel[entry.source ?? "fetch_uscis_page"]}, {day(entry.fetchedAt)}
        {entry.pageAge ? `, dated ${entry.pageAge}` : ""}
        {entry.requestedUrl ? `, redirected from ${entry.requestedUrl}` : ""})
      </Muted>
    </li>
  );
}

function AuthorityLine({ authority }: { authority: RetrievedAuthority }) {
  const name = [authority.title, authority.citation].filter(Boolean).join(", ") || `Passim document ${authority.documentId}`;
  return (
    <li className="flex flex-wrap items-start gap-2">
      <Badge label={authority.retrieved ? "retrieved" : "search result only"} tone={authority.retrieved ? "green" : "amber"} />
      <ValidityBadge validity={authority.validity} />
      {authority.nonPrecedential && <Badge label="non-precedential" tone="amber" />}
      {authority.url ? (
        <SourceLink url={authority.url}>{name}</SourceLink>
      ) : (
        <span>
          {name} <Muted>(no verified external source URL)</Muted>
        </span>
      )}
    </li>
  );
}

export function RetrievedSources({ verificationLog, output }: { verificationLog: unknown; output: unknown }) {
  const log = readVerificationLog(verificationLog);
  const cited = output ? classifyCitedUrls(output, log) : [];
  if (log.length === 0 && cited.length === 0) return null;
  const { fetched, searchResults, failed } = summarizeRetrievedSources(log);
  const passim = summarizePassimRetrieval(log);
  const citedAuthorities = output && passim.calls > 0 ? classifyCitedAuthorities(output, log) : [];

  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-black/10 pt-3 text-sm dark:border-white/10">
      {cited.length > 0 && (
        <Section title="URLs cited in this report">
          <p className="mb-1 text-xs text-black/60 dark:text-white/60">
            Checked against what this run actually opened. A URL not retrieved in this run was cited from the case
            file or from memory; open it and confirm it before relying on it.
          </p>
          <ul className="flex flex-col gap-1">
            {cited.map(({ url, status, validity }) => (
              <li key={url} className="flex flex-wrap items-start gap-2">
                <Badge label={citedLabel[status].label} tone={citedLabel[status].tone} />
                {validity && <ValidityBadge validity={validity} />}
                <SourceLink url={url} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {citedAuthorities.length > 0 && (
        <Section title="Citations in this report, checked against Passim">
          <p className="mb-1 text-xs text-black/60 dark:text-white/60">
            Each citation the report gives, matched against the authorities Passim returned in this run. One not
            retrieved through Passim came from the case file, an earlier report, the web or memory; confirm it before
            relying on it. A treatment status is Passim&apos;s, as returned: it is not a finding that the authority is
            good law.
          </p>
          <ul className="flex flex-col gap-1">
            {citedAuthorities.map(({ citation, authority }) => (
              <li key={citation} className="flex flex-wrap items-start gap-2">
                {authority ? (
                  <>
                    <Badge
                      label={authority.retrieved ? "retrieved through Passim" : "Passim search result only"}
                      tone={authority.retrieved ? "green" : "amber"}
                    />
                    <ValidityBadge validity={authority.validity} />
                  </>
                ) : (
                  <Badge label="not retrieved through Passim in this run" tone="red" />
                )}
                <span>{citation}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {passim.authorities.length > 0 && (
        <Section title={`Authorities retrieved through Passim (${passim.authorities.length})`}>
          <p className="mb-1 text-xs text-black/60 dark:text-white/60">
            From {passim.calls} Passim request{passim.calls === 1 ? "" : "s"} in this run, recorded by the app as they
            ran. Links go to the official source Passim returned.
          </p>
          <ul className="flex flex-col gap-1">
            {passim.authorities.map((authority, i) => (
              <AuthorityLine key={`${authority.documentId ?? authority.url ?? authority.citation}-${i}`} authority={authority} />
            ))}
          </ul>
        </Section>
      )}

      {(passim.failedCalls.length > 0 || passim.discardedCalls > 0) && (
        <details>
          <summary className="cursor-pointer font-medium">
            Passim requests that failed or were discarded ({passim.failedCalls.length + passim.discardedCalls})
          </summary>
          <ul className="mt-1 flex list-inside list-disc flex-col gap-1">
            {passim.failedCalls.map((entry, i) => (
              <li key={i}>
                <span>
                  {entry.passimTool ?? "Passim"} &quot;{entry.query ?? ""}&quot;
                </span>{" "}
                <Muted>({String(entry.status).replace(/_/g, " ")})</Muted>
              </li>
            ))}
            {passim.discardedCalls > 0 && (
              <li>
                <Muted>
                  {passim.discardedCalls} request{passim.discardedCalls === 1 ? "" : "s"} made in turns the runner discarded
                  (cut off at the output limit or past the context window); their results did not reach the report.
                </Muted>
              </li>
            )}
          </ul>
        </details>
      )}

      {fetched.length > 0 && (
        <Section title={`Pages retrieved in this run (${fetched.length})`}>
          <ul className="flex list-inside list-disc flex-col gap-1">
            {fetched.map((entry) => (
              <EntryLine key={`${entry.url}-${entry.fetchedAt}`} entry={entry} />
            ))}
          </ul>
        </Section>
      )}

      {searchResults.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">
            Search results seen but not opened ({searchResults.length})
          </summary>
          <ul className="mt-1 flex list-inside list-disc flex-col gap-1">
            {searchResults.map((entry) => (
              <EntryLine key={`${entry.url}-${entry.fetchedAt}`} entry={entry} />
            ))}
          </ul>
        </details>
      )}

      {failed.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">Retrievals that failed ({failed.length})</summary>
          <ul className="mt-1 flex list-inside list-disc flex-col gap-1">
            {failed.map((entry, i) => (
              <li key={i}>
                {entry.url ? <SourceLink url={entry.url} /> : <span>search &quot;{entry.query ?? ""}&quot;</span>}{" "}
                <Muted>({String(entry.status).replace(/_/g, " ")})</Muted>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
