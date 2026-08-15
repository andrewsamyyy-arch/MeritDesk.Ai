import { notFound } from "next/navigation";
import { getCurrentTenant } from "@/lib/tenant";
import { getMatter, listMatterParties, listClients } from "@/lib/matters/service";
import { listDocuments } from "@/lib/documents/service";
import { listSkillRuns } from "@/lib/skill-runs/service";
import { matterPartyRoleEnum } from "@/db/schema";
import { addMatterPartyAction } from "../actions";
import { DocumentUploader } from "./DocumentUploader";
import { SkillRunPanel } from "./SkillRunPanel";

async function addPartyFromForm(formData: FormData) {
  "use server";
  const matterId = String(formData.get("matterId"));
  const clientId = String(formData.get("clientId"));
  const role = String(formData.get("role")) as (typeof matterPartyRoleEnum.enumValues)[number];
  if (!clientId || !role) return;
  await addMatterPartyAction(matterId, clientId, role);
}

const inputClass =
  "rounded-md border border-black/15 bg-transparent px-2 py-1 text-xs dark:border-white/20";

export default async function MatterDetailPage({
  params,
}: {
  params: Promise<{ matterId: string }>;
}) {
  const { matterId } = await params;
  const { tenant } = await getCurrentTenant();
  const matter = await getMatter(tenant.id, matterId);
  if (!matter) notFound();

  const [parties, allClients, docs, skillRunRows] = await Promise.all([
    listMatterParties(tenant.id, matterId),
    listClients(tenant.id),
    listDocuments(tenant.id, matterId),
    listSkillRuns(tenant.id, matterId),
  ]);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div>
        <h1 className="text-xl font-semibold">{matter.caseType}</h1>
        <p className="text-sm text-black/60 dark:text-white/60">
          {matter.venue ?? "no venue"} · {matter.status}
        </p>
      </div>

      <section className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10">
        <h2 className="font-medium">Parties</h2>
        <ul className="flex flex-col gap-1 text-sm">
          {parties.map((p) => (
            <li key={p.id}>
              {p.client.fullName} — {p.role}
            </li>
          ))}
          {parties.length === 0 && <li className="text-black/50 dark:text-white/50">No parties yet.</li>}
        </ul>
        <form action={addPartyFromForm} className="flex items-center gap-2">
          <input type="hidden" name="matterId" value={matterId} />
          <select name="clientId" required className={inputClass}>
            <option value="">Select client...</option>
            {allClients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.fullName}
              </option>
            ))}
          </select>
          <select name="role" required className={inputClass}>
            {matterPartyRoleEnum.enumValues.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <button type="submit" className="rounded-md bg-black px-3 py-1 text-xs font-medium text-white dark:bg-white dark:text-black">
            Add party
          </button>
        </form>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/10">
        <h2 className="font-medium">Documents</h2>
        <ul className="flex flex-col gap-1 text-sm">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between">
              <span>
                {d.fileName} <span className="text-xs text-black/50 dark:text-white/50">({d.type})</span>
              </span>
              <span className="text-xs text-black/50 dark:text-white/50">scan: {d.malwareScanStatus}</span>
            </li>
          ))}
          {docs.length === 0 && <li className="text-black/50 dark:text-white/50">No documents yet.</li>}
        </ul>
        <DocumentUploader matterId={matterId} />
      </section>

      <SkillRunPanel matterId={matterId} runs={skillRunRows} />
    </div>
  );
}
