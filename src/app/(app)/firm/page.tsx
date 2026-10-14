import { FIRM_IDENTITY_EDIT_ROLES, PASSIM_SETTING_ROLES, getCurrentTenant, hasRole } from "@/lib/tenant";
import { getFirmIdentityPageData } from "@/lib/firm-identity/service";
import { getPassimSettingView } from "@/lib/passim/settings";
import { isPassimConfigured } from "@/services/passim/config";
import { missingFirmIdentityFields } from "@/lib/firm-identity/schema";
import { FirmIdentityForm } from "./FirmIdentityForm";
import { AttorneyRoster } from "./AttorneyRoster";
import { PassimSettingsPanel } from "./PassimSettingsPanel";

function formatUtc(date: Date): string {
  return `${date.toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC`;
}

export default async function FirmPage() {
  const { tenant, membership } = await getCurrentTenant();
  // The actions check the role too; this only hides controls the role cannot use.
  const canEdit = hasRole(membership, FIRM_IDENTITY_EDIT_ROLES);
  const passimConfigured = isPassimConfigured();
  const [{ identity, attorneys }, passim] = await Promise.all([
    getFirmIdentityPageData(tenant.id),
    passimConfigured ? getPassimSettingView(tenant.id) : Promise.resolve(null),
  ]);
  const missing = missingFirmIdentityFields({ firm: identity, attorneys });
  const passimLastChange = passim?.updatedAt
    ? `Turned ${passim.enabled ? "on" : "off"} ${formatUtc(passim.updatedAt)}.`
    : null;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">Firm identity</h1>
        <p className="text-sm text-black/60 dark:text-white/60">
          Skill runs use these details wherever the firm&apos;s skills name a law firm, an attorney, or a
          firm&apos;s contact details, and document generators print them as the letterhead and signature
          block. A run uses the details as they were when it was queued.
        </p>
      </div>

      {missing.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Firm identity setup is incomplete. Missing: {missing.join("; ")}. Until it is complete, skill runs write
          bracketed placeholders such as [FIRM NAME] in its place and flag them in their reports.
        </div>
      )}

      {!canEdit && (
        <p className="text-sm text-black/60 dark:text-white/60">
          Only an owner/admin or an attorney can change the firm identity, the roster, or signature images.
        </p>
      )}

      <FirmIdentityForm initialIdentity={identity} canEdit={canEdit} />
      <AttorneyRoster attorneys={attorneys} canEdit={canEdit} />
      {/* Only on a deployment with Passim configured; without it the page is as it was. */}
      {passim && (
        <PassimSettingsPanel
          configured={passimConfigured}
          initialEnabled={passim.enabled}
          lastChange={passimLastChange}
          canEdit={hasRole(membership, PASSIM_SETTING_ROLES)}
        />
      )}
    </div>
  );
}
