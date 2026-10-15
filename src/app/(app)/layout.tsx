import Link from "next/link";
import { OrganizationSwitcher, UserButton, CreateOrganization } from "@clerk/nextjs";
import { getCurrentTenant, NoActiveTenantError } from "@/lib/tenant";
import { countUnreviewedLegalUpdates } from "@/services/monitoring/service";

const NAV_LINKS = [
  ["/", "Dashboard"],
  ["/matters", "Matters"],
  ["/clients", "Clients"],
  ["/practice-profile", "Practice Profile"],
  ["/firm", "Firm"],
  ["/updates", "Legal updates"],
  ["/library", "Library"],
] as const;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let tenantResolved = true;
  let resolutionError: string | null = null;
  let firmName: string | null = null;
  let unreviewedLegalUpdates = 0;

  try {
    const { tenant } = await getCurrentTenant();
    firmName = tenant.name;
    // .catch: the nav badge is optional, and the layout keeps working on a
    // database where migration 0005 (legal_updates) has not run yet.
    unreviewedLegalUpdates = await countUnreviewedLegalUpdates(tenant.id).catch(() => 0);
  } catch (err) {
    tenantResolved = false;
    resolutionError = err instanceof Error ? err.message : "Unknown error resolving tenant";
    if (err instanceof NoActiveTenantError) {
      resolutionError = null; // handled explicitly below, not a real error
    }
  }

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-black/10 px-6 py-3 dark:border-white/10">
        <div className="flex items-center gap-6">
          <span className="font-semibold">
            Practice Platform
            {firmName && <span className="ml-2 font-normal text-black/60 dark:text-white/60">{firmName}</span>}
          </span>
          {tenantResolved && (
            <nav className="flex items-center gap-4 text-sm text-black/70 dark:text-white/70">
              {NAV_LINKS.map(([href, label]) => (
                <Link key={href} href={href} className="hover:text-black dark:hover:text-white">
                  {label}
                  {href === "/updates" && unreviewedLegalUpdates > 0 && (
                    <span
                      className="ml-1 rounded-full bg-amber-500 px-1.5 py-0.5 text-xs font-medium text-white"
                      aria-label={`${unreviewedLegalUpdates} unreviewed legal updates`}
                    >
                      {unreviewedLegalUpdates}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
          )}
        </div>
        <div className="flex items-center gap-4">
          <OrganizationSwitcher hidePersonal afterCreateOrganizationUrl="/" afterSelectOrganizationUrl="/" />
          <UserButton />
        </div>
      </header>
      <main className="flex flex-1 flex-col p-6">
        {!tenantResolved ? (
          resolutionError ? (
            <div className="mx-auto max-w-md rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
              {resolutionError}
            </div>
          ) : (
            <div className="mx-auto flex max-w-md flex-col items-center gap-4 p-6 text-center">
              <p className="text-sm text-black/70 dark:text-white/70">
                Select or create your firm&apos;s organization to continue.
              </p>
              <CreateOrganization afterCreateOrganizationUrl="/" />
            </div>
          )
        ) : (
          children
        )}
      </main>
    </div>
  );
}
