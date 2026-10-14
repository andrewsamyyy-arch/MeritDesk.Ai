// The Passim AI tools the app lets a model or the monitor call, by the names
// Passim's MCP server exposes. All of them are read-only (they search and
// read Passim's library); the skill runner's MCP toolset enables exactly
// these and nothing else Passim may add later (allowlist mode in
// src/services/skill-runner/passim.ts). Pure data, no imports: skill modules
// name tools from this list (as a type) and must stay client-safe.

export const PASSIM_READ_ONLY_TOOLS = [
  "search",
  "search_cases",
  "get_case_by_citation",
  "check_validity",
  "get_citations",
  "get_document",
  "get_passages",
  "search_passages",
  "fetch",
  "get_statute_by_citation",
  "search_statutes",
  "get_statute",
  "find_in_statute",
  "get_reference_by_citation",
  "search_references",
  "get_reference",
  "find_in_reference",
  "search_country_conditions",
  "get_regulatory_updates",
  "get_visa_bulletin",
  "lookup_uscis_form",
  "lookup_criminal_code",
  "get_criminal_code_provision",
  "get_provision_case_law",
  "search_unpublished_cases",
  "search_district_court_decisions",
  "get_district_court_decision",
  "list_district_court_decision_families",
  "get_most_cited",
  "get_more_results",
  "get_corpus_info",
  "get_research_playbook",
  "search_eoir_judges",
  "get_eoir_profile",
  "query_eoir_stats",
] as const;

export type PassimToolName = (typeof PASSIM_READ_ONLY_TOOLS)[number];

export function isPassimToolName(value: unknown): value is PassimToolName {
  return typeof value === "string" && (PASSIM_READ_ONLY_TOOLS as readonly string[]).includes(value);
}

/**
 * Tools whose results are search hits (a title, a citation, a snippet), as
 * opposed to an authority looked up and read. The run's verification log
 * shows an authority found only through these as a search result, not as
 * retrieved, the way it treats web_search against web_fetch.
 */
export const PASSIM_SEARCH_TOOLS: readonly PassimToolName[] = [
  "search",
  "search_cases",
  "search_passages",
  "search_statutes",
  "search_references",
  "search_country_conditions",
  "search_unpublished_cases",
  "search_district_court_decisions",
  "list_district_court_decision_families",
  "get_most_cited",
  "get_more_results",
  "get_citations",
  "get_regulatory_updates",
  "search_eoir_judges",
];

