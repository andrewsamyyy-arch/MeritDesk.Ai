"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { PracticeProfile } from "@/lib/practice-profile/schema";
import { saveDraftAction, proposeDraftAction } from "../actions";

function csv(value: string[]): string {
  return value.join(", ");
}
function parseCsv(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const sectionClass = "flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10";
const labelClass = "text-sm font-medium";
const inputClass =
  "rounded-md border border-black/15 bg-transparent px-3 py-1.5 text-sm dark:border-white/20";

export function ProfileEditor({
  draftId,
  initialProfile,
}: {
  draftId: string;
  initialProfile: PracticeProfile;
}) {
  const [profile, setProfile] = useState<PracticeProfile>(initialProfile);
  const [isPending, startTransition] = useTransition();
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const router = useRouter();

  function handleSaveDraft() {
    startTransition(async () => {
      await saveDraftAction(draftId, profile);
      setSavedAt(new Date());
    });
  }

  function handlePropose() {
    startTransition(async () => {
      await saveDraftAction(draftId, profile);
      await proposeDraftAction(draftId);
      router.push("/practice-profile");
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <section className={sectionClass}>
        <h2 className="font-semibold">Who we are</h2>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Firm name</span>
          <input
            className={inputClass}
            value={profile.firm.name}
            onChange={(e) => setProfile({ ...profile, firm: { ...profile.firm, name: e.target.value } })}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Practice setting</span>
          <input
            className={inputClass}
            placeholder="solo practitioner, small firm, clinic..."
            value={profile.firm.practiceSetting}
            onChange={(e) =>
              setProfile({ ...profile, firm: { ...profile.firm, practiceSetting: e.target.value } })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Primary immigration court(s) (comma-separated)</span>
          <input
            className={inputClass}
            value={csv(profile.firm.primaryCourts)}
            onChange={(e) =>
              setProfile({ ...profile, firm: { ...profile.firm, primaryCourts: parseCsv(e.target.value) } })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Primary asylum office</span>
          <input
            className={inputClass}
            value={profile.firm.primaryAsylumOffice ?? ""}
            onChange={(e) =>
              setProfile({ ...profile, firm: { ...profile.firm, primaryAsylumOffice: e.target.value } })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Caseload mix</span>
          <input
            className={inputClass}
            placeholder="e.g. 70% defensive asylum, 20% affirmative, 10% cancellation"
            value={profile.firm.caseloadMix}
            onChange={(e) =>
              setProfile({ ...profile, firm: { ...profile.firm, caseloadMix: e.target.value } })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>What drives most of the work (one line)</span>
          <input
            className={inputClass}
            value={profile.firm.description}
            onChange={(e) =>
              setProfile({ ...profile, firm: { ...profile.firm, description: e.target.value } })
            }
          />
        </label>
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Who&apos;s using this</h2>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Role</span>
          <select
            className={inputClass}
            value={profile.usage.role}
            onChange={(e) =>
              setProfile({
                ...profile,
                usage: { ...profile.usage, role: e.target.value as PracticeProfile["usage"]["role"] },
              })
            }
          >
            <option value="attorney">Attorney</option>
            <option value="accredited_representative">Accredited representative</option>
            <option value="paralegal">Paralegal</option>
            <option value="legal_assistant">Legal assistant</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Supervising attorney</span>
          <input
            className={inputClass}
            value={profile.usage.supervisingAttorney ?? ""}
            onChange={(e) =>
              setProfile({ ...profile, usage: { ...profile.usage, supervisingAttorney: e.target.value } })
            }
          />
        </label>
        <p className="text-xs text-black/60 dark:text-white/60">
          Reminder: this platform produces work product for a supervising attorney or accredited
          representative — it does not advise clients or decide strategy.
        </p>
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Risk posture</h2>
        <p className="text-xs text-black/60 dark:text-white/60">
          Changes how borderline elements are scored in claim-evaluation.
        </p>
        {profile.riskPosture.map((rp, i) => (
          <div key={rp.caseType} className="grid grid-cols-[1fr_140px_2fr] gap-2 items-center">
            <span className="text-sm">{rp.caseType}</span>
            <select
              className={inputClass}
              value={rp.posture}
              onChange={(e) => {
                const next = [...profile.riskPosture];
                next[i] = { ...rp, posture: e.target.value as PracticeProfile["riskPosture"][number]["posture"] };
                setProfile({ ...profile, riskPosture: next });
              }}
            >
              <option value="aggressive">Aggressive</option>
              <option value="standard">Standard</option>
              <option value="conservative">Conservative</option>
            </select>
            <input
              className={inputClass}
              placeholder="notes"
              value={rp.notes ?? ""}
              onChange={(e) => {
                const next = [...profile.riskPosture];
                next[i] = { ...rp, notes: e.target.value };
                setProfile({ ...profile, riskPosture: next });
              }}
            />
          </div>
        ))}
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Evidence & element standards</h2>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Nexus showing</span>
          <input
            className={inputClass}
            value={profile.evidenceStandards.nexusShowing}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: { ...profile.evidenceStandards, nexusShowing: e.target.value },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>PSG conservativeness</span>
          <select
            className={inputClass}
            value={profile.evidenceStandards.psgConservativeness}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: {
                  ...profile.evidenceStandards,
                  psgConservativeness: e.target.value as "standard" | "conservative",
                },
              })
            }
          >
            <option value="standard">Standard</option>
            <option value="conservative">Conservative</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Persecution threshold</span>
          <input
            className={inputClass}
            value={profile.evidenceStandards.persecutionThreshold}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: { ...profile.evidenceStandards, persecutionThreshold: e.target.value },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Country-conditions sources (comma-separated)</span>
          <input
            className={inputClass}
            value={csv(profile.evidenceStandards.countryConditionsSources)}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: {
                  ...profile.evidenceStandards,
                  countryConditionsSources: parseCsv(e.target.value),
                },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Country-conditions recency (years)</span>
          <input
            type="number"
            className={inputClass}
            value={profile.evidenceStandards.countryConditionsRecencyYears}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: {
                  ...profile.evidenceStandards,
                  countryConditionsRecencyYears: Number(e.target.value) || 1,
                },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Expected corroboration set (comma-separated)</span>
          <input
            className={inputClass}
            value={csv(profile.evidenceStandards.corroborationSet)}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: { ...profile.evidenceStandards, corroborationSet: parseCsv(e.target.value) },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Credibility/consistency practice</span>
          <input
            className={inputClass}
            value={profile.evidenceStandards.credibilityPractice}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: { ...profile.evidenceStandards, credibilityPractice: e.target.value },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>One-year-bar handling</span>
          <input
            className={inputClass}
            value={profile.evidenceStandards.oneYearBarHandling}
            onChange={(e) =>
              setProfile({
                ...profile,
                evidenceStandards: { ...profile.evidenceStandards, oneYearBarHandling: e.target.value },
              })
            }
          />
        </label>
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">House style</h2>
        {(
          [
            ["declarationTone", "Declaration tone"],
            ["briefTone", "Brief tone"],
            ["tabbingConvention", "Tabbing/exhibit convention"],
            ["indexFormat", "Index format"],
            ["headingStyle", "Heading style"],
            ["pagination", "Pagination"],
            ["workProductHeader", "Work-product header"],
          ] as const
        ).map(([key, lbl]) => (
          <label key={key} className="flex flex-col gap-1">
            <span className={labelClass}>{lbl}</span>
            <input
              className={inputClass}
              value={profile.houseStyle[key]}
              onChange={(e) =>
                setProfile({ ...profile, houseStyle: { ...profile.houseStyle, [key]: e.target.value } })
              }
            />
          </label>
        ))}
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Escalation rules</h2>
        {profile.escalationRules.map((rule, i) => (
          <div key={rule.decision} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
            <span className="text-sm">{rule.decision}</span>
            <input
              className={inputClass}
              value={rule.whoDecides}
              onChange={(e) => {
                const next = [...profile.escalationRules];
                next[i] = { ...rule, whoDecides: e.target.value };
                setProfile({ ...profile, escalationRules: next });
              }}
            />
            <label className="flex items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={rule.alwaysEscalate}
                onChange={(e) => {
                  const next = [...profile.escalationRules];
                  next[i] = { ...rule, alwaysEscalate: e.target.checked };
                  setProfile({ ...profile, escalationRules: next });
                }}
              />
              always
            </label>
          </div>
        ))}
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Case types in scope</h2>
        {profile.caseTypesInScope.map((ct, i) => (
          <div key={ct.caseType} className="grid grid-cols-[1fr_160px] gap-2 items-center">
            <span className="text-sm">{ct.caseType}</span>
            <select
              className={inputClass}
              value={ct.status}
              onChange={(e) => {
                const next = [...profile.caseTypesInScope];
                next[i] = {
                  ...ct,
                  status: e.target.value as PracticeProfile["caseTypesInScope"][number]["status"],
                };
                setProfile({ ...profile, caseTypesInScope: next });
              }}
            >
              <option value="active">Active</option>
              <option value="planned">Planned</option>
              <option value="not_offered">Not offered</option>
            </select>
          </div>
        ))}
      </section>

      <section className={sectionClass}>
        <h2 className="font-semibold">Matter workspaces</h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={profile.matterWorkspaces.enabled}
            onChange={(e) =>
              setProfile({
                ...profile,
                matterWorkspaces: { ...profile.matterWorkspaces, enabled: e.target.checked },
              })
            }
          />
          Enabled (multi-client firms)
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={profile.matterWorkspaces.crossMatterContext}
            onChange={(e) =>
              setProfile({
                ...profile,
                matterWorkspaces: { ...profile.matterWorkspaces, crossMatterContext: e.target.checked },
              })
            }
          />
          Allow cross-matter context
        </label>
      </section>

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={isPending}
          onClick={handleSaveDraft}
          className="rounded-md border border-black/15 px-4 py-2 text-sm font-medium dark:border-white/20 disabled:opacity-50"
        >
          Save draft
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={handlePropose}
          className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-black disabled:opacity-50"
        >
          Propose for confirmation
        </button>
        {savedAt && (
          <span className="text-xs text-black/50 dark:text-white/50">
            Saved {savedAt.toLocaleTimeString()}
          </span>
        )}
      </div>
    </div>
  );
}
