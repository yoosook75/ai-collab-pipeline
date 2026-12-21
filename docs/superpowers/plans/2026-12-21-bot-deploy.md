# 봇 반영 자동화 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GitHub-approved job swaps the `acp-slackbot` image on VPS 4 through a forced-command SSH key, checks it, and rolls back automatically.

**Architecture:** `bot.yml` gains an approval notice and a `deploy` job in environment `bot`; the job sends `deploy-bot <sha>` to `acp-deploy@VPS 4`, whose key runs only `/opt/acp/bin/bot_deploy.py --ssh`. The script (stdlib Python, shaped like `deploy/ops/app_deploy.py`) locks, refuses while deskora deploys, pulls, `compose up -d`, health-checks, and rolls back.

**Tech Stack:** Python 3 stdlib + unittest, GitHub Actions, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-21-bot-deploy-design.md`

## Global Constraints

- Command accepted: exactly `deploy-bot <40 lowercase hex>`; anything else → `rejected`.
- Image: `ghcr.io/yoosook75/acp-slackbot:<sha>`; compose file `/opt/acp/slackbot/compose.yaml`; container `acp-slackbot`; env var `BOT_IMAGE`.
- State and own lock: `/var/lib/acp-botdeploy/` (`state.json`, `bot.lock`). deskora lock: `/run/acp-deploy/deskora.lock` (root 644; open read-only, shared non-blocking lock).
- Health, all within 90 s: state `running` and restart count unchanged; log since the swap has `[bot] 시작:`; `docker exec acp-slackbot node -e <fetch http://localhost:3000/slackbot/healthz>` exits 0; if the old container's log had `#manager 켜짐`, the new one has it too.
- Results: `deployed | already_deployed | rolled_back | rollback_failed | busy | rejected`; one JSON line `{"result","sha","previous","detail"}`; exit 0 for deployed/already_deployed, 75 for busy, 1 otherwise.
- Busy message (deskora): `deskora 배포 중이라 봇을 바꾸지 않았습니다. 배포가 끝난 뒤 다시 실행해 주세요.`
- Never print container logs or secrets; only whether the lines were found.
- No server change, GitHub environment or secret in this plan: install is a separate owner approval.

## Review Focus

- A Slack-connected bot that crash-loops after "[bot] 시작:" (restart count rises after the start line) must count as unhealthy → test `test_restart_count_rising_is_unhealthy` (Task 1).
- The old container missing entirely (first run, or it was removed) → deploy proceeds, `previous` is null, failure cannot roll back and says `rollback_failed` → test `test_no_previous_container` (Task 1).
- A log from the *old* container must not satisfy the start-line check → logs are read with `--since <swap time>` → asserted in `test_health_reads_logs_since_swap` (Task 1).
- `docker pull` failing for a sha not built on main → `rejected`, nothing restarted → `test_pull_failure_rejects_without_restart` (Task 1).
- SSH hangup during the run must not kill the swap halfway → `--ssh` ignores SIGHUP like `app_deploy.py` (Task 1, `main`).

---

### Task 1: `bot_deploy.py` and its tests

**Files:**
- Create: `deploy/ops/bot_deploy.py`, `deploy/ops/test_bot_deploy.py`
- Modify: `.github/workflows/ci.yml` (job `script-tests`: add `- run: python -m unittest deploy/ops/test_app_deploy.py deploy/ops/test_env_watch.py deploy/ops/test_php_secpatch.py deploy/ops/test_bot_deploy.py`)

**Interfaces (produces):**
- `parse_command(text: str | None) -> str` (the sha) — raises `ValueError`.
- `deploy(sha: str, run=run_cmd, sleep=time.sleep, lock_dir="/var/lib/acp-botdeploy", deskora_lock="/run/acp-deploy/deskora.lock", tries=18, wait=5) -> dict` (the JSON result).
- `main(argv=None, environ=None, run=run_cmd, **kwargs) -> int`.
- `run(cmd: list[str]) -> tuple[int, str]` returns stdout+stderr joined (logs go to both streams).

