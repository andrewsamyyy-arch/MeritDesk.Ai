import type {
  ClaimEvaluationOutput,
  PacketReviewOutput,
  I130ExpediteBuildOutput,
  AosPacketReviewOutput,
  VawaPacketReviewOutput,
} from "@/services/skill-runner/schemas";

const ratingColor: Record<string, string> = {
  GREEN: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  YELLOW: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  RED: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

const priorityColor: Record<string, string> = {
  blocking: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  strongly_recommended: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  optional: "bg-black/5 text-black/70 dark:bg-white/10 dark:text-white/70",
};

const severityColor: Record<string, string> = {
  BLOCKER: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  MATERIAL: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  POLISH: "bg-black/5 text-black/70 dark:bg-white/10 dark:text-white/70",
};

const coverageColor: Record<string, string> = {
  strong: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  ESTABLISHED: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  thin: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  THIN: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  missing: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  NOT_ESTABLISHED: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

function Badge({ label, className }: { label: string; className: string }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${className}`}>{label}</span>;
}

export function ClaimEvaluationView({ output }: { output: ClaimEvaluationOutput }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section>
        <h4 className="mb-1 font-medium">Case snapshot</h4>
        <p>
          {output.caseSnapshot.respondent} — {output.caseSnapshot.country} — relief:{" "}
          {output.caseSnapshot.reliefEvaluated.join(", ")} — posture: {output.caseSnapshot.postureApplied}
        </p>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Element scorecard</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Element</th>
              <th className="pr-2">Rating</th>
              <th className="pr-2">Basis</th>
              <th className="pr-2">Would strengthen</th>
              <th>Authority</th>
            </tr>
          </thead>
          <tbody>
            {output.elementScorecard.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.element}</td>
                <td className="pr-2">
                  <Badge label={row.rating} className={ratingColor[row.rating] ?? ""} />
                </td>
                <td className="pr-2">{row.basis}</td>
                <td className="pr-2">{row.whatWouldStrengthen}</td>
                <td>{row.authorityAnchor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {output.barsAndEscalationFlags.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Bars & escalation flags</h4>
          <ul className="list-inside list-disc">
            {output.barsAndEscalationFlags.map((f, i) => (
              <li key={i}>
                <strong>{f.flag}</strong>: {f.detail}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Reads of the record</h4>
        <ul className="list-inside list-disc">
          {output.readsOfTheRecord.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Options for the attorney</h4>
        <ul className="list-inside list-disc">
          {output.optionsForAttorney.map((o, i) => (
            <li key={i}>
              <strong>{o.relief}</strong>: {o.framing}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function PacketReviewView({ output }: { output: PacketReviewOutput }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section>
        <h4 className="mb-1 font-medium">Packet snapshot</h4>
        <p>
          {output.packetSnapshot.respondent} — {output.packetSnapshot.country} — relief:{" "}
          {output.packetSnapshot.relief.join(", ")} — {output.packetSnapshot.venueOrCircuit}
        </p>
        {output.packetSnapshot.documentsNotProvided.length > 0 && (
          <p className="text-xs text-black/60 dark:text-white/60">
            Not provided: {output.packetSnapshot.documentsNotProvided.join(", ")}
          </p>
        )}
      </section>

      {output.blockingIssues.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Blocking issues</h4>
          <ul className="list-inside list-disc">
            {output.blockingIssues.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">I-589 findings</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Part</th>
              <th className="pr-2">Issue</th>
              <th className="pr-2">Location</th>
              <th>Recommended edit</th>
            </tr>
          </thead>
          <tbody>
            {output.i589Findings.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.part}</td>
                <td className="pr-2">{row.issue}</td>
                <td className="pr-2">{row.location}</td>
                <td>{row.recommendedEdit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Declaration findings</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Element</th>
              <th>Coverage</th>
            </tr>
          </thead>
          <tbody>
            {output.declarationFindings.elementCoverage.map((row, i) => (
              <tr key={i} className="border-b border-black/5 dark:border-white/5">
                <td className="py-1 pr-2">{row.element}</td>
                <td>{row.coverage}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2">
          <strong>Nexus read:</strong> {output.declarationFindings.nexusRead}
        </p>
        {output.declarationFindings.credibilityRisks.length > 0 && (
          <div className="mt-2">
            <strong>Credibility risks:</strong>
            <ul className="list-inside list-disc">
              {output.declarationFindings.credibilityRisks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section>
        <h4 className="mb-1 font-medium">Consistency log</h4>
        <ul className="list-inside list-disc">
          {output.consistencyLog.map((c, i) => (
            <li key={i}>
              {c.discrepancy} — <span className="text-black/60 dark:text-white/60">{c.whereItAppears}</span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Case law to review</h4>
        <ul className="list-inside list-disc">
          {output.caseLawToReview.map((c, i) => (
            <li key={i}>
              {c.citation} {!c.verified && <Badge label="unverified" className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" />}
              {" — "}
              {c.why}
            </li>
          ))}
        </ul>
      </section>

      {output.escalationFlags.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Escalation flags</h4>
          <ul className="list-inside list-disc">
            {output.escalationFlags.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Prioritized edit checklist</h4>
        <ul className="flex flex-col gap-1">
          {output.prioritizedEditChecklist.map((item, i) => (
            <li key={i} className="flex items-center gap-2">
              <Badge label={item.priority.replace("_", " ")} className={priorityColor[item.priority] ?? ""} />
              <span>{item.item}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function I130ExpediteBuildView({
  output,
  onDownloadLetter,
}: {
  output: I130ExpediteBuildOutput;
  onDownloadLetter: (documentId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section>
        <h4 className="mb-1 font-medium">Case snapshot</h4>
        <p>
          Petitioner: {output.caseSnapshot.petitionerName} — Beneficiary: {output.caseSnapshot.beneficiaryName}
        </p>
        <p>
          Receipt {output.caseSnapshot.receiptNumber} — {output.caseSnapshot.officeHoldingCase}
        </p>
        <ul className="mt-1 text-xs text-black/60 dark:text-white/60">
          <li>Receipted: {String(output.caseSnapshot.screenResults.isReceipted)}</li>
          <li>Urgency flows from delay: {String(output.caseSnapshot.screenResults.urgencyFlowsFromDelay)}</li>
          <li>
            In removal / detained / final order:{" "}
            {String(output.caseSnapshot.screenResults.inRemovalOrDetainedOrFinalOrder)}
          </li>
        </ul>
      </section>

      {output.attorneyQuestionList.length > 0 && (
        <section className="rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950">
          <h4 className="mb-1 font-medium text-amber-900 dark:text-amber-100">Attorney question list</h4>
          <ul className="list-inside list-disc">
            {output.attorneyQuestionList.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Ground determination</h4>
        <p>
          <strong>{output.groundDetermination.primaryGround}</strong>
          {output.groundDetermination.secondaryGround ? ` + ${output.groundDetermination.secondaryGround}` : ""}
        </p>
        <p className="mt-1 text-black/70 dark:text-white/70">{output.groundDetermination.whatApprovalUnlocks}</p>
        <p className="mt-1 text-amber-800 dark:text-amber-300">
          <strong>Honest weakness:</strong> {output.groundDetermination.honestWeakness}
        </p>
      </section>

      <section>
        <button
          type="button"
          onClick={() => onDownloadLetter(output.generatedLetterDocumentId)}
          className="w-fit rounded-md bg-black px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-black"
        >
          Download expedite letter (.docx)
        </button>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Verification log</h4>
        <ul className="flex flex-col gap-1 text-xs">
          {output.verificationLog.map((v, i) => (
            <li key={i}>
              {v.confirmed ? (
                <Badge label="confirmed" className="bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" />
              ) : (
                <Badge label="unconfirmed" className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" />
              )}{" "}
              {v.item} {v.sourceUrl && <span className="text-black/50 dark:text-white/50">({v.sourceUrl})</span>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Exhibit index</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Ex.</th>
              <th className="pr-2">Document</th>
              <th className="pr-2">Proves</th>
              <th>Translation</th>
            </tr>
          </thead>
          <tbody>
            {output.exhibitIndex.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.exhibitLetter}</td>
                <td className="pr-2">{row.document}</td>
                <td className="pr-2">{row.provesWhat}</td>
                <td>{row.translationStatus}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {output.evidenceGapList.length > 0 && (
        <section>
          <h4 className="mb-1 font-medium">Evidence gap list</h4>
          <ul className="list-inside list-disc">
            {output.evidenceGapList.map((g, i) => (
              <li key={i}>
                {g.missingDocument} — {g.whoObtains}, {g.howLong}.{" "}
                <span className="text-black/60 dark:text-white/60">{g.weakerWithout}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Submission plan</h4>
        <p>
          <strong>{output.submissionPlan.channel}</strong> — {output.submissionPlan.why}
        </p>
        <ul className="mt-1 list-inside list-disc text-xs">
          {output.submissionPlan.filingChecklist.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Calendar items</h4>
        <ul className="list-inside list-disc">
          {output.calendarItems.map((c, i) => (
            <li key={i}>
              {c.date ? `${c.date} — ` : ""}
              {c.description}
            </li>
          ))}
        </ul>
      </section>

      {(output.qaReport.blocking.length > 0 ||
        output.qaReport.serious.length > 0 ||
        output.qaReport.polish.length > 0) && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">QA report</h4>
          {output.qaReport.blocking.length > 0 && (
            <div>
              <strong>Blocking:</strong>
              <ul className="list-inside list-disc">
                {output.qaReport.blocking.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          {output.qaReport.serious.length > 0 && (
            <div className="mt-1">
              <strong>Serious:</strong>
              <ul className="list-inside list-disc">
                {output.qaReport.serious.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
          {output.qaReport.polish.length > 0 && (
            <div className="mt-1">
              <strong>Polish:</strong>
              <ul className="list-inside list-disc">
                {output.qaReport.polish.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function AosPacketReviewView({ output }: { output: AosPacketReviewOutput }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section>
        <h4 className="mb-1 font-medium">Packet snapshot</h4>
        <p>
          {output.packetSnapshot.petitioner} & {output.packetSnapshot.beneficiary} — married{" "}
          {output.packetSnapshot.marriageDate} — {output.packetSnapshot.filingType}
        </p>
        {output.packetSnapshot.documentsNotProvided.length > 0 && (
          <p className="text-xs text-black/60 dark:text-white/60">
            Not provided: {output.packetSnapshot.documentsNotProvided.join(", ")}
          </p>
        )}
      </section>

      {output.blockingIssues.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Blocking issues</h4>
          <ul className="list-inside list-disc">
            {output.blockingIssues.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Form findings</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Form</th>
              <th className="pr-2">Issue</th>
              <th className="pr-2">Location</th>
              <th>Recommended edit</th>
            </tr>
          </thead>
          <tbody>
            {output.formFindings.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.form}</td>
                <td className="pr-2">{row.issue}</td>
                <td className="pr-2">{row.location}</td>
                <td>{row.recommendedEdit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Adjustment eligibility & bars</h4>
        <ul className="flex flex-col gap-1">
          {output.adjustmentEligibilityAndBars.map((row, i) => (
            <li key={i}>
              <strong>{row.basis}</strong>: {row.status.replace("_", " ")} — {row.notes}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Inadmissibility screen</h4>
        <ul className="flex flex-col gap-1">
          {output.inadmissibilityScreen.map((row, i) => (
            <li key={i}>
              <strong>{row.ground}</strong>: {row.status.replace(/_/g, " ")} — {row.notes}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">I-864 sufficiency</h4>
        <p>
          Household size {output.i864Sufficiency.householdSize} — income meets threshold:{" "}
          {String(output.i864Sufficiency.incomeMeetsThreshold)} — evidence complete:{" "}
          {String(output.i864Sufficiency.evidenceComplete)}
        </p>
        <p className="text-xs text-black/60 dark:text-white/60">
          {output.i864Sufficiency.jointSponsorOrHouseholdMemberStatus}
        </p>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Bona fide marriage assessment</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Category</th>
              <th className="pr-2">Rating</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {output.bonaFideMarriageAssessment.coverageByCategory.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.category}</td>
                <td className="pr-2">
                  <Badge label={row.rating} className={coverageColor[row.rating] ?? ""} />
                </td>
                <td>{row.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2">{output.bonaFideMarriageAssessment.timelineRead}</p>
        {output.bonaFideMarriageAssessment.strengtheningSteps.length > 0 && (
          <ul className="mt-1 list-inside list-disc">
            {output.bonaFideMarriageAssessment.strengtheningSteps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h4 className="mb-1 font-medium">Consistency log</h4>
        <ul className="list-inside list-disc">
          {output.consistencyLog.map((c, i) => (
            <li key={i}>
              {c.discrepancy} — <span className="text-black/60 dark:text-white/60">{c.whereItAppears}</span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Authorities to review</h4>
        <ul className="list-inside list-disc">
          {output.authoritiesToReview.map((a, i) => (
            <li key={i}>
              {a.citation} {!a.verified && <Badge label="unverified" className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" />}
              {" — "}
              {a.why}
            </li>
          ))}
        </ul>
      </section>

      {output.escalationFlags.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Escalation flags</h4>
          <ul className="list-inside list-disc">
            {output.escalationFlags.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Prioritized edit checklist</h4>
        <ul className="flex flex-col gap-1">
          {output.prioritizedEditChecklist.map((item, i) => (
            <li key={i} className="flex items-center gap-2">
              <Badge label={item.priority.replace("_", " ")} className={priorityColor[item.priority] ?? ""} />
              <span>{item.item}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function VawaPacketReviewView({ output }: { output: VawaPacketReviewOutput }) {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section className="rounded-md border border-black/10 p-3 dark:border-white/10">
        <h4 className="mb-1 font-medium">Verdict</h4>
        <p>
          <strong>{output.verdictAndDefectCounts.verdict.replace(/_/g, " ")}</strong> — {output.verdictAndDefectCounts.blockerCount} blocker(s),{" "}
          {output.verdictAndDefectCounts.materialCount} material, {output.verdictAndDefectCounts.polishCount} polish
        </p>
      </section>

      {output.safetyConflictAndConfidentialityFlags.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Safety, conflict & 1367 flags</h4>
          <ul className="list-inside list-disc">
            {output.safetyConflictAndConfidentialityFlags.map((f, i) => (
              <li key={i}>
                <strong>{f.type}</strong>: {f.detail}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Inventory & posture</h4>
        <p>
          Abuser: {output.inventoryAndPosture.abuserStatus} — {output.inventoryAndPosture.marriageStatus} — client{" "}
          {output.inventoryAndPosture.clientLocation.replace("_", " ")}
        </p>
        {output.inventoryAndPosture.documentsReferencedButMissing.length > 0 && (
          <p className="text-xs text-black/60 dark:text-white/60">
            Referenced but missing: {output.inventoryAndPosture.documentsReferencedButMissing.join(", ")}
          </p>
        )}
      </section>

      <section>
        <h4 className="mb-1 font-medium">Element-by-element audit</h4>
        <div className="flex flex-col gap-2">
          {output.elementByElementAudit.map((row, i) => (
            <div key={i} className="rounded-md border border-black/10 p-2 dark:border-white/10">
              <p>
                <strong>{row.element}</strong>{" "}
                <Badge label={row.rating.replace("_", " ")} className={coverageColor[row.rating] ?? ""} />
              </p>
              <p className="text-xs text-black/60 dark:text-white/60">{row.whatIsMissingOrWeak}</p>
              {row.defects.length > 0 && (
                <ul className="mt-1 flex flex-col gap-1">
                  {row.defects.map((d, di) => (
                    <li key={di} className="flex items-start gap-2">
                      <Badge label={d.severity} className={severityColor[d.severity] ?? ""} />
                      <span>
                        {d.detail} — <span className="text-black/60 dark:text-white/60">{d.fix}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Declaration strength score</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Dimension</th>
              <th className="pr-2">Score</th>
              <th>Justification</th>
            </tr>
          </thead>
          <tbody>
            {output.declarationStrengthScore.dimensionScores.map((row, i) => (
              <tr key={i} className="border-b border-black/5 align-top dark:border-white/5">
                <td className="py-1 pr-2">{row.dimension}</td>
                <td className="pr-2">{row.score}/5</td>
                <td>{row.justification}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2">
          <strong>Overall verdict:</strong> {output.declarationStrengthScore.overallVerdict.replace(/_/g, " ")}
        </p>
        {output.declarationStrengthScore.redFlags.length > 0 && (
          <ul className="mt-1 list-inside list-disc text-amber-800 dark:text-amber-300">
            {output.declarationStrengthScore.redFlags.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h4 className="mb-1 font-medium">Cross-document reconciliation</h4>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/10 text-left dark:border-white/10">
              <th className="py-1 pr-2">Fact</th>
              <th className="pr-2">I-360</th>
              <th className="pr-2">I-485</th>
              <th className="pr-2">I-765</th>
              <th className="pr-2">Declaration</th>
              <th className="pr-2">Exhibits</th>
              <th>Match?</th>
            </tr>
          </thead>
          <tbody>
            {output.crossDocumentReconciliation.map((row, i) => (
              <tr
                key={i}
                className={`border-b border-black/5 align-top dark:border-white/5 ${
                  !row.match ? "bg-red-50 dark:bg-red-950" : ""
                }`}
              >
                <td className="py-1 pr-2">{row.fact}</td>
                <td className="pr-2">{row.i360}</td>
                <td className="pr-2">{row.i485}</td>
                <td className="pr-2">{row.i765}</td>
                <td className="pr-2">{row.declaration}</td>
                <td className="pr-2">{row.exhibits}</td>
                <td>{row.match ? "yes" : "NO"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Evidence sufficiency audit</h4>
        {output.evidenceSufficiencyAudit.elementsSupportedByDeclarationOnly.length > 0 && (
          <p className="text-xs text-amber-800 dark:text-amber-300">
            Supported only by the declaration: {output.evidenceSufficiencyAudit.elementsSupportedByDeclarationOnly.join(", ")}
          </p>
        )}
        {output.evidenceSufficiencyAudit.translationIssues.length > 0 && (
          <p className="text-xs text-red-800 dark:text-red-300">
            Translation issues: {output.evidenceSufficiencyAudit.translationIssues.join(", ")}
          </p>
        )}
        {output.evidenceSufficiencyAudit.legibilityIssues.length > 0 && (
          <p className="text-xs text-black/60 dark:text-white/60">
            Legibility issues: {output.evidenceSufficiencyAudit.legibilityIssues.join(", ")}
          </p>
        )}
        {output.evidenceSufficiencyAudit.thirdPartyDeclarationIssues.length > 0 && (
          <p className="text-xs text-black/60 dark:text-white/60">
            Third-party declaration issues: {output.evidenceSufficiencyAudit.thirdPartyDeclarationIssues.join(", ")}
          </p>
        )}
      </section>

      <section>
        <h4 className="mb-1 font-medium">Form mechanics audit</h4>
        <ul className="flex flex-col gap-1">
          {output.formMechanicsAudit.map((row, i) => (
            <li key={i} className="flex items-center gap-2">
              <Badge label={row.severity} className={severityColor[row.severity] ?? ""} />
              <span>
                {row.form}: {row.issue}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Anticipated RFE & interview exposure</h4>
        <ul className="list-inside list-disc">
          {output.anticipatedRfeAndInterviewExposure.map((row, i) => (
            <li key={i}>
              <strong>{row.question}</strong> — answered by: {row.whatAnswersIt || "nothing yet"}
              {row.whatDoesNot && <span className="text-amber-800 dark:text-amber-300"> ({row.whatDoesNot})</span>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h4 className="mb-1 font-medium">Authorities relied on</h4>
        <ul className="list-inside list-disc">
          {output.authoritiesRelied.map((a, i) => (
            <li key={i}>
              {a.citation} {!a.verified && <Badge label="unverified" className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" />}
            </li>
          ))}
        </ul>
      </section>

      {output.escalationFlags.length > 0 && (
        <section className="rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
          <h4 className="mb-1 font-medium text-red-900 dark:text-red-100">Escalation flags</h4>
          <ul className="list-inside list-disc">
            {output.escalationFlags.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h4 className="mb-1 font-medium">Prioritized edit checklist</h4>
        <ul className="flex flex-col gap-1">
          {output.prioritizedEditChecklist.map((item, i) => (
            <li key={i} className="flex items-center gap-2">
              <Badge label={item.priority} className={severityColor[item.priority] ?? ""} />
              <span>
                {item.fix} — <span className="text-black/60 dark:text-white/60">{item.location} ({item.responsibleParty})</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
