import Link from "next/link";
import { getCurrentTenant } from "@/lib/tenant";
import { listMatters } from "@/lib/matters/service";
import { createMatterAction } from "./actions";

async function createMatterFromForm(formData: FormData) {
  "use server";
  await createMatterAction({
    caseType: String(formData.get("caseType") ?? ""),
    venue: String(formData.get("venue") ?? "") || undefined,
    circuit: String(formData.get("circuit") ?? "") || undefined,
    court: String(formData.get("court") ?? "") || undefined,
    ntaDate: String(formData.get("ntaDate") ?? "") || undefined,
    oneYearClockDate: String(formData.get("oneYearClockDate") ?? "") || undefined,
    nextHearingDate: String(formData.get("nextHearingDate") ?? "") || undefined,
  });
}

const inputClass =
  "rounded-md border border-black/15 bg-transparent px-3 py-1.5 text-sm dark:border-white/20";

const CASE_TYPES = [
  ["asylum_affirmative", "Asylum (affirmative)"],
  ["asylum_defensive", "Asylum (defensive)"],
  ["withholding_cat", "Withholding of Removal / CAT"],
  ["cancellation", "Cancellation of Removal"],
  ["vawa", "VAWA"],
  ["i130", "I-130 Family Petition"],
  ["i90", "I-90 Green Card Renewal"],
] as const;

export default async function MattersPage() {
  const { tenant } = await getCurrentTenant();
  const matterRows = await listMatters(tenant.id);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <h1 className="text-xl font-semibold">Matters</h1>

      <form
        action={createMatterFromForm}
        className="grid grid-cols-2 gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10"
      >
        <select name="caseType" required className={`${inputClass} col-span-2`}>
          <option value="">Select case type...</option>
          {CASE_TYPES.map(([value, lbl]) => (
            <option key={value} value={value}>
              {lbl}
            </option>
          ))}
        </select>
        <select name="venue" className={inputClass}>
          <option value="">Venue...</option>
          <option value="asylum_office">Asylum Office (affirmative)</option>
          <option value="eoir">EOIR (defensive)</option>
          <option value="uscis_service_center">USCIS Service Center</option>
        </select>
        <input name="circuit" placeholder="Circuit" className={inputClass} />
        <input name="court" placeholder="Court" className={inputClass} />
        <label className="flex flex-col gap-1 text-xs text-black/60 dark:text-white/60">
          NTA date
          <input name="ntaDate" type="date" className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-black/60 dark:text-white/60">
          One-year clock date
          <input name="oneYearClockDate" type="date" className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-black/60 dark:text-white/60">
          Next hearing date
          <input name="nextHearingDate" type="date" className={inputClass} />
        </label>
        <button
          type="submit"
          className="col-span-2 rounded-md bg-black px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-black"
        >
          Create matter
        </button>
      </form>

      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-black/10 text-left dark:border-white/10">
            <th className="py-2">Case type</th>
            <th>Status</th>
            <th>Venue</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {matterRows.map((m) => (
            <tr key={m.id} className="border-b border-black/5 dark:border-white/5">
              <td className="py-2">{m.caseType}</td>
              <td>{m.status}</td>
              <td>{m.venue ?? "—"}</td>
              <td>
                <Link href={`/matters/${m.id}`} className="text-blue-600 dark:text-blue-400">
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
