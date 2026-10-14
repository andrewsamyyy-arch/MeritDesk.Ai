"use client";

import { useState, useTransition } from "react";
import { PASSIM_DISCLOSURE, PASSIM_DISCLOSURE_VERSION } from "@/lib/passim/disclosure";
import { setPassimEnabledAction } from "./actions";
import { sectionClass } from "./FirmIdentityForm";

/**
 * The firm's Passim research setting: what turning it on sends where, and,
 * for an owner/admin, the switch. Turning it on needs the box ticked for the
 * disclosure version shown; the action checks the role and the version again.
 */
export function PassimSettingsPanel({
  configured,
  initialEnabled,
  lastChange,
  canEdit,
}: {
  /** Whether PASSIM_MCP_URL and PASSIM_MCP_TOKEN are set for this deployment. */
  configured: boolean;
  initialEnabled: boolean;
  /** "Turned on 14 Oct 2026, 15:02 UTC", preformatted on the server; null before any change. */
  lastChange: string | null;
  canEdit: boolean;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [accepted, setAccepted] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  function change(next: boolean) {
    setMessage(null);
    startTransition(async () => {
      const result = await setPassimEnabledAction({
        enabled: next,
        acceptedDisclosureVersion: next ? PASSIM_DISCLOSURE_VERSION : null,
      });
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      setEnabled(result.setting.enabled);
      setAccepted(false);
      setMessage({
        tone: "ok",
        text: result.setting.enabled
          ? "Passim research is on. Runs queued from now on can use it."
          : "Passim research is off. Runs that start from now on will not use it.",
      });
    });
  }

  return (
    <section className={sectionClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Passim legal research</h2>
        <span
          className={`rounded px-2 py-0.5 text-xs font-medium ${
            enabled && configured
              ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300"
              : "bg-black/5 text-black/70 dark:bg-white/10 dark:text-white/70"
          }`}
        >
          {!configured ? "Not available" : enabled ? "On" : "Off"}
        </span>
      </div>

      {!configured && (
        <p className="text-sm text-black/60 dark:text-white/60">
          Passim is not configured for this deployment, so skill runs do not use it
          {enabled ? " (the firm turned it on earlier; it applies again once Passim is configured)" : ""}.
        </p>
      )}

      {configured && (
        <>
          {PASSIM_DISCLOSURE.map((section) => (
            <div key={section.heading} className="flex flex-col gap-1 text-sm">
              <h3 className="font-medium">{section.heading}</h3>
              {section.paragraphs.map((p, i) => (
                <p key={i} className="text-black/80 dark:text-white/80">
                  {p}
                </p>
              ))}
            </div>
          ))}
          {lastChange && <p className="text-xs text-black/60 dark:text-white/60">{lastChange}</p>}

          {!canEdit ? (
            <p className="text-sm text-black/60 dark:text-white/60">Only an owner/admin can turn Passim research on or off.</p>
          ) : enabled ? (
            <div className="flex flex-col items-start gap-2">
              <button
                type="button"
                onClick={() => change(false)}
                disabled={isPending}
                className="rounded-md border border-black/15 px-3 py-1.5 text-sm font-medium disabled:opacity-60 dark:border-white/20"
              >
                {isPending ? "Saving..." : "Turn Passim research off"}
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                  disabled={isPending}
                />
                <span>
                  I have read the text above. The firm&apos;s agreement with Passim covers this use, and the firm accepts
                  that research requests, which can carry case facts, go to Passim and are not covered by Zero Data
                  Retention.
                </span>
              </label>
              <button
                type="button"
                onClick={() => change(true)}
                disabled={isPending || !accepted}
                className="rounded-md bg-black px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60 dark:bg-white dark:text-black"
              >
                {isPending ? "Saving..." : "Turn Passim research on"}
              </button>
            </div>
          )}
        </>
      )}

      {message && (
        <p
          role="status"
          className={`text-sm ${message.tone === "ok" ? "text-black/60 dark:text-white/60" : "text-red-700 dark:text-red-300"}`}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
