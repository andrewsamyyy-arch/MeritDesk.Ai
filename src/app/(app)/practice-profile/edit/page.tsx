import { startOrGetDraftAction } from "../actions";
import { ProfileEditor } from "./ProfileEditor";
import type { PracticeProfile } from "@/lib/practice-profile/schema";

export default async function EditPracticeProfilePage() {
  const draft = await startOrGetDraftAction();
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-6 text-xl font-semibold">Practice profile setup</h1>
      <ProfileEditor draftId={draft.id} initialProfile={draft.profileJson as PracticeProfile} />
    </div>
  );
}
