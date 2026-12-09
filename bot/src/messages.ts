/** Slack text and Block Kit pieces. Copy follows the phase 1 notification tone. */

export const stripMention = (text: string) => text.replace(/<@[A-Z0-9]+>/g, "").replace(/\s+/g, " ").trim();

export const summarize = (text: string, max = 60) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

export const short = (sha: string | null | undefined) => (sha ?? "-").slice(0, 7);

const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

export function mergeButton(actionId: string, text: string): unknown[] {
  return [
    section(text),
    { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "병합" }, style: "primary", action_id: actionId, value: actionId }] },
  ];
}

export function deployButton(actionId: string, sha: string, text: string): unknown[] {
  return [
    section(text),
    { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: `배포 승인 · ${short(sha)}` }, style: "danger", action_id: actionId, value: actionId }] },
  ];
}

/** Replaces a button message once it is used, so it cannot be pressed again. */
export const doneBlocks = (text: string): unknown[] => [section(text)];

const LIST_ITEM = /^\s*(•|\d+[.)])\s/;
const HEADING = /^\*[^*\n]+\*$/;

/**
 * Markdown written by the AI → Slack mrkdwn that reads well: *bold* (not **bold**), headings as bold lines
 * with a blank line above, "•" bullets, and a blank line between list items. Code blocks are left alone.
 */
export function slackify(text: string): string {
  const out: string[] = [];
  let inCode = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (raw.trim().startsWith("```")) {
      inCode = !inCode;
      out.push(raw);
      continue;
    }
    if (inCode) {
      out.push(raw);
      continue;
    }
    let line = raw
      .replace(/\*\*(.+?)\*\*/g, "*$1*")
      .replace(/__(.+?)__/g, "*$1*")
      .replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/, (_, t: string) => `*${t.replace(/\*/g, "")}*`)
      .replace(/^(\s*)[-*]\s+/, "$1• ");
    line = line.trimEnd();
    const needsGap = line !== "" && (HEADING.test(line.trim()) || LIST_ITEM.test(line));
    if (needsGap && out.length > 0 && out[out.length - 1] !== "") out.push("");
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Escapes text from outside (AI, PR titles, Jira) so it cannot ping (<!channel>) or hide links (<url|label>). */
export const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
