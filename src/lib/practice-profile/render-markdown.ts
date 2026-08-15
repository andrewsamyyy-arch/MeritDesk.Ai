import type { PracticeProfile } from "./schema";

const CASE_TYPE_LABELS: Record<string, string> = {
  asylum_affirmative: "Asylum (affirmative)",
  asylum_defensive: "Asylum (defensive)",
  withholding_cat: "Withholding of Removal / CAT",
  cancellation: "Cancellation of Removal",
  vawa: "VAWA",
  i130: "I-130 Family Petition",
  i90: "I-90 Green Card Renewal",
};

function label(caseType: string): string {
  return CASE_TYPE_LABELS[caseType] ?? caseType;
}

/**
 * Renders a PracticeProfile into the Markdown form injected verbatim into a
 * skill's system prompt (the app's equivalent of PRACTICE_PROFILE.md). Keep
 * section order and headings stable — skill content (e.g. `packet-review`,
 * `claim-evaluation`) instructs the model to read specific named sections
 * ("risk posture", "evidence & element standards", "escalation rules") from
 * this document.
 */
export function renderPracticeProfileMarkdown(profile: PracticeProfile): string {
  const lines: string[] = [];

  lines.push(`# Practice Profile — ${profile.firm.name}`);
  lines.push("");
  lines.push(`*Practice setting:* ${profile.firm.practiceSetting}`);
  lines.push(
    `*Primary court(s):* ${profile.firm.primaryCourts.length ? profile.firm.primaryCourts.join(", ") : "[PLACEHOLDER]"}`
  );
  if (profile.firm.primaryAsylumOffice) {
    lines.push(`*Primary asylum office:* ${profile.firm.primaryAsylumOffice}`);
  }
  lines.push(`*Caseload mix:* ${profile.firm.caseloadMix}`);
  lines.push("");
  lines.push(profile.firm.description);
  lines.push("");

  lines.push("## Who's using this");
  lines.push(`- Role: ${profile.usage.role}`);
  if (profile.usage.supervisingAttorney) {
    lines.push(`- Supervising attorney: ${profile.usage.supervisingAttorney}`);
  }
  lines.push(
    "- Reminder: this platform produces work product for a supervising attorney or accredited representative — it does not advise clients or decide strategy."
  );
  lines.push("");

  lines.push("## Risk posture");
  lines.push("| Case type | Posture | Notes |");
  lines.push("|---|---|---|");
  for (const rp of profile.riskPosture) {
    lines.push(`| ${label(rp.caseType)} | ${rp.posture} | ${rp.notes ?? ""} |`);
  }
  lines.push("");

  lines.push("## Evidence & element standards");
  lines.push(`- Nexus showing: ${profile.evidenceStandards.nexusShowing}`);
  lines.push(`- PSG conservativeness: ${profile.evidenceStandards.psgConservativeness}`);
  lines.push(`- Persecution threshold: ${profile.evidenceStandards.persecutionThreshold}`);
  lines.push(
    `- Country-conditions sources: ${profile.evidenceStandards.countryConditionsSources.join(", ") || "[PLACEHOLDER]"}`
  );
  lines.push(`- Country-conditions recency: last ${profile.evidenceStandards.countryConditionsRecencyYears} years`);
  lines.push(
    `- Expected corroboration set: ${profile.evidenceStandards.corroborationSet.join(", ") || "[PLACEHOLDER]"}`
  );
  lines.push(`- Credibility/consistency practice: ${profile.evidenceStandards.credibilityPractice}`);
  lines.push(`- One-year-bar handling: ${profile.evidenceStandards.oneYearBarHandling}`);
  lines.push("");

  lines.push("## House style");
  lines.push(`- Declaration tone: ${profile.houseStyle.declarationTone}`);
  lines.push(`- Brief tone: ${profile.houseStyle.briefTone}`);
  lines.push(`- Tabbing/exhibit convention: ${profile.houseStyle.tabbingConvention}`);
  lines.push(`- Index format: ${profile.houseStyle.indexFormat}`);
  lines.push(`- Heading style: ${profile.houseStyle.headingStyle}`);
  lines.push(`- Pagination: ${profile.houseStyle.pagination}`);
  if (profile.houseStyle.expertDeclarationTemplatePath) {
    lines.push(`- Expert declaration template: ${profile.houseStyle.expertDeclarationTemplatePath}`);
  }
  lines.push(`- Work-product header: "${profile.houseStyle.workProductHeader}"`);
  lines.push("");

  lines.push("## Escalation rules");
  for (const rule of profile.escalationRules) {
    lines.push(`- **${rule.decision}** — ${rule.whoDecides}${rule.alwaysEscalate ? " (always escalate)" : ""}`);
  }
  lines.push("");

  lines.push("## Case types in scope");
  for (const ct of profile.caseTypesInScope) {
    lines.push(`- ${label(ct.caseType)}: ${ct.status}`);
  }
  lines.push("");

  lines.push("## Matter workspaces");
  lines.push(`- Enabled: ${profile.matterWorkspaces.enabled}`);
  lines.push(`- Cross-matter context: ${profile.matterWorkspaces.crossMatterContext}`);
  lines.push("");

  if (profile.integrations.length > 0) {
    lines.push("## Integrations");
    lines.push("| Integration | Status | Fallback |");
    lines.push("|---|---|---|");
    for (const integ of profile.integrations) {
      lines.push(`| ${integ.name} | ${integ.status} | ${integ.fallback ?? ""} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
