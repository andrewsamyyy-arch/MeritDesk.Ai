// The case types a matter can be created with. Shared by the matter create
// form and by skill modules' applicableCaseTypes (src/services/skill-runner/
// skills/), so both stay on one vocabulary. Client-safe: no server imports.
export const MATTER_CASE_TYPES = [
  ["asylum_affirmative", "Asylum (affirmative)"],
  ["asylum_defensive", "Asylum (defensive)"],
  ["withholding_cat", "Withholding of Removal / CAT"],
  ["cancellation", "Cancellation of Removal"],
  ["vawa", "VAWA"],
  ["i130", "I-130 Family Petition"],
  ["i90", "I-90 Green Card Renewal"],
] as const;

export type MatterCaseType = (typeof MATTER_CASE_TYPES)[number][0];
