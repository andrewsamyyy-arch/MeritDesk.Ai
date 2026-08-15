import { OrganizationSwitcher, UserButton, CreateOrganization } from "@clerk/nextjs";
import { getCurrentTenant, NoActiveTenantError } from "@/lib/tenant";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let tenantResolved = true;
  let resolutionError: string | null = null;

  try {
    await getCurrentTenant();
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
        <span className="font-semibold">Nisreen Mousa Law — Practice Platform</span>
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
