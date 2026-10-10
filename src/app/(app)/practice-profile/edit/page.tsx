import { startOrGetDraftAction } from "../actions";
import { ProfileEditor } from "./ProfileEditor";
import type { PracticeProfile } from "@/lib/practice-profile/schema";
import { EDITOR_ROLES, getCurrentTenant, hasRole } from "@/lib/tenant";

export default async function EditPracticeProfilePage() {
  // startOrGetDraftAction refuses read-only members (it creates a draft);
  // say so here instead of failing the render.
  const { membership } = await getCurrentTenant();
  if (!hasRole(membership, EDITOR_ROLES)) {
    return (
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-6 text-xl font-semibold">Practice profile setup</h1>
        <p className="text-sm text-black/60 dark:text-white/60">
          Your role in this firm is read-only, so you can view the practice profile but not edit it.
        </p>
      </div>
    );
  }
  const draft = await startOrGetDraftAction();
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-6 text-xl font-semibold">Practice profile setup</h1>
      <ProfileEditor draftId={draft.id} initialProfile={draft.profileJson as PracticeProfile} />
    </div>
  );
}
