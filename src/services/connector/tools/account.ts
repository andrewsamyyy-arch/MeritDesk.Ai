import { z } from "zod";
import { defineConnectorTool, type ConnectorTool } from "../types";
import { textResult, unrecognizedClientMessage } from "./results";

// get_connection_info: who the connection acts as and what it offers, so a
// member can check the firm and role a connection uses (a member of several
// firms picks one when connecting) without the app's web page. Not tenant
// client data: no audit entry.

const ROLE_LABELS: Record<string, string> = {
  owner_admin: "owner/admin",
  attorney: "attorney",
  paralegal: "paralegal",
  read_only: "read-only",
};

const connectionInfoTool = defineConnectorTool({
  name: "get_connection_info",
  title: "Show this connection's firm and access",
  description:
    "The firm this connection acts for, the user's role in it, and which tools are on: the library tools always; the case-work tools only when the firm's owner/admin has turned them on in the app and the connection comes from a recognized Claude or ChatGPT client; document download links only when the firm allows them.",
  group: "account",
  inputSchema: z.object({}),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run(_input, { identity, settings }) {
    const caseWorkHere = settings.caseWorkActive && identity.clientAllowed;
    const lines = [
      `Firm: ${identity.tenantName}`,
      `Role: ${ROLE_LABELS[identity.role] ?? identity.role}`,
      "Library tools (official sources and EOIR statistics): on.",
      caseWorkHere
        ? "Case-work tools (matters, documents lists, skills, skill runs, legal updates): on, turned on by the firm's owner/admin. Every case-work call is recorded in the firm's audit log."
        : settings.caseWorkActive
          ? unrecognizedClientMessage(identity.oauthClientId)
          : settings.disclosureOutdated
          ? "Case-work tools: off until the firm's owner/admin acknowledges the updated disclosure on the app's Firm page."
          : "Case-work tools: off. The firm's owner/admin can turn them on from the app's Firm page.",
      caseWorkHere
        ? `Document download links: ${settings.allowDocumentDownloads ? "on for owner/admin, attorney and paralegal roles (clean documents only, links expire after a few minutes)" : "off"}.`
        : "",
      "To act for a different firm, disconnect and connect again, choosing that firm on the sign-in consent screen.",
    ];
    return textResult(lines.filter(Boolean).join("\n"));
  },
});

export const ACCOUNT_TOOLS: readonly ConnectorTool[] = [connectionInfoTool];
