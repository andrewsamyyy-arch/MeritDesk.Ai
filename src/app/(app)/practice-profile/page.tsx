import Link from "next/link";
import { EDITOR_ROLES, PROFILE_CONFIRM_ROLES, getCurrentTenant, hasRole } from "@/lib/tenant";
import { getActiveProfileVersion, getDraftVersion, listProfileVersions } from "@/lib/practice-profile/service";
import { confirmVersionAction } from "./actions";

export default async function PracticeProfilePage() {
  const { tenant, membership } = await getCurrentTenant();
  // The actions check these too; this only hides controls the role cannot use.
  const canEdit = hasRole(membership, EDITOR_ROLES);
  const canConfirm = hasRole(membership, PROFILE_CONFIRM_ROLES);
  const [active, draft, versions] = await Promise.all([
    getActiveProfileVersion(tenant.id),
    getDraftVersion(tenant.id),
    listProfileVersions(tenant.id),
  ]);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Practice Profile</h1>
        {canEdit && (
          <Link
            href="/practice-profile/edit"
            className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-black"
          >
            {active ? "Edit profile" : "Run setup interview"}
          </Link>
        )}
      </div>

      {!active && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          No active practice profile yet. Every skill reads this profile before it runs, so set it up
          before running claim-evaluation or packet-review.
        </div>
      )}

      {active && (
        <section className="flex flex-col gap-2 rounded-lg border border-black/10 p-4 dark:border-white/10">
          <h2 className="font-medium">Active — version {active.versionNumber}</h2>
          <p className="text-sm text-black/60 dark:text-white/60">
            Confirmed {active.confirmedAt ? new Date(active.confirmedAt).toLocaleString() : "—"}
          </p>
          <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-3 text-xs dark:bg-white/5">
            {active.renderedMarkdown}
          </pre>
        </section>
      )}

      {draft && draft.status === "pending_confirmation" && (
        <section className="flex flex-col gap-3 rounded-lg border border-blue-300 bg-blue-50 p-4 dark:border-blue-900 dark:bg-blue-950">
          <h2 className="font-medium">Pending confirmation — version {draft.versionNumber}</h2>
          {Array.isArray(draft.diffFromPrevious) && draft.diffFromPrevious.length > 0 ? (
            <ul className="flex flex-col gap-1 text-sm">
              {(draft.diffFromPrevious as { path: string; before: unknown; after: unknown }[]).map((d) => (
                <li key={d.path}>
                  <span className="font-mono">{d.path}</span>: {JSON.stringify(d.before)} →{" "}
                  {JSON.stringify(d.after)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">Initial profile — no previous version to diff against.</p>
          )}
          {canConfirm ? (
            <form
              action={async () => {
                "use server";
                await confirmVersionAction(draft.id);
              }}
            >
              <button
                type="submit"
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white"
              >
                Confirm and activate
              </button>
            </form>
          ) : (
            <p className="text-sm">An owner/admin or an attorney confirms this version before it becomes active.</p>
          )}
        </section>
      )}

      <section>
        <h2 className="mb-2 font-medium">Version history</h2>
        <ul className="flex flex-col gap-1 text-sm text-black/70 dark:text-white/70">
          {versions.map((v) => (
            <li key={v.id}>
              v{v.versionNumber} — {v.status}
              {v.confirmedAt ? ` (confirmed ${new Date(v.confirmedAt).toLocaleDateString()})` : ""}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
