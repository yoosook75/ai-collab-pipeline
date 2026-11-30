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

/** Escapes text from outside (AI, PR titles, Jira) so it cannot ping (<!channel>) or hide links (<url|label>). */
export const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