- [ ] **Step 1: Write failing tests** with a `FakeDocker(run)` that answers `docker inspect -f {{.Config.Image}}`, `docker inspect -f '{{.State.Status}} {{.RestartCount}}'`, `docker logs [--since T] acp-slackbot`, `docker pull`, `env BOT_IMAGE=… docker compose -f … up -d`, `docker exec acp-slackbot node -e …` from scripted answers, and records commands. Tests:
  - `test_parse_accepts_only_deploy_bot_and_full_sha` (rejects short sha, uppercase, extra words, `deploy deskora <sha>`, empty, None)
  - `test_deploys_and_records_state` → `deployed`, state.json `{"sha": NEW, "previous": OLD}`, compose up called with `BOT_IMAGE=ghcr.io/yoosook75/acp-slackbot:NEW`
  - `test_same_image_is_already_deployed` → no pull, no up
  - `test_pull_failure_rejects_without_restart`
  - `test_busy_when_deskora_deploys` (hold an exclusive flock on a temp deskora lock) → `busy`, exact busy message, no pull
  - `test_busy_when_another_bot_deploy_runs`
  - `test_unhealthy_rolls_back` (healthz never 0) → up called again with OLD image, result `rolled_back`
  - `test_rollback_that_fails_is_rollback_failed`
  - `test_manager_switched_off_rolls_back` (old log has `#manager 켜짐`, new start line lacks it)
  - `test_restart_count_rising_is_unhealthy`, `test_no_previous_container`, `test_health_reads_logs_since_swap`
  - `test_main_ssh_mode_reads_original_command_and_prints_one_json_line`; exit codes 0/75/1
  - `test_output_never_contains_log_text` (fake log contains `xoxb-secret`; it is absent from the JSON)
- [ ] **Step 2: Run** `python -m unittest deploy/ops/test_bot_deploy.py` — Expected: errors, module missing.
- [ ] **Step 3: Implement** `deploy/ops/bot_deploy.py` to the interfaces above; locks as in `app_deploy.acquire_lock` (fcntl; skip gracefully where fcntl is missing only in tests on Windows via the same msvcrt fallback); `sleep` injected so tests do not wait.
- [ ] **Step 4: Run** the same command — Expected: OK; then the four-file CI command — Expected: OK.
- [ ] **Step 5: Commit** `feat(ops): 봇 반영 스크립트 bot_deploy.py`.

### Task 2: Workflow job and docs

**Files:**
- Modify: `.github/workflows/bot.yml` — after `image`: job `approval-notice` (needs image; notify `channel: dev`, `level: warn`, title `봇 반영 승인 대기: ${{ github.sha }}`, summary `링크에서 'Review deployments' → bot 승인`), job `deploy` (needs image; `environment: bot`; `concurrency: {group: deploy-bot, cancel-in-progress: false}`; secrets `BOT_DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_PORT || '22'`, `DEPLOY_KNOWN_HOSTS`; SSH like `deploy.yml` production, command `deploy-bot $GITHUB_SHA`, key file removed before any later step; then notify: success → dev `봇 반영 완료: <sha>`; failure → ops `critical`, title `봇 반영 실패: <sha>`, summary with the JSON result line and the manual rollback command from the spec).
- Modify: `deploy/server-setup.md` (new section "봇 반영 자동화": install steps from the spec, result table, manual rollback), `docs/operations/secrets.md` (environment `bot` row: `BOT_DEPLOY_SSH_KEY` and the three host values), `deploy/slackbot/compose.yaml` header comment (updates now go through the `bot` approval).
- Test: `deploy/ops/test_bot_deploy.py` — `WorkflowShape`: `bot.yml` has job `deploy` with `environment: bot`, `needs: image`, the exact ssh command string `deploy-bot $GITHUB_SHA`, `rm -f ~/.ssh/` before step end, and only runs on push (`if: github.event_name == 'push'`).

- [ ] **Step 1–4:** failing `WorkflowShape` test → edit files → PASS.
- [ ] **Step 5: Commit** `feat(bot): 승인 뒤 봇 반영 작업`.

### Task 3: Finish

- [ ] Whole-branch review (opus subagent), fix Critical/Important with a failing test first, `python -m unittest …` + `cd bot && npx vitest run` untouched, push, Korean PR (무엇을/왜/테스트 방법) naming the separate install approval. No merge, no server change.
