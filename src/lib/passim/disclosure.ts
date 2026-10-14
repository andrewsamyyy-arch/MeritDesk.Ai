// The text an owner/admin reads on the Firm page before turning Passim
// research on or off (src/app/(app)/firm/PassimSettingsPanel.tsx), and the
// version stored with the setting and its audit entry. Client-safe: no
// imports. Change PASSIM_DISCLOSURE_VERSION whenever the text changes in
// substance; enabling then requires reading and accepting the new text.

export const PASSIM_DISCLOSURE_VERSION = "2026-10-14";

export const PASSIM_DISCLOSURE: { heading: string; paragraphs: string[] }[] = [
  {
    heading: "What it does",
    paragraphs: [
      "Passim AI is a third-party U.S. immigration-law research service (agency and court decisions, statutes and regulations, agency manuals and guidance, country-conditions reporting, the Visa Bulletin and more) that this deployment subscribes to. When this setting is on, the firm's skill runs can search and read Passim's library while they work, and each report shows which cited authorities were retrieved through Passim and what treatment status Passim reported for them. Skills that cite no law (for example the orthography check and the fee proof packet) never use it.",
    ],
  },
  {
    heading: "What is sent to Passim",
    paragraphs: [
      "Claude writes each research request itself (a search query, a citation to look up, a provision to read) from the matter's documents and the case note, and Anthropic's MCP connector sends that request to Passim. Only the text of each request goes to Passim; the matter's files are not uploaded to it, but a request can describe or quote case facts.",
      "The skills are told never to put a client's or family member's name, an A-number, a date of birth or an address in a request. That is an instruction to the model, not a filter, so treat Passim as receiving case facts: turning this on makes Passim a third-party processor of the firm's client data.",
      "Turn it on only if the firm's agreement with Passim covers this use, including use inside a product shared by several firms such as this one, and the firm's confidentiality obligations to its clients allow it.",
    ],
  },
  {
    heading: "Data retention: not covered by Zero Data Retention",
    paragraphs: [
      "Anthropic's MCP connector, which carries these requests, is not eligible for Zero Data Retention. Anthropic retains what is exchanged with Passim (the tool definitions, each request and each result) under its standard data retention policy, even where the deployment's other Anthropic requests are covered by a Zero Data Retention arrangement. What Passim itself keeps is governed by the firm's agreement with Passim.",
    ],
  },
  {
    heading: "Records and turning it off",
    paragraphs: [
      "Every Passim request a run makes is recorded with the run (the tool, what it asked for, the authorities returned) and listed under the run's report. Turning this off stops Passim requests in every run that starts afterwards, including runs already queued. Each change is recorded in the firm's audit log.",
      "The daily legal-update check also reads Passim's update feed and library status for the whole deployment. Those requests carry no client data and do not depend on this setting.",
    ],
  },
];
