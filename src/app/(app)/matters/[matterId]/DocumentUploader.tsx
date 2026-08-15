"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { initiateDocumentUploadAction } from "../actions";

const DOCUMENT_TYPES = [
  ["uploaded_evidence", "Uploaded evidence"],
  ["receipt_notice", "Receipt notice"],
  ["other", "Other"],
] as const;

export function DocumentUploader({ matterId }: { matterId: string }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [docType, setDocType] = useState<(typeof DOCUMENT_TYPES)[number][0]>("uploaded_evidence");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  function handleUpload() {
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;
    setError(null);
    startTransition(async () => {
      try {
        const { uploadUrl } = await initiateDocumentUploadAction({
          matterId,
          fileName: file.name,
          contentType: file.type || "application/octet-stream",
          sizeBytes: file.size,
          type: docType,
        });
        const res = await fetch(uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
        if (fileInputRef.current) fileInputRef.current.value = "";
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Upload failed");
      }
    });
  }

  return (
    <div className="flex items-center gap-2">
      <select
        className="rounded-md border border-black/15 bg-transparent px-2 py-1 text-xs dark:border-white/20"
        value={docType}
        onChange={(e) => setDocType(e.target.value as (typeof DOCUMENT_TYPES)[number][0])}
      >
        {DOCUMENT_TYPES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <input ref={fileInputRef} type="file" className="text-xs" />
      <button
        type="button"
        disabled={isPending}
        onClick={handleUpload}
        className="rounded-md bg-black px-3 py-1 text-xs font-medium text-white dark:bg-white dark:text-black disabled:opacity-50"
      >
        {isPending ? "Uploading..." : "Upload"}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}
