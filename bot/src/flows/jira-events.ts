/** Jira → work: assigning a ticket to the AI account (by an allowed person) starts the same flow as a Slack mention. */
import { projectByJiraKey } from "../config.ts";
import type { Deps } from "../deps.ts";
import { esc } from "../messages.ts";
import { startRequest } from "./request.ts";

/** Plain text out of an Atlassian Document Format value (or a plain string). */
export function adfToText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text ?? "";
  const inner = (node.content ?? []).map(adfToText).join("");
  return ["paragraph", "heading", "listItem", "codeBlock"].includes(node.type) ? inner + "\n" : inner;
}

export async function onJiraEvent(d: Deps, payload: any): Promise<void> {
  if (payload?.webhookEvent !== "jira:issue_updated") return;
  const toAi = (payload.changelog?.items ?? []).some(
    (i: any) => (i.fieldId === "assignee" || i.field === "assignee") && i.to === d.cfg.jiraAiAccountId,
  );
  if (!toAi) return;
  if (!d.cfg.allowedJiraAccounts.includes(payload.user?.accountId)) return;

  const key: string = payload.issue?.key ?? "";
  const p = projectByJiraKey(d.cfg, key.split("-")[0]);
  if (!p) return;
  if (d.store.requestByJiraKey(key)) return; // already handed over once

  const summary: string = payload.issue?.fields?.summary ?? key;
  const description = adfToText(payload.issue?.fields?.description).trim();
  const ts = await d.slack.post(p.slackChannelId, null, `*지라에서 맡긴 일* · ${key} ${esc(summary)}\n${d.jira.issueUrl(key)}`);
  const r = d.store.createRequest({ project: p.name, channelId: p.slackChannelId, threadTs: ts, jiraKey: key });
  await startRequest(d, p, r, description ? `${summary}\n\n${description}` : summary);
}
