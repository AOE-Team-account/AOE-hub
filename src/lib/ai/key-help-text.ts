// The free-key help for one AI service (table ai_key_help, editable by the Creator),
// written as ONE text with RichText marks, so it can be machine-translated as a
// whole and shown in the reader's language. The server builds the very same text
// from the table (src/lib/translate/content.ts), so the translation matches it.
export interface KeyHelpRow {
  provider_id: string;
  region: string;
  title: string;
  steps: string[];
  note: string | null;
  link_url: string | null;
}

export const keyHelpId = (r: Pick<KeyHelpRow, "provider_id" | "region">) => `${r.provider_id}:${r.region}`;
export const KEY_HELP_ID = /^[a-z0-9-]{1,40}:[a-z]{1,10}$/;

export function keyHelpText(r: Pick<KeyHelpRow, "title" | "steps" | "note">): string {
  const steps = (Array.isArray(r.steps) ? r.steps : []).map((s, i) => `${i + 1}. ${String(s).replace(/\n+/g, " ")}`);
  return [`**${r.title}**`, ...steps, ...(r.note ? ["", r.note] : [])].join("\n");
}
