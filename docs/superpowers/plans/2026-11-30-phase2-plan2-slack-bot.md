# 2단계 계획 2: 슬랙 봇 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 슬랙 `#deskora`에서 `@AI`로 맡긴 일이 지라 티켓 → AI 작업 → PR → [병합] → [배포 승인]까지 같은 스레드에서 끝나게 하는 연결 봇을 만들고 VPS에 띄운다.

**Architecture:** ai-collab-pipeline 저장소의 `bot/`에 TypeScript(Node 22) 봇을 둔다. 봇은 VPS의 컨테이너 하나로 돈다.
- **슬랙:** 소켓 모드(Bolt)로 받는다.
- **GitHub·지라 이벤트:** 기존 Caddy 443에 경로 `/slackbot/hooks/*`를 추가해 서명을 검증한 뒤 받는다.
- **AI 작업:** 1단계처럼 GitHub Actions에서 돈다. 봇은 GitHub 이슈를 만들고 `repository_dispatch`로 깨우기만 한다.
- **배포:** 계획 1의 `app_deploy.py`를 SSH 강제 명령으로 부른다.
- **기록:** 스레드 ↔ 티켓 ↔ 이슈 ↔ PR ↔ 버튼은 SQLite 하나에 남긴다.

**Tech Stack:**
- 런타임·언어: Node 22, TypeScript, `tsx`
- 슬랙: `@slack/bolt`(소켓 모드)
- GitHub: `@octokit/rest` + `@octokit/auth-app`
- 저장: `better-sqlite3`
- 테스트: `vitest`
- 배포: Docker, Caddy, GitHub Actions(`anthropics/claude-code-action@v1`)

**Spec:** `docs/superpowers/specs/2026-11-30-phase2-slack-jira-design.md` (7장 3~6단계, 5.1~5.7, 5.8의 버튼·슬랙 밖 병합, 5.10, 5.11)

**계획 1 결과물 (이 계획이 그대로 쓴다):**
- `/opt/acp/bin/app_deploy.py --ssh`: `SSH_ORIGINAL_COMMAND="deploy <project> <sha>"`를 받아 JSON 한 줄을 낸다.
  - `result` 값: `deployed | already_deployed | rolled_back | rollback_failed | build_failed | preflight_failed | interrupted | busy | stale | rejected`
- deskora `claude.yml` 규칙: 이슈에 지라 키가 있으면 브랜치 `claude/DSK-12-…`, PR 제목·커밋 맨 앞에 키를 넣는다. 애매한 요청은 `gh issue comment`로 질문한다.
- deskora PR 필수 검사 이름: `server-tests`, `client-checks`, `secret-scan`
- GitHub 앱 `acp-ai-bot-yoosook75`: App ID `5932449`, deskora와 ai-collab-pipeline에 설치되어 있다.

## Global Constraints

- **비밀값:** 슬랙 봇 토큰, 슬랙 앱 토큰, 지라 API 토큰, 지라 봇 이메일, GitHub 앱 키, 웹훅 비밀값.
  - VPS의 `/opt/acp/slackbot/secrets/`(root 600)에서 파일로 읽는다.
  - 로그, 슬랙, 지라, PR, 커밋에 찍지 않는다.
  - 사용자는 `$HOME\.secrets\`로 준다. 지금 있는 파일: `slack_app_token.txt`, `slack_bot_token.txt`, `jira_api_token.txt`, `jira_bot_email.txt`, `acp-ai-bot-yoosook75.2026-11-25.private-key.pem`
- **허용된 사람:** 슬랙 사용자 ID 허용 목록(처음에는 본인 `U0CN02FCGQL`)만 요청하거나 버튼을 누를 수 있다. 지라 담당자 지정도 지정한 사람이 허용 목록의 지라 계정(업무용 `trueway`)일 때만 받는다.
- **요청 신호:** 프로젝트 채널에서 **봇을 멘션한 새 메시지**만 새 요청으로 본다. 멘션 없는 메시지는 무시한다. 스레드 답글은 그 요청의 수정 요청이나 답변으로 본다.
- **자동 병합 없음.** 병합과 배포는 사람이 버튼으로만 한다.
- **[병합]:** 누르는 순간 다시 확인한다. 하나라도 어긋나면 거절하고 이유를 사용자에게만 보여 준다.
  - 허용된 사람인가
  - PR이 열려 있는가
  - 버튼의 head sha가 지금 PR head와 같은가
  - 필수 검사가 모두 success인가
- **[배포 승인]:** 버튼에 커밋이 묶인다. 배포 전에 다시 확인한다.
  - 허용된 사람인가
  - **그 커밋이 "병합된 PR의 병합 커밋"인가** (계획 1 최종 검토의 결정. main 우회 푸시 대비)
  - 확인을 통과하면 `app_deploy.py`를 부른다.
  - `stale`이 나오면 버튼을 "이미 배포에 포함됨"으로 바꾼다.
- **봇이 서버에 시킬 수 있는 일은 하나뿐:** `deploy <project> <sha>`. 강제 명령 SSH 키를 쓰고, docker 소켓은 받지 않는다.
- **새 공개 포트 없음:** 슬랙은 소켓 모드로 받는다. 웹훅은 기존 Caddy `acp.trueway.kr` 아래 `/slackbot/hooks/github`, `/slackbot/hooks/jira`로 받는다. 상태 확인 주소는 `/slackbot/healthz`다.
- **AI 깨우기:** 봇은 GitHub App 토큰으로 이슈를 만들고 `repository_dispatch`(`event_type: slack-request`)로 AI 작업을 깨운다. `@claude` 댓글로 AI를 부르지 않는다. 봇이 쓴 댓글이 AI를 다시 부르는 반복을 막으려는 것이다.
- **지라 상태 이름(DSK):** `해야 할 일`, `진행 중`, `검토 중`, `완료`
  - 할 일 → 진행 중: AI 작업 시작
  - 진행 중 → 검토 중: PR 올라옴
  - 검토 중 → 완료: 배포 끝
  - 사용자가 직접 바꾼 상태는 덮어쓰지 않는다. 봇은 "자기가 기대한 이전 상태"일 때만 옮긴다.
- **지라 사이트:** `https://trueway-hq.atlassian.net`
  - AI 계정: 개인 계정 "불사조될거야". `jira_bot_email.txt`와 `jira_api_token.txt`가 이 계정 것이다.
- **알림 문구 톤(1단계):** `담당자 검토 요청 · DSK-12 제목` / `자동 검사 통과 · 병합 전 검토 필요` / `검사 실패 · DSK-12 제목` / `배포 완료 · deskora 1234567`
- **작업 규칙:** `claude/` 브랜치, 한국어 PR(무엇을/왜/테스트 방법), TDD, main 직접 푸시 금지. 커밋 끝에는 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`를 넣는다. `.github/`, `deploy/`, `docker/` 변경은 이 계획이 명시한 범위만 한다.

## Review Focus

1. **같은 버튼 두 번 클릭, 오래된 버튼 클릭:** 병합과 배포는 정확히 한 번만 일어나야 한다. 두 번째 클릭은 "이미 처리됨"으로 끝나야 한다. → Task 6 `merge twice merges once`, Task 7 `deploy button pressed twice runs deploy once`
2. **위조된 웹훅이나 다른 저장소의 이벤트:** 서명이 틀리거나 연결 목록에 없는 저장소의 이벤트는 아무 부작용 없이 401/무시로 끝나야 한다. → Task 4 `rejects bad signature`, `ignores unknown repo`
3. **봇이 재시작한 뒤 오래된 스레드에서 답글이나 버튼을 누르는 경우:** SQLite 기록으로 이어져야 하고, 기억이 없으면 친절히 거절해야 한다. → Task 2 `survives reopen`, Task 6 `unknown action id is rejected politely`
4. **AI가 PR을 만들지 않고 질문만 남긴 경우, 또는 AI 작업이 실패한 경우:** 스레드에 질문이나 실패가 전달되고, 지라는 `진행 중`에 머물러야 한다. → Task 5 `relays ai question to thread`, `ai run failure posts to thread`
5. **사용자가 지라에서 티켓을 직접 닫거나 옮긴 뒤 봇 이벤트가 오는 경우:** 봇이 상태를 되돌리면 안 된다. → Task 3 `transition only from expected status`

---

## 파일 구조 (ai-collab-pipeline)

| 파일 | 역할 |
|---|---|
| `bot/package.json`, `tsconfig.json`, `vitest.config.ts`, `Dockerfile`, `.dockerignore` | 봇 패키지 |
| `bot/src/config.ts` | 설정·비밀값 읽기, 프로젝트 연결 목록 |
| `bot/src/store.ts` | SQLite 기록 (요청, 버튼) |
| `bot/src/jira.ts` | 지라 API (티켓 생성, 상태 옮기기, 댓글) |
| `bot/src/github.ts` | GitHub API (이슈, dispatch, PR, 검사, 병합, 병합 출처) |
| `bot/src/deployer.ts` | SSH 강제 명령으로 `app_deploy.py` 호출, 결과 JSON 읽기 |
| `bot/src/messages.ts` | 슬랙 문구와 버튼(Block Kit) 만들기 |
| `bot/src/flows/request.ts` | 멘션 → 티켓 → 이슈 → dispatch, 스레드 답글 → 수정·답변 |
| `bot/src/flows/github-events.ts` | PR 생성, 검사 완료, AI 질문, 작업 실패, main 푸시 |
| `bot/src/flows/buttons.ts` | [병합], [배포 승인] |
| `bot/src/flows/jira-events.ts` | 지라 담당자 지정 → 요청 시작 |
| `bot/src/webhooks.ts` | HTTP 서버: 서명 검증, 경로, `/healthz` |
| `bot/src/main.ts` | 조립 (Bolt 앱 + HTTP 서버) |
| `bot/test/*.test.ts` | 테스트 (가짜 Slack·Jira·GitHub·Deployer) |
| `bot/projects.example.json` | 연결 목록 예시 |
| `.github/workflows/bot.yml` | 봇 테스트 + 이미지 빌드(GHCR) |
| `deploy/slackbot/compose.yaml`, `deploy/slackbot/README.md` | VPS 실행 방법 |
| `deploy/server-setup.md` | "슬랙 봇" 절 |

**deskora 저장소:** `.github/workflows/claude.yml`에 `repository_dispatch` 트리거를 더한다(Task 5).

---

### Task 1: 봇 패키지, 설정 읽기

**Files:** `bot/package.json`, `bot/tsconfig.json`, `bot/vitest.config.ts`, `bot/src/config.ts`, `bot/projects.example.json`, `bot/test/config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Project {
    name: string;            // "deskora"
    slackChannelId: string;  // "C0CMSEJPPEH"
    repo: string;            // "yoosook75/vibe-coding-shopping-mall-api"
    jiraKey: string;         // "DSK"
    deployProject: string;   // app_deploy.py 프로젝트 이름 "deskora"
    requiredChecks: string[];// ["server-tests","client-checks","secret-scan"]
    siteUrl: string;         // "https://deskora.twstore.kr/"
  }
  export interface Config {
    projects: Project[];
    allowedSlackUsers: string[];   // ["U0CN02FCGQL"]
    allowedJiraAccounts: string[]; // 업무용 trueway accountId
    jiraBaseUrl: string;           // "https://trueway-hq.atlassian.net"
    jiraAiAccountId: string;       // 불사조 계정 accountId
    githubAppId: number;           // 5932449
    httpPort: number;              // 3000
    dbPath: string;                // "/data/bot.sqlite"
    deploySsh: { host: string; user: string; keyPath: string };
    secrets: { slackBotToken: string; slackAppToken: string; jiraEmail: string; jiraToken: string;
               githubPrivateKey: string; githubWebhookSecret: string; jiraWebhookSecret: string };
  }
  export function loadConfig(configPath: string, secretsDir: string): Config;
  export function projectByChannel(cfg: Config, channelId: string): Project | undefined;
  export function projectByRepo(cfg: Config, repo: string): Project | undefined;
  export function projectByJiraKey(cfg: Config, key: string): Project | undefined;
  ```
  - 설정 파일: `/opt/acp/slackbot/config.json` (비밀 아님)
  - 비밀값 파일 이름: `slack_bot_token`, `slack_app_token`, `jira_email`, `jira_token`, `github_app.pem`, `github_webhook_secret`, `jira_webhook_secret`

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`config.test.ts`, 임시 폴더에 파일을 만들어 읽는다)
  - `loads projects and trims secret files` (BOM과 끝 줄바꿈 제거)
  - `throws naming the missing secret file` (값은 메시지에 없음)
  - `rejects a project missing requiredChecks`
  - `lookup by channel, repo (case-insensitive), jira key`
- [ ] **Step 2:** `cd bot && npx vitest run test/config.test.ts`. Expected: FAIL (모듈 없음)
- [ ] **Step 3:** `config.ts`와 `projects.example.json`(위 deskora 값)을 구현한다.
- [ ] **Step 4:** 같은 명령. Expected: PASS
- [ ] **Step 5:** 커밋 `feat(bot): 봇 패키지와 설정 읽기`

---

### Task 2: 기록 저장소 (SQLite)

**Files:** `bot/src/store.ts`, `bot/test/store.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type RequestState = "started" | "asking" | "pr_open" | "merged" | "deployed" | "failed";
  export interface RequestRow { id: number; project: string; channelId: string; threadTs: string;
    jiraKey: string; issueNumber: number | null; prNumber: number | null; state: RequestState; createdAt: string }
  export type ButtonKind = "merge" | "deploy";
  export type ButtonState = "open" | "done" | "superseded" | "failed";
  export interface ButtonRow { actionId: string; kind: ButtonKind; project: string; requestId: number | null;
    prNumber: number | null; sha: string; state: ButtonState; channelId: string; messageTs: string }
  export class Store {
    constructor(dbPath: string);
    createRequest(r: Omit<RequestRow, "id" | "createdAt" | "issueNumber" | "prNumber" | "state">): RequestRow;
    updateRequest(id: number, patch: Partial<Pick<RequestRow, "issueNumber" | "prNumber" | "state">>): void;
    requestByThread(channelId: string, threadTs: string): RequestRow | undefined;
    requestByIssue(project: string, issueNumber: number): RequestRow | undefined;
    requestByJiraKey(jiraKey: string): RequestRow | undefined;
    requestByPr(project: string, prNumber: number): RequestRow | undefined;
    addButton(b: ButtonRow): void;
    claimButton(actionId: string): ButtonRow | undefined; // open → done 원자적, 이미 처리됐으면 undefined
    setButtonState(actionId: string, state: ButtonState): void;
    openDeployButtons(project: string): ButtonRow[];
    close(): void;
  }
  ```

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - `creates and finds request by thread, issue, jira key, pr`
  - `claimButton is atomic: second claim returns undefined`
  - `survives reopen` (닫고 같은 파일로 다시 열어도 기록이 남음)
  - `openDeployButtons lists only open deploy buttons of that project`
- [ ] **Step 2:** `npx vitest run test/store.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다. `claimButton`은 `UPDATE … SET state='done' WHERE action_id=? AND state='open'`의 변경 행 수로 판단한다. 테이블은 생성자에서 `CREATE TABLE IF NOT EXISTS`로 만든다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): 스레드·티켓·이슈·PR·버튼 기록 저장소`

---

### Task 3: 지라·GitHub·배포 연결부

**Files:** `bot/src/jira.ts`, `bot/src/github.ts`, `bot/src/deployer.ts`, `bot/test/jira.test.ts`, `bot/test/github.test.ts`, `bot/test/deployer.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // jira.ts — fetch를 주입받는다(테스트용)
  export class Jira {
    constructor(baseUrl: string, email: string, token: string, fetchFn?: typeof fetch);
    createIssue(projectKey: string, summary: string, description: string): Promise<string>; // "DSK-12"
    getIssue(key: string): Promise<{ key: string; summary: string; status: string; assigneeAccountId: string | null }>;
    transitionIfIn(key: string, from: string[], to: string): Promise<boolean>; // 지금 상태가 from에 있을 때만
    comment(key: string, text: string): Promise<void>;
    assign(key: string, accountId: string | null): Promise<void>;
  }
  // github.ts — Octokit을 주입받는다
  export interface CheckSummary { state: "success" | "failure" | "pending"; failed: string[] }
  export class GitHub {
    constructor(octokit: OctokitLike);
    createIssue(repo: string, title: string, body: string): Promise<number>;
    comment(repo: string, issueOrPr: number, body: string): Promise<void>;
    dispatch(repo: string, payload: { issue: number; instruction: string; jiraKey: string }): Promise<void>; // event_type "slack-request"
    getPr(repo: string, pr: number): Promise<{ number: number; state: "open" | "closed"; merged: boolean;
      headSha: string; mergeCommitSha: string | null; title: string; htmlUrl: string; headRef: string; body: string }>;
    checks(repo: string, sha: string, required: string[]): Promise<CheckSummary>;
    merge(repo: string, pr: number, sha: string): Promise<{ merged: boolean; sha: string | null; message: string }>; // sha 고정 병합
    isMergedPrCommit(repo: string, sha: string): Promise<{ ok: boolean; prNumbers: number[] }>; // commits/{sha}/pulls, merged && merge_commit_sha==sha
    prsInRange(repo: string, fromSha: string | null, toSha: string): Promise<number[]>; // 배포에 포함된 병합 PR 번호들
  }
  // deployer.ts — 실행기를 주입받는다
  export type DeployResult = "deployed" | "already_deployed" | "rolled_back" | "rollback_failed" | "build_failed"
    | "preflight_failed" | "interrupted" | "busy" | "stale" | "rejected" | "unreachable";
  export interface DeployOutcome { result: DeployResult; sha: string; previous: string | null; detail: string }
  export class Deployer {
    constructor(ssh: { host: string; user: string; keyPath: string }, exec?: ExecFn);
    deploy(project: string, sha: string): Promise<DeployOutcome>; // ssh … "deploy <project> <sha>"
  }
  ```

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - jira
    - `createIssue posts to /rest/api/3/issue with basic auth and returns key`
    - `transition only from expected status` (지금 상태가 `완료`면 `진행 중`으로 옮기지 않고 false)
    - `transition uses the transition whose target status name matches`
    - `never puts token in thrown error message`
  - github
    - `checks: all required success → success`
    - `missing required check → pending`
    - `any failure → failure with names`
    - `merge passes sha`
    - `isMergedPrCommit false for direct push (no PR) and for unmerged PR`
    - `dispatch sends event_type slack-request with payload`
  - deployer
    - `parses last JSON line`
    - `non-JSON or ssh failure → unreachable`
    - `rejects sha not 40-hex before running ssh`
    - `command is exactly deploy <project> <sha>`
- [ ] **Step 2:** `npx vitest run test/jira.test.ts test/github.test.ts test/deployer.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다. 배포 SSH 명령은 아래와 같다.
  ```
  ssh -i <key> -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes <user>@<host> "deploy <project> <sha>"
  ```
  타임아웃은 15분이다. 지라 상태 이동은 `GET /transitions`에서 `to.name`이 목표 상태와 같은 것을 쓴다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): 지라·GitHub·배포 연결부`

---

### Task 4: 웹훅 수신 HTTP 서버

**Files:** `bot/src/webhooks.ts`, `bot/test/webhooks.test.ts`

**Interfaces:**
- Consumes: `Config`, `projectByRepo`
- Produces:
  ```ts
  export interface WebhookHandlers {
    github(event: string, payload: any, project: Project): Promise<void>;
    jira(payload: any): Promise<void>;
  }
  export function createServer(cfg: Config, handlers: WebhookHandlers): import("node:http").Server;
  ```
  - `POST /slackbot/hooks/github`: `X-Hub-Signature-256`을 HMAC-SHA256으로 검증한다(`timingSafeEqual`). 이벤트는 `X-GitHub-Event`에서 읽는다.
  - `POST /slackbot/hooks/jira?secret=<jiraWebhookSecret>`: 지라 Cloud 웹훅은 서명 대신 URL 비밀값으로 검증한다. 상수 시간으로 비교한다.
  - `GET /slackbot/healthz`: `200 ok`
  - 본문이 1 MB를 넘으면 413.
  - 처리기는 응답을 먼저 보낸 뒤(202) 비동기로 돈다. 처리기 오류는 로그만 남긴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - `rejects bad signature` (401, 처리기 안 부름)
  - `accepts good signature and calls github handler with project`
  - `ignores unknown repo` (202, 처리기 안 부름)
  - `jira wrong secret → 401`
  - `healthz 200`
  - `oversized body 413`
- [ ] **Step 2:** `npx vitest run test/webhooks.test.ts`. Expected: FAIL
- [ ] **Step 3:** `node:http`로 구현한다(프레임워크 없음).
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): 서명 검증하는 웹훅 수신 서버`

---

### Task 5: 요청 흐름 (멘션 → 티켓 → AI), 수정 요청·되묻기, GitHub 이벤트 + deskora 트리거

**Files:**
- `bot/src/messages.ts`, `bot/src/flows/request.ts`, `bot/src/flows/github-events.ts`, `bot/test/request.test.ts`, `bot/test/github-events.test.ts`
- deskora `.github/workflows/claude.yml` (deskora 저장소의 `claude/` 브랜치, PR)

**Interfaces:**
- Consumes: Task 1~3
- Produces:
  ```ts
  export interface SlackLike { post(channel: string, threadTs: string | null, text: string, blocks?: unknown[]): Promise<string>; // ts
    update(channel: string, ts: string, text: string, blocks?: unknown[]): Promise<void>;
    ephemeral(channel: string, user: string, text: string): Promise<void>; }
  export interface Deps { cfg: Config; store: Store; jira: Jira; github: GitHub; deployer: Deployer; slack: SlackLike }
  // request.ts
  export async function onMention(d: Deps, e: { channel: string; user: string; ts: string; threadTs?: string; text: string }): Promise<void>;
  export async function onThreadReply(d: Deps, e: { channel: string; user: string; threadTs: string; text: string; botMentioned: boolean }): Promise<void>;
  export async function startRequest(d: Deps, p: Project, r: RequestRow, instruction: string): Promise<void>; // Task 8도 씀
  // github-events.ts
  export async function onGithubEvent(d: Deps, event: string, payload: any, p: Project): Promise<void>;
  // messages.ts
  export function mergeButton(actionId: string): unknown[]; export function deployButton(actionId: string, sha: string): unknown[];
  export function stripMention(text: string): string;
  ```
  - **`onMention`:** 허용 목록·연결 채널을 확인한다. 스레드 안의 멘션은 `onThreadReply`로 넘긴다.
    1. 스레드에 `👀 접수했어요`를 단다.
    2. `jira.createIssue(DSK, 요약 60자, 원문+슬랙 링크)`로 티켓을 만든다.
    3. `store.createRequest`로 기록한다.
    4. `startRequest`를 부른다. 지라 생성이나 이슈 생성이 실패하면 스레드에 실패 이유를 달고 끝낸다.
  - **`startRequest`:**
    1. GitHub 이슈를 만든다. 제목 `DSK-12 요약`, 본문에 지라 링크와 원문.
    2. `dispatch`로 AI를 깨운다.
    3. 지라를 `해야 할 일 → 진행 중`으로 옮긴다.
    4. 스레드에 `DSK-12 등록 · AI 작업 시작`을 단다.
  - **`onThreadReply`:**
    - 요청 기록이 없으면 무시한다.
    - 허용되지 않은 사람이면 `ephemeral`로 거절한다.
    - 상태가 `asking`이면 이슈에 답변 댓글을 달고 dispatch를 다시 보낸다. `instruction`은 "사용자 답변: …"이고, 상태는 `started`로 바꾼다.
    - 상태가 `pr_open`이면 PR에 수정 요청 댓글을 달고 dispatch를 다시 보낸다(`issue`=PR 번호). 스레드에 `수정 작업 시작`을 단다.
    - 상태가 `merged`·`deployed`이면 `ephemeral`로 "새 요청은 채널에 @AI로 해주세요"라고 안내한다.
  - **`onGithubEvent`:**
    - `pull_request.opened` (작성자가 봇 앱, 제목이나 브랜치에 지라 키): 키로 요청을 찾는다.
      - `prNumber`를 기록하고 상태를 `pr_open`으로 바꾼다.
      - 지라를 `진행 중 → 검토 중`으로 옮긴다.
      - 스레드에 PR 링크와 `검사 중`을 단다.
    - `check_suite.completed` / `workflow_run.completed` (`head_sha`가 요청 PR의 head):
      - `checks()`가 `success`면 `자동 검사 통과 · 병합 전 검토 필요`와 [병합] 버튼을 단다(버튼 sha = head).
      - `failure`면 `검사 실패 · 실패한 검사: …`를 단다.
      - `pending`이면 아무것도 하지 않는다.
      - 같은 sha에는 한 번만 단다. 버튼 기록이 있으면 건너뛴다.
    - `pull_request.synchronize`: 그 PR의 열린 merge 버튼을 `superseded`로 바꾸고, 슬랙 메시지를 `새 커밋이 올라와 다시 검사 중`으로 고친다.
    - `issue_comment.created` (작성자가 봇 앱, 요청 이슈, 본문에 `?` 또는 `질문`): 질문을 스레드에 옮긴다. 상태는 `asking`으로 바꾼다.
    - `workflow_run.completed` (워크플로 `claude`, 실패, dispatch로 시작된 요청): 스레드에 `AI 작업 실패`와 실행 링크를 단다. 지라는 그대로 둔다.
    - `push` (main): 아래는 Task 7에서 처리한다.
  - **deskora `claude.yml`:**
    1. `repository_dispatch: types: [slack-request]` 트리거를 더한다.
    2. 이 이벤트일 때 `if`는 `github.event.client_payload.issue`가 있는지만 본다. 발신자는 저장소 쓰기 권한이 있는 토큰이어야 하므로 따로 확인하지 않는다.
    3. `anthropics/claude-code-action@v1`에 `prompt:`를 준다.
       ```
       이슈 #<issue> 작업. 지라 <jiraKey>. 지시: <instruction>
       ```
       나머지 규칙(키 규칙, 질문 규칙)은 지금 append-system-prompt를 그대로 쓴다.
    4. `TARGET_NUM`도 `client_payload.issue`에서 받는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (가짜 Slack·Jira·GitHub, 실제 Store는 `:memory:`)
  - request
    - `mention from allowed user creates ticket, issue, dispatch, moves to 진행 중`
    - `message without mention is ignored`
    - `mention from other user → ephemeral refusal, nothing created`
    - `mention in unmapped channel is ignored`
    - `jira failure posts reason and creates nothing on github`
    - `thread reply while asking → issue comment + dispatch, state started`
    - `thread reply while pr_open → pr comment + dispatch with pr number`
    - `reply in unknown thread ignored`
  - github-events
    - `pr opened by bot links by jira key, moves 검토 중`
    - `checks success posts merge button once per sha`
    - `checks failure lists failed checks`
    - `synchronize supersedes open merge button`
    - `relays ai question to thread`
    - `ai run failure posts to thread`
    - `pr from a human (not bot) is ignored`
- [ ] **Step 2:** `npx vitest run test/request.test.ts test/github-events.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): 슬랙 요청 → 지라 티켓 → AI 작업, 수정 요청·되묻기, PR·검사 알림`
- [ ] **Step 6: deskora `claude.yml`을 바꾼다.** 브랜치는 `claude/slack-dispatch`, PR을 연다. YAML이 문법상 맞는지 확인한다. 검사가 통과하면 사용자에게 병합을 요청한다.

---

### Task 6: [병합] 버튼

**Files:** `bot/src/flows/buttons.ts`, `bot/test/merge.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function onButton(d: Deps, e: { actionId: string; user: string; channel: string; messageTs: string }): Promise<void>;
  ```
- 병합 순서:
  1. `claimButton`에 실패하면 `ephemeral: 이미 처리됐어요`로 끝낸다.
  2. 허용된 사람인지 확인한다.
  3. `getPr`로 PR이 열려 있고 `headSha == button.sha`인지 확인한다.
  4. `checks(head)`가 `success`인지 확인한다.
  5. `merge(repo, pr, sha)`로 병합한다.
  6. 성공하면 버튼 메시지를 `병합됨 · <@user> · 시각`으로 바꾸고, 요청 상태를 `merged`로 바꾼다. [배포 승인] 버튼은 `push` 이벤트가 오면 단다(Task 7).
  7. 확인에 실패하면 버튼 상태를 `open`으로 되돌린다(`superseded` 경우는 제외). 이유는 `ephemeral`로 알린다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - `merge twice merges once`
  - `other user cannot merge (button stays open)`
  - `head moved since button → refused, superseded`
  - `checks pending or failed → refused, stays open`
  - `closed pr → refused`
  - `unknown action id is rejected politely`
  - `merge api failure → button open again, reason shown`
- [ ] **Step 2:** `npx vitest run test/merge.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): [병합] 버튼 — 누르는 순간 커밋·검사·사람 재확인`

---

### Task 7: main 푸시 → [배포 승인] 버튼 → 배포

**Files:** Modify `bot/src/flows/github-events.ts`, `bot/src/flows/buttons.ts`; Test `bot/test/deploy.test.ts`

**Interfaces:**
- Consumes: `Deployer.deploy`, `GitHub.isMergedPrCommit`, `GitHub.prsInRange`, `Store.openDeployButtons`
- **`push`(ref `refs/heads/main`):**
  1. `isMergedPrCommit(after)`로 PR 병합 커밋인지 확인한다.
     - 아니면 채널에 `main 직접 푸시 감지 · 배포 버튼 없음`을 올리고 끝낸다.
  2. 맞으면 그 PR의 요청 스레드(있으면)에 올린다. 요청이 없으면(슬랙 밖에서 병합) 채널 새 메시지로 올린다. 내용은 `배포 대기 · deskora <sha7> (PR #n)`과 [배포 승인] 버튼(sha = after)이다.
  3. 이전에 열려 있던 배포 버튼은 그대로 둔다. 눌렀을 때 `stale` 처리된다.
- **[배포 승인]:**
  1. `claimButton`과 허용된 사람을 확인한다.
  2. `isMergedPrCommit(sha)`를 다시 확인한다. 아니면 거절한다.
  3. 스레드에 `배포 시작 · <sha7>`을 단다.
  4. `deployer.deploy(project, sha)`로 배포한다.
  5. 결과에 따라 처리한다.
     - `deployed`:
       - 스레드에 `배포 완료 · deskora <sha7>`과 사이트 링크를 단다.
       - `prsInRange(previous, sha)`로 배포에 포함된 PR들을 구한다. 그 PR들의 요청을 `deployed`로 바꾸고, 지라를 `검토 중 → 완료`로 옮긴다.
       - 같은 프로젝트에서 이 sha보다 오래된 열린 배포 버튼은 `superseded`로 바꾸고, 메시지를 `이미 배포에 포함됨`으로 고친다.
     - `already_deployed`, `stale`: 버튼을 `이미 배포에 포함됨`으로 바꾼다.
     - `busy`: 버튼을 `open`으로 되돌리고 `다른 배포 진행 중, 잠시 뒤 다시`로 안내한다.
     - `rejected`, `preflight_failed`, `build_failed`, `rolled_back`: 버튼을 `failed`로 바꾸고, 스레드에 결과와 `detail`을 단다. 사이트는 그대로이거나 되돌려진 상태라고 적는다.
     - `rollback_failed`, `interrupted`, `unreachable`: 스레드에 `🚨 바로 확인 필요`를 단다. 버튼은 `failed`로 바꾼다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - `push of merged pr commit posts deploy button in request thread`
  - `push from outside slack posts in channel`
  - `direct push posts warning without button`
  - `deploy button pressed twice runs deploy once`
  - `deployed moves included tickets to 완료 and supersedes older buttons`
  - `stale shows 이미 배포에 포함됨`
  - `busy reopens button`
  - `non-merged commit refused before ssh`
  - `rollback_failed posts urgent message`
- [ ] **Step 2:** `npx vitest run test/deploy.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): main 병합 → [배포 승인] → 배포, 포함된 티켓 완료 처리`

---

### Task 8: 지라에서 직접 맡기기

**Files:** `bot/src/flows/jira-events.ts`, `bot/test/jira-events.test.ts`

**Interfaces:**
- Consumes: `startRequest`(Task 5), `projectByJiraKey`
- 지라 웹훅 `jira:issue_updated`이고 changelog에 `assignee`가 AI 계정(`jiraAiAccountId`)으로 바뀐 경우를 처리한다.
  1. 바꾼 사람(`user.accountId`)이 `allowedJiraAccounts`에 있는지 확인한다.
  2. 그 티켓의 요청 기록이 이미 있으면 무시한다(중복 방지).
  3. 채널에 새 메시지를 올린다. `지라에서 맡긴 일 · DSK-12 제목`과 티켓 링크를 넣는다. 그 ts로 요청을 만든다.
  4. `startRequest(티켓 제목 + 설명)`을 부른다. 이후에는 슬랙 스레드로 이어진다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**
  - `assigning to ai account starts request with new slack thread`
  - `assignment by non-allowed account ignored`
  - `assignment to someone else ignored`
  - `second assignment of same ticket ignored`
- [ ] **Step 2:** `npx vitest run test/jira-events.test.ts`. Expected: FAIL
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat(bot): 지라 담당자를 AI로 지정하면 작업 시작`

---

### Task 9: 조립, 이미지, CI

**Files:** `bot/src/main.ts`, `bot/Dockerfile`, `bot/.dockerignore`, `.github/workflows/bot.yml`, `bot/test/main.test.ts`

**Interfaces:**
- `main.ts`는 아래를 연결한다.
  - `loadConfig(process.env.BOT_CONFIG ?? "/config/config.json", process.env.BOT_SECRETS ?? "/secrets")`
  - Bolt `App({ token, appToken, socketMode: true })`
  - `app_mention` → `onMention`
  - `message`(스레드 답글, 봇 메시지 제외) → `onThreadReply`
  - `app.action(/^(merge|deploy):/)` → `ack()` 후 `onButton`
  - `createServer(cfg, { github: onGithubEvent, jira: onJiraEvent })`
  - SIGTERM을 받으면 정상 종료한다.
- `Dockerfile`: `node:22-alpine`, 비루트 사용자로 실행, `openssh-client` 포함, `/data` 볼륨.
- `bot.yml`:
  - `pull_request`(경로 `bot/**`)일 때 `npm ci && npx tsc --noEmit && npx vitest run`
  - `push` main(경로 `bot/**`)일 때 `ghcr.io/yoosook75/acp-slackbot:<sha>`와 `:latest`를 빌드하고 푸시
  - `permissions: packages: write`는 그 잡에만 준다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** `main.test.ts`
  - `wires handlers: mention, thread message, button, webhooks` (Bolt와 서버를 가짜로 주입. `main.ts`는 `buildApp(deps)`를 export한다)
  - `bot's own messages are ignored`
- [ ] **Step 2:** `npx vitest run`. Expected: 새 테스트 FAIL
- [ ] **Step 3:** 구현한다. 로컬에서 `docker build bot`이 성공해야 한다(가능하면 VPS에서 확인).
- [ ] **Step 4:** `npx tsc --noEmit && npx vitest run`. Expected: 모두 PASS
- [ ] **Step 5:** 커밋하고 PR을 연다(`claude/slackbot`). PR에서 `bot.yml`이 통과하는지 확인한다.

---

### Task 10: VPS 설치·연결·실제 흐름 확인

**Files:** `deploy/slackbot/compose.yaml`, `deploy/slackbot/README.md`, `deploy/server-setup.md` ("슬랙 봇" 절)
- VPS(커밋 안 함): `/opt/acp/slackbot/{config.json,secrets/,data/}`, Caddyfile, 배포 계정 `acp-appdeploy`, sudoers

**Steps:**
- [ ] **Step 1: 배포용 SSH 계정과 강제 명령을 만든다.**
  - 사용자 `acp-appdeploy`(셸 로그인 불가 아님, 비밀번호 없음)를 만든다.
  - `authorized_keys`에 넣는다.
    ```
    restrict,from="172.16.0.0/12",command="sudo -n /usr/bin/python3 /opt/acp/bin/app_deploy.py --ssh" <봇 공개키>
    ```
  - `/etc/sudoers.d/acp-appdeploy`를 만든다. **이 명령 하나만** 허용하고 `env_keep += "SSH_ORIGINAL_COMMAND"`, `SETENV` 없이 둔다.
    ```
    Defaults:acp-appdeploy env_keep += "SSH_ORIGINAL_COMMAND"
    acp-appdeploy ALL=(root) NOPASSWD: /usr/bin/python3 /opt/acp/bin/app_deploy.py --ssh
    ```
  - `visudo -c`로 확인한다.
  - Expected: 봇 키로 `ssh acp-appdeploy@<host> "deploy deskora <지금 sha>"`를 보내면 `already_deployed`가 나온다. `"ls"`를 보내면 `rejected`가 나온다.
- [ ] **Step 2: 비밀값과 설정을 둔다.**
  - `$HOME\.secrets`의 파일을 `/opt/acp/slackbot/secrets/`(root 600, 컨테이너 사용자만 읽기)로 옮긴다.
  - 웹훅 비밀값 두 개(`github_webhook_secret`, `jira_webhook_secret`)는 VPS에서 `openssl rand -hex 32`로 만든다.
  - `config.json`에 넣을 값:
    - 슬랙 사용자: `U0CN02FCGQL`
    - 지라 계정 accountId 두 개: 업무용, AI. 지라 API `/myself`와 `/users/search`로 얻는다.
    - 채널: `C0CMSEJPPEH`
- [ ] **Step 3: compose로 띄운다.**
  - 이미지: `ghcr.io/yoosook75/acp-slackbot:<sha>`. 공개 저장소의 패키지라 공개로 둔다. 비공개라면 VPS에 읽기 전용 토큰으로 로그인한다.
  - 네트워크: `acp-edge`
  - 볼륨: `/opt/acp/slackbot/data`
  - `restart: unless-stopped`
  - 컨테이너 이름: `acp-slackbot`
  - `extra_hosts: host.docker.internal:host-gateway`
- [ ] **Step 4: Caddy에 경로를 추가한다.**
  - 백업을 만든 뒤, `acp.trueway.kr` 블록 **맨 위**에 `handle /slackbot/* { reverse_proxy acp-slackbot:3000 }`를 넣는다.
  - `caddy validate`를 통과하면 reload한다.
  - Expected: `curl https://acp.trueway.kr/slackbot/healthz` → `ok`. acp 사이트도 200 그대로.
- [ ] **Step 5: 웹훅을 등록한다.**
  - deskora 저장소 웹훅: `https://acp.trueway.kr/slackbot/hooks/github`, JSON, 비밀값. 이벤트는 `pull_request`, `check_suite`, `workflow_run`, `issue_comment`, `push`.
  - 지라 웹훅: 사용자가 업무용 계정으로 지라 설정 → 시스템 → 웹훅에서 등록한다. 주소는 `…/hooks/jira?secret=<값>`, 이벤트는 "이슈 업데이트됨", JQL은 `project = DSK`. 비밀값 주소는 VPS 파일에서 읽어 사용자 화면에만 보여 주거나, 지라 REST `/rest/webhooks/1.0/webhook`로 등록한다.
- [ ] **Step 6: 가동 감시를 붙인다.** 1단계 `EXTRA_UPTIME_URLS` 비밀값에 `https://acp.trueway.kr/slackbot/healthz`를 더한다. 사용자 확인 뒤 `gh secret set`으로 넣는다.
- [ ] **Step 7: 실제 흐름을 확인한다.** 사용자와 함께 진행한다.
  1. `#deskora`에 `@AI README 맨 위에 프로젝트 한 줄 소개 추가해줘`를 보낸다.
     - 스레드에 접수와 `DSK-1 등록 · AI 작업 시작`이 달려야 한다.
     - 지라 DSK-1이 `진행 중`이어야 한다.
     - deskora에 이슈가 생기고 AI 실행이 시작돼야 한다.
  2. PR이 올라오면 스레드에 링크가 달려야 하고, 지라는 `검토 중`이어야 한다.
  3. 검사가 끝나면 [병합] 버튼이 달려야 한다. 스레드에 "문장 끝에 마침표 빼줘"라고 답해서, 같은 PR에 커밋이 추가되고 버튼이 다시 달리는지 확인한다.
  4. [병합]을 누르면 병합돼야 하고, 이어서 [배포 승인] 버튼이 달려야 한다.
  5. [배포 승인]을 누르면 `배포 완료`가 나와야 한다. 지라 DSK-1은 `완료`, 사이트는 200이어야 한다.
  6. 지라에서 새 티켓 DSK-2를 만들고 담당자를 "불사조될거야"로 지정한다. 슬랙에 새 스레드가 생기고 같은 흐름이 시작돼야 한다.
  7. 같은 [병합] 버튼을 다시 누르면 `이미 처리됐어요`가 나와야 한다.
- [ ] **Step 8: 문서를 쓰고 PR을 연다.**
  - `deploy/server-setup.md`의 "슬랙 봇" 절에 쓸 것:
    - 무엇을 하는지
    - 파일 위치
    - 비밀값 목록
    - 강제 명령·sudoers
    - 재시작·업데이트 방법(이미지 태그를 바꾸고 `compose up -d`. 봇은 스스로 배포하지 않음)
    - 되돌리기
  - README에 2단계 흐름 그림을 한 단락 추가한다.

---

## 완료 기준

- `#deskora`의 `@AI` 요청 하나가 아래 과정을 같은 스레드에서 모두 거친다.
  - 지라 티켓
  - AI PR
  - 검사 결과
  - 스레드 수정 요청
  - [병합]
  - [배포 승인]
  - 배포 완료와 지라 `완료`
- 지라에서 담당자를 AI로 지정해도 같은 흐름이 시작된다.
- 버튼을 두 번 누르거나 오래된 버튼을 눌러도 병합이나 배포가 한 번만, 맞는 커밋으로만 일어난다.
- 봇이 멈추면 1단계 가동 감시가 ops로 알린다.
