# 2단계 계획 1: deskora 기본기 + 배포 구조 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** deskora 저장소에 1단계의 PR 자동 검사·AI 작업·AI 리뷰를 넣고, VPS에 "이 프로젝트를 이 main 커밋으로 배포(실패 시 되돌림)" 하나만 하는 배포 스크립트를 만들어 손으로 실행해 확인한다.

**Architecture:** 두 저장소에 걸친다. deskora 저장소(`yoosook75/vibe-coding-shopping-mall-api`)에는 1단계 `.github/` 구조를 Node용 검사로 바꿔 옮긴다. 배포 스크립트는 1단계 운영 스크립트들처럼 ai-collab-pipeline의 `deploy/ops/`에 Python으로 두고(테스트는 `unittest` + 가짜 실행기), VPS의 `/opt/acp/bin/`에 설치한다. 코드는 VPS에서 저장소 하나에 한정된 **읽기 전용 배포 키**로 가져온다.

**Tech Stack:** GitHub Actions(`anthropics/claude-code-action@v1`, `actions/create-github-app-token@v3`, `gitleaks/gitleaks-action@v3`), Node 22, MongoDB 7(replica set), Python 3.12 표준 라이브러리, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-11-30-phase2-slack-jira-design.md` (이 계획은 7장 1~2단계 = 5.8 배포, 5.9 저장소 구성. 3~6단계 봇은 계획 2에서 따로 쓴다.)

**작업 위치:**
- deskora 로컬 클론: `C:\Users\yschu\AppData\Local\Temp\claude\389aa7898c1a5365\290ffb40-875e-4274-9366-38062e4b0aad\scratchpad\dkrepo`. 원격은 `yoosook75/vibe-coding-shopping-mall-api`, 기본 브랜치는 `main`.
- ai-collab-pipeline: `D:\ClaudeProjects\ai-collab-pipeline`
- VPS 접속: `ssh -i ~/.ssh/claude_vps claude-setup@46.250.254.239` (sudo 가능)

## Global Constraints

- **비밀값:** 채팅·커밋·로그에 찍지 않는다. 사용자가 `$HOME\.secrets\*.txt`에 넣은 값을 `gh secret set`이나 VPS 600 파일로 옮긴다. ai-collab-pipeline은 공개 저장소다(서버 IP, 비밀값 커밋 금지).
- **브랜치:** 두 저장소 모두 작업은 `claude/` 브랜치 → PR → 사용자 병합이다. main 직접 푸시 금지. PR 본문은 한국어로 **무엇을 / 왜 / 테스트 방법**을 쓰고 `🤖 Generated with [Claude Code](https://claude.com/claude-code)`로 끝낸다. 커밋 끝에는 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`를 넣는다.
- **deskora의 GitHub 제약:** 비공개 저장소 + 무료 계정이라 브랜치 보호와 environment 승인을 쓸 수 없다. 이 계획은 그걸 대신하려 하지 않는다(병합은 사람이 한다. 봇 쪽 확인은 계획 2).
- **자동 병합 없음.** **AI 작업 잡에는 서버·배포 비밀값을 주지 않는다.**
- **Claude 인증:** `CLAUDE_CODE_OAUTH_TOKEN`(구독 토큰). API 키를 만들지 않는다.
- **`@claude` 실행 조건:** `author_association`이 `OWNER` 또는 `COLLABORATOR`일 때만. 이번 계획에서 이 조건을 넓히지 않는다(봇 트리거는 계획 2).
- **VPS에만 있는 파일:** `compose.override.yaml`(추적 안 됨), `server/.env`(ignore됨), `../nginx-perf.conf`, `../mongo-keyfile`은 **배포가 지우거나 덮어쓰지 않는다**. `git clean`은 절대 쓰지 않는다.
- **배포 대상 고정:** 배포는 `origin/main`에 포함된 40자리 커밋만 받는다. 이미 배포된 것보다 오래된 커밋은 거절한다(되돌리기는 실패 시 자동 되돌림만 한다).
- **새 공개 포트를 열지 않는다.** 서버 보안 패치 원칙(버전업 없이 보안 패치만)은 유지한다.
- **배포 결과 문자열**(계획 2의 봇이 그대로 읽는다): `deployed`, `rolled_back`, `rollback_failed`, `build_failed`, `busy`, `stale`, `rejected`, `already_deployed`.

## Review Focus

1. **VPS에만 있는 파일 보존:** 배포와 되돌림 뒤에도 `compose.override.yaml`, `server/.env`가 그대로 남아야 한다. → Task 4 테스트 `test_never_cleans_untracked_files`, Task 5 실서버 확인.
2. **동시에 두 번 실행:** 두 번째 실행은 아무것도 건드리지 않고 `busy`로 끝나야 한다. → Task 4 `test_second_run_is_busy`
3. **main에 없는 커밋이나 오래된 커밋:** 브랜치 커밋은 `rejected`, 배포된 것보다 오래된 커밋은 `stale`이어야 하고, 둘 다 컨테이너를 건드리지 않는다. → Task 3 `test_rejects_commit_not_on_main`, `test_stale_when_target_is_ancestor_of_deployed`
4. **빌드 실패:** 실행 중인 컨테이너를 내리지 않고, git도 이전 커밋으로 돌려 놓아야 한다. → Task 4 `test_build_failure_leaves_running_site`
5. **되돌림도 실패:** `rollback_failed`로 끝나고 ops 채널에 critical 알림이 가야 한다. → Task 4 `test_rollback_failure_is_critical`
6. **DB 테스트가 CI의 빈 DB에서 깨짐:** deskora DB 테스트는 VPS 데이터 복사본으로만 돌려 왔다. CI의 빈 replica set에서 실패하는 테스트는 자기 데이터를 스스로 만들도록 고친다. 건너뛰게 만들지 않는다. → Task 1 Step 3

---

## 파일 구조

**deskora 저장소**

| 파일 | 역할 |
|---|---|
| `.github/workflows/ci.yml` | PR 검사: `server-tests`, `client-checks`, `secret-scan`, `script-tests`, 끝나면 `report` 알림 |
| `.github/workflows/claude.yml` | AI 작업 (1단계 복사본에서 PHP 준비 단계를 Node로 교체) |
| `.github/workflows/ai-review-run.yml`, `risk-and-review.yml`, `claude-review.yml` | AI 리뷰·위험도 (1단계 복사본) |
| `.github/actions/notify/` | 알림 액션 (1단계 그대로 복사) |
| `.github/scripts/classify-risk.sh`, `review-message.sh`, `test-classify-risk.sh`, `test-review-message.sh` | 1단계 그대로 복사 |
| `.github/risk-paths.txt` | deskora 위험 경로 목록 (새로 씀) |
| `.github/workflows/deploy-nas.yml` | **삭제** |
| `CLAUDE.md` | deskora 작업 규칙 |

**ai-collab-pipeline 저장소**

| 파일 | 역할 |
|---|---|
| `deploy/ops/app_deploy.py` | 배포 스크립트 (판단 함수 + 실행 + CLI) |
| `deploy/ops/test_app_deploy.py` | 테스트 |
| `deploy/ops/app-deploy-projects.example.json` | 설정 예시 |
| `deploy/server-setup.md` | "앱 배포 (deskora)" 절 추가 |

---

### Task 1: deskora PR 검사 워크플로 + NAS 워크플로 삭제

**Files (deskora):**
- Create: `.github/workflows/ci.yml` (이 Task에서는 `server-tests`, `client-checks`, `secret-scan` 잡만)
- Delete: `.github/workflows/deploy-nas.yml`
- 필요하면 Modify: `server/src/**/*.test.js` (Step 3)

**Interfaces:**
- Produces: 잡 이름 `server-tests`, `client-checks`, `secret-scan`. Task 2의 `report` 잡이 `needs`로 쓴다.

- [ ] **Step 1: 브랜치를 만든다.** `git checkout main && git pull && git checkout -b claude/ci-checks`

- [ ] **Step 2: `ci.yml`을 쓴다.** 트리거는 `pull_request`이고, 동시 실행 그룹은 1단계와 같은 `ci-${{ github.event.pull_request.number }}`(cancel-in-progress)로 둔다. `permissions: contents: read`.
  - **`server-tests`** (`working-directory: server`):
    1. `actions/setup-node@v4`, node `22`, npm 캐시(`server/package-lock.json`)
    2. `npm ci`
    3. Mongo를 띄운다. 서비스 컨테이너는 명령 인자를 줄 수 없으므로 단계에서 직접 띄운다.
       ```bash
       docker run -d --name mongo -p 27017:27017 mongo:7 --replSet rs0 --bind_ip_all
       for i in $(seq 1 30); do docker exec mongo mongosh --quiet --eval 'db.runCommand({ping:1}).ok' && break; sleep 1; done
       docker exec mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
       for i in $(seq 1 30); do docker exec mongo mongosh --quiet --eval 'db.hello().isWritablePrimary' | grep -q true && break; sleep 1; done
       ```
    4. `npm test`, env는 `NODE_ENV=test`, `MONGODB_TEST_URI=1`, `MONGODB_URI=mongodb://localhost:27017/deskora_ci?replicaSet=rs0`, 그리고 `requiredSecret`가 test 환경에서 요구하는 값이 있으면 더미값(`ci-only-not-secret`)
  - **`client-checks`** (`working-directory: client`): node 22, `npm ci`, `npm run lint`, `npm test`, `npm run build`
  - **`secret-scan`**: 1단계 `ci.yml`의 `secret-scan` 잡을 그대로 쓴다(`fetch-depth: 0`, `gitleaks/gitleaks-action@v3`, `GITHUB_TOKEN`).

- [ ] **Step 3: 로컬에서 CI와 같은 조건으로 server 테스트를 돌린다.** 로컬 docker가 없으면 VPS에서 빈 `mongo:7` replica set 컨테이너로 돌린다. `scratchpad/vps_test.sh` 방식과 같고, 데이터 복원(`mongorestore`)만 빼면 된다.
  Run: `npm test` (server, 위 env)
  Expected: 전부 통과. 빈 DB 때문에 실패하는 테스트가 있으면 그 테스트의 `before()`에서 필요한 문서를 만들고 `after()`에서 지우도록 고친다. 개수나 기존 데이터를 가정하는 단언은 스스로 만든 데이터 기준으로 바꾼다. **`skip`으로 피하지 않는다.** 고친 내용은 ledger에 `Ruling:`으로 남긴다.

- [ ] **Step 4: `deploy-nas.yml`을 삭제한다.**

- [ ] **Step 5: 커밋하고 푸시한 뒤 PR을 연다.**
  ```bash
  git add -A .github server && git commit -m "ci: PR 자동 검사(서버 테스트·클라이언트 린트/테스트/빌드·비밀키 검사) 추가, 실패하던 NAS 배포 워크플로 삭제"
  git push -u origin claude/ci-checks && gh pr create --base main --title "ci: PR 자동 검사 추가, NAS 배포 워크플로 삭제" --body-file <본문 파일>
  ```

- [ ] **Step 6: PR 검사 결과를 확인한다.**
  Run: `gh pr checks <번호> --watch -R yoosook75/vibe-coding-shopping-mall-api`
  Expected: `server-tests`, `client-checks`, `secret-scan` 모두 pass. `Deploy server to NAS` 실행은 더 이상 생기지 않는다. 사용자에게 병합을 요청한다.

---

### Task 2: deskora AI 작업·AI 리뷰·위험도·알림 + `CLAUDE.md`

**사용자 준비물 (Step 1 전에 확인, 없으면 요청하고 기다린다):**
- deskora 저장소에 GitHub App(`ACP_APP`, 1단계 봇)이 설치되어 있다. 사용자가 GitHub → Settings → Applications → 앱 설정 → Repository access에서 deskora를 추가한다.
- `$HOME\.secrets\claude_code_oauth_token.txt`: 1단계와 같은 구독 토큰. 사용자가 PC에서 `claude setup-token`으로 새로 발급해도 된다.
- 이미 있는 것: `$HOME\.secrets\acp-ai-bot-yoosook75.2026-11-25.private-key.pem`, `discord_webhook_dev.txt`, `discord_webhook_ops.txt`. 앱 ID는 ai-collab-pipeline 저장소의 비밀값이라 읽을 수 없다. 사용자에게 받거나 앱 설정 화면의 App ID를 묻는다.

**Files (deskora):**
- Create: `.github/actions/notify/*`, `.github/scripts/{classify-risk.sh,review-message.sh,test-classify-risk.sh,test-review-message.sh}`: ai-collab-pipeline main에서 **그대로 복사**
- Create: `.github/workflows/{ai-review-run.yml,risk-and-review.yml,claude-review.yml}`: 복사. 리뷰 지시문 안의 라라벨·PHP 표현은 deskora(Express·React)로 바꾼다.
- Create: `.github/workflows/claude.yml`: 복사 후 아래처럼 바꾼다.
- Create: `.github/risk-paths.txt`
- Modify: `.github/workflows/ci.yml`: `script-tests`, `report` 잡 추가
- Create: `CLAUDE.md`

**Interfaces:**
- Consumes: Task 1의 잡 이름 `server-tests`, `client-checks`, `secret-scan`
- Produces: 이슈 제목이나 본문에 지라 키가 있으면 AI가 브랜치·PR 제목·커밋에 그 키를 넣는 규칙. 계획 2의 봇이 이 규칙에 기대어 PR과 티켓을 잇는다. 키 형식은 정규식 `\b[A-Z][A-Z0-9]+-\d+\b`이다.

- [ ] **Step 1: 비밀값을 등록한다** (deskora 저장소). 값은 출력하지 않는다.
  ```bash
  R=yoosook75/vibe-coding-shopping-mall-api
  gh secret set CLAUDE_CODE_OAUTH_TOKEN -R $R < <(tr -d '\r\n' < ~/.secrets/claude_code_oauth_token.txt)
  gh secret set ACP_APP_PRIVATE_KEY -R $R < ~/.secrets/acp-ai-bot-yoosook75.2026-11-25.private-key.pem
  gh secret set ACP_APP_ID -R $R --body "<사용자에게 받은 App ID>"
  gh secret set DISCORD_WEBHOOK_DEV -R $R < <(sed '1s/^\xEF\xBB\xBF//' ~/.secrets/discord_webhook_dev.txt | tr -d '\r\n')
  gh secret set DISCORD_WEBHOOK_OPS -R $R < <(sed '1s/^\xEF\xBB\xBF//' ~/.secrets/discord_webhook_ops.txt | tr -d '\r\n')
  gh variable set NOTIFY_PROVIDER -R $R --body discord
  ```
  Expected: `gh secret list -R $R`에 다섯 개가 보인다.

- [ ] **Step 2: 실패하는 테스트를 먼저 쓴다.** `test-classify-risk.sh`에 deskora 경로 사례를 넣는다. 복사본의 PHP 사례는 지우고 아래로 바꾼다.

  | 경로 | 기대 |
  |---|---|
  | `server/src/middleware/auth.js` | high |
  | `server/src/payments/payment.service.js` | high |
  | `server/src/utils/secureImageStorage.js` | high |
  | `.github/workflows/ci.yml` | high |
  | `compose.yaml` | high |
  | `client/src/pages/Home.jsx` | low |
  | `server/src/services/productService.js` | low |

  Run: `bash .github/scripts/test-classify-risk.sh`
  Expected: FAIL (`risk-paths.txt`가 아직 없음)

- [ ] **Step 3: `.github/risk-paths.txt`를 쓴다.** 내용은 아래와 같다.
  ```
  .github/**
  CLAUDE.md
  compose*.yaml
  **/Dockerfile
  client/nginx.conf
  server/src/middleware/**
  server/src/payments/**
  server/src/services/portoneService.js
  server/src/utils/secureImageStorage.js
  server/src/utils/requiredSecret.js
  server/src/utils/sanitizeHtml.js
  server/src/utils/orderCancelLock.js
  server/src/utils/runInTransaction.js
  server/src/config/**
  ```
  Run: `bash .github/scripts/test-classify-risk.sh && bash .github/scripts/test-review-message.sh`
  Expected: 둘 다 0개 실패

- [ ] **Step 4: `claude.yml`을 바꾼다.** 1단계 파일과 다른 부분만 적는다.
  - `setup-php` + `composer install` 단계를 `actions/setup-node@v4`(node 22) + `npm ci --prefix server` + `npm ci --prefix client`로 바꾼다.
  - `--allowedTools`의 PHP 명령(`vendor/bin/*`, `php artisan *`, `composer audit`)을 다음으로 바꾼다: `Bash(npm test:*)`, `Bash(npm run lint:*)`, `Bash(npm run build:*)`, `Bash(npm ci:*)`, `Bash(npm --prefix:*)`, `Bash(node --test:*)`. 나머지 허용·금지 목록은 그대로 둔다.
  - `--append-system-prompt` 끝에 이 문장을 덧붙인다: `이슈 제목이나 본문에 지라 티켓 키(예: DSK-12)가 있으면 브랜치 이름(claude/DSK-12-요약), PR 제목 맨 앞, 각 커밋 메시지 맨 앞에 그 키를 넣으세요. 요청이 두 가지 이상으로 해석되거나 데이터를 지우거나 바꾸는 작업이면 코드를 고치지 말고 gh issue comment로 질문만 남기세요.`

- [ ] **Step 5: `ci.yml`에 잡 두 개를 더한다.**
  - `script-tests`: `test-classify-risk.sh`, `test-review-message.sh` 실행
  - `report`: 1단계 `ci.yml`의 `report` 잡을 복사한다. `needs`는 `[server-tests, client-checks, secret-scan]`이다. `review-message.sh`의 입력은 1단계 이름(`PHP_RESULT`)을 그대로 쓰되, 값은 `server-tests`와 `client-checks`가 **둘 다** success일 때만 `success`, 하나라도 cancelled면 `cancelled`, 아니면 `failure`로 한 단계에서 합친다. 메시지의 "테스트·정적분석" 표현은 그대로 둔다.

- [ ] **Step 6: `CLAUDE.md`를 쓴다.** ai-collab-pipeline의 `CLAUDE.md` 구조(역할 표, 개발 규칙, 리뷰 규칙, 하지 말 것)를 따르고, 아래 값을 넣는다.
  - 스택: Express(Node 22) + MongoDB 7 replica set / React + Vite
  - PR 전에 통과해야 하는 것: `npm test --prefix server`(Mongo가 없으면 DB 테스트는 건너뛰어진다고 적기), `npm run lint --prefix client`, `npm test --prefix client`, `npm run build --prefix client`
  - 지라 키 규칙(Step 4의 문장)
  - 하지 말 것: `.github/`, `compose*.yaml`, `Dockerfile` 수정은 이슈에서 명시적으로 요청한 경우에만 / 결제·보안 유틸(`risk-paths.txt` 목록)의 검사 기준을 느슨하게 바꾸지 않기 / 비밀값과 `.env` 내용 출력 금지 / main 직접 푸시 금지

- [ ] **Step 7: 커밋하고 PR을 연다.** 브랜치는 `claude/ai-workflows`(Task 1 병합 후 main에서 만든다). 제목은 `ci: AI 작업·AI 리뷰·위험도 분류·검사 결과 알림 추가`.
  Expected: PR에서 `script-tests`가 pass하고 위험도 라벨 `risk:high`가 붙는다(`.github/` 변경). PR이 처음 열릴 때 AI 리뷰 댓글이 달린다. 검사가 끝나면 디스코드 dev 채널에 "담당자 검토 요청 · #번호 …"가 온다.

- [ ] **Step 8: 병합 후 실제로 한 번 돌려 본다.** 사용자가 deskora에 이슈를 하나 만들어 달라고 요청한다. 제목에 `@claude`, 본문은 작고 안전한 일로 한다(예: "README에 로컬 실행 방법 한 줄 추가").
  Expected: AI가 `claude/` 브랜치로 PR을 연다. 검사가 통과하고 디스코드 알림이 온다. 이 PR은 Task 5의 배포 확인에 쓴다.

---

### Task 3: 배포 판단 함수 (`app_deploy.py` 1부)

**Files (ai-collab-pipeline):**
- Create: `deploy/ops/app_deploy.py`
- Create: `deploy/ops/test_app_deploy.py`
- Create: `deploy/ops/app-deploy-projects.example.json`

**Interfaces:**
- Produces (Task 4·5와 계획 2가 쓴다):
  - `SHA_RE = re.compile(r"^[0-9a-f]{40}$")`
  - `parse_command(text: str, projects: dict) -> tuple[str, str]`: 입력은 `"deploy <project> <sha>"`. 형식이 틀렸거나 project가 목록에 없으면 `ValueError`를 낸다.
  - `load_projects(path: str) -> dict`: 기본 경로 `/etc/acp-deploy/projects.json`, 환경변수 `APP_DEPLOY_CONFIG`로 바꿀 수 있다.
  - `classify_target(run, project: dict, sha: str, deployed: str | None) -> str`: 결과는 `"ok" | "rejected" | "stale" | "already_deployed"`. `run(cmd: list[str]) -> tuple[int, str]`는 `php_secpatch.run_cmd`와 같은 모양이다.
  - 설정 한 항목의 키: `dir`, `git_user`, `compose_files`(list), `services`(list), `containers`(서비스명→컨테이너명), `health`(URL list), `resolve`(curl `--resolve` 값), `branch`(기본 `"main"`), `deploy_key`(VPS 경로)

- [ ] **Step 1: 실패하는 테스트를 쓴다.**
  ```python
  class ParseCommand(unittest.TestCase):
      def test_accepts_known_project_and_full_sha(self):
          self.assertEqual(ad.parse_command("deploy deskora " + "a"*40, PROJECTS), ("deskora", "a"*40))
      def test_rejects_unknown_project(self):
          with self.assertRaises(ValueError): ad.parse_command("deploy g7 " + "a"*40, PROJECTS)
      def test_rejects_short_sha_and_extra_words(self):
          for bad in ["deploy deskora abc123", "deploy deskora " + "a"*40 + " ; rm -rf /", "rollback deskora " + "a"*40, ""]:
              with self.assertRaises(ValueError): ad.parse_command(bad, PROJECTS)

  class ClassifyTarget(unittest.TestCase):
      # FakeGit: run()이 "merge-base --is-ancestor A B"에 대해 ancestors 집합에 (A,B)가 있으면 0, 없으면 1을 돌려준다.
      def test_rejects_commit_not_on_main(self):
          self.assertEqual(ad.classify_target(FakeGit(ancestors=set()), PROJ, NEW, OLD), "rejected")
      def test_stale_when_target_is_ancestor_of_deployed(self):
          run = FakeGit(ancestors={(OLD, "origin/main"), (OLD, NEW)})
          self.assertEqual(ad.classify_target(run, PROJ, OLD, NEW), "stale")
      def test_already_deployed(self):
          self.assertEqual(ad.classify_target(FakeGit(ancestors={(NEW, "origin/main")}), PROJ, NEW, NEW), "already_deployed")
      def test_ok_for_newer_main_commit(self):
          run = FakeGit(ancestors={(NEW, "origin/main"), (OLD, NEW)})
          self.assertEqual(ad.classify_target(run, PROJ, NEW, OLD), "ok")
      def test_git_runs_as_project_user_in_project_dir(self):
          run = FakeGit(ancestors={(NEW, "origin/main")}); ad.classify_target(run, PROJ, NEW, None)
          self.assertTrue(all(c.startswith("sudo -u deskora git -C /opt/apps/deskora-shopping-mall/api") for c in run.git_cmds))
  ```
  `PROJECTS`/`PROJ`는 example JSON과 같은 deskora 항목을 쓴다. `OLD`, `NEW`는 서로 다른 40자리 값이다.

- [ ] **Step 2: 테스트가 실패하는지 확인한다.**
  Run: `python -m unittest deploy/ops/test_app_deploy.py -v`
  Expected: FAIL (`ModuleNotFoundError: app_deploy`)

- [ ] **Step 3: 구현한다.** 위 Interfaces의 함수들과 example JSON을 만든다. deskora 값은 아래와 같다.
  - `dir`: `/opt/apps/deskora-shopping-mall/api`
  - `git_user`: `deskora`
  - `compose_files`: `["compose.yaml","compose.override.yaml"]`
  - `services`: `["api","web"]`
  - `containers`: `{"api":"deskora-api","web":"deskora-web"}`
  - `health`: `["https://deskora.example/","https://deskora.example/api/health"]` (예시 파일이라 도메인을 가림)
  - `resolve`: `"deskora.example:443:127.0.0.1"`
  - `deploy_key`: `/etc/acp-deploy/keys/deskora`

  git 명령은 모두 `sudo -u <git_user> git -C <dir> …` 형태로 만든다. 오래된 커밋인지는 `merge-base --is-ancestor <sha> <deployed>`로 판단한다.

- [ ] **Step 4: 테스트가 통과하는지 확인한다.**
  Run: `python -m unittest deploy/ops/test_app_deploy.py -v`
  Expected: 전부 OK

- [ ] **Step 5: 커밋한다.** 브랜치는 `claude/app-deploy`, 메시지는 `feat(ops): 앱 배포 스크립트 — 명령 검사와 배포 대상 판단(main 커밋만, 오래된 커밋 거절)`.

---

### Task 4: 배포 실행·되돌림·잠금·CLI (`app_deploy.py` 2부)

**Files:** Modify `deploy/ops/app_deploy.py`, `deploy/ops/test_app_deploy.py`

**Interfaces:**
- Consumes: Task 3 전부. `php_secpatch.send(title, desc, level, dry_run=False)`(ops 디스코드 알림)는 같은 폴더에서 import한다.
- Produces:
  - `deploy(project_name: str, sha: str, projects: dict, run=run_cmd, settle: float = 10, lock_dir: str = "/run/acp-deploy", state_dir: str = "/var/lib/acp-deploy") -> dict`. 반환값은 `{"result": <Global Constraints의 결과 문자열>, "project", "sha", "previous": str|None, "detail": str}`
  - CLI:
    - `app_deploy.py deploy <project> <sha>`
    - `app_deploy.py --ssh`: `SSH_ORIGINAL_COMMAND`를 `parse_command`로 읽는다(강제 명령용).
    - stdout에 위 dict를 **JSON 한 줄**로 낸다. 종료 코드는 `deployed`/`already_deployed`=0, `busy`=75, 그 밖=1.
  - 상태 파일: `<state_dir>/<project>.json` = `{"sha": ..., "at": ISO8601}`. 이 파일이 "지금 배포된 커밋"의 기준이다. 파일이 없으면 git의 현재 `HEAD`를 쓴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다.** Task 3의 `FakeGit`을 넓혀 `FakeRunner`를 만든다. 실행한 명령을 기록하고 `curl` 응답, `build` 성공 여부, 재실행 후 응답을 설정할 수 있게 한다. 상태와 잠금 경로는 `tempfile.TemporaryDirectory()`를 쓴다.
  ```python
  def test_success_backs_up_builds_and_records(self):
      r = deploy_with(FakeRunner())
      self.assertEqual(r["result"], "deployed"); log = r_log()
      self.assertIn("docker tag", log); self.assertIn(":deploy-backup", log)
      self.assertIn("fetch origin main", log); self.assertIn(f"reset --hard {NEW}", log)
      self.assertIn("-f /opt/apps/deskora-shopping-mall/api/compose.yaml -f /opt/apps/deskora-shopping-mall/api/compose.override.yaml", log)
      self.assertIn("build api web", log); self.assertIn("up -d api web", log)
      self.assertEqual(read_state()["sha"], NEW)
  def test_never_cleans_untracked_files(self):
      deploy_with(FakeRunner(health_ok=False)); self.assertNotIn("git clean", r_log()); self.assertNotIn("checkout -- .", r_log())
  def test_failed_health_rolls_back_images_and_git(self):
      r = deploy_with(FakeRunner(health_ok=False, health_ok_after_rollback=True))
      self.assertEqual(r["result"], "rolled_back")
      self.assertIn("deploy-backup deskora-api", r_log()) ; self.assertIn(f"reset --hard {OLD}", r_log())
      self.assertEqual(read_state()["sha"], OLD)
  def test_build_failure_leaves_running_site(self):
      r = deploy_with(FakeRunner(build_ok=False))
      self.assertEqual(r["result"], "build_failed"); self.assertNotIn("up -d", r_log()); self.assertIn(f"reset --hard {OLD}", r_log())
  def test_rollback_failure_is_critical(self):
      sent = []; r = deploy_with(FakeRunner(health_ok=False, health_ok_after_rollback=False), send=lambda t,d,l,**k: sent.append(l))
      self.assertEqual(r["result"], "rollback_failed"); self.assertIn("critical", sent)
  def test_second_run_is_busy(self):
      # 잠금을 직접 잡은 상태에서 deploy를 호출한다
      self.assertEqual(deploy_while_locked()["result"], "busy"); self.assertEqual(r_log(), "")
  def test_rejected_and_stale_touch_nothing(self):
      for anc, want in [(set(), "rejected"), ({(OLD,"origin/main"),(OLD,NEW)}, "stale")]:
          r = deploy_with(FakeRunner(ancestors=anc), target=OLD if want=="stale" else NEW, deployed=NEW if want=="stale" else OLD)
          self.assertEqual(r["result"], want); self.assertNotIn("docker", r_log())
  def test_ssh_mode_reads_original_command_only(self):
      # SSH_ORIGINAL_COMMAND="deploy deskora <sha>; reboot" → 종료코드 1, JSON result "rejected", 실행 명령 없음
  def test_success_and_failure_notify_ops(self):
      # deployed → send(level="info"), rolled_back → "warn", build_failed → "warn"
  ```
  `send`를 바꿔 끼울 수 있게 `deploy(..., send=send)` 인자를 하나 더 둔다. Interfaces 시그니처에 `send=None`(None이면 `php_secpatch.send`)을 추가한다.

- [ ] **Step 2: 테스트가 실패하는지 확인한다.**
  Run: `python -m unittest deploy/ops/test_app_deploy.py -v`
  Expected: 새 테스트들 FAIL (`deploy` 없음)

- [ ] **Step 3: `deploy()`와 CLI를 구현한다.** 순서는 아래와 같다.
  1. 잠금: `fcntl.flock(LOCK_EX|LOCK_NB)`. 잡히지 않으면 `busy`.
  2. 코드 가져오기: `GIT_SSH_COMMAND="ssh -i <deploy_key> -o IdentitiesOnly=yes"`로 `fetch origin main`.
  3. `classify_target`. `ok`가 아니면 그 결과로 끝낸다.
  4. 서비스마다 `docker inspect -f {{.Image}} <container>` → `docker tag <id> <container>:deploy-backup`
  5. `reset --hard <sha>`
  6. `docker compose -p <compose 프로젝트명> -f … build <services>`. compose 프로젝트명은 실행 중인 컨테이너의 `com.docker.compose.project` 라벨에서 읽는다(deskora는 `api`). 실패하면 `reset --hard <previous>`를 하고 `build_failed`.
  7. `up -d <services>` → `settle`초 기다림 → 상태 확인: 모든 `health` URL에 `curl -s -o /dev/null -w %{http_code} --resolve <resolve>`를 보내 200이어야 통과. 실패하면 5초 간격으로 6번 다시 확인한다.
  8. 실패하면 되돌린다: 서비스마다 `docker tag <container>:deploy-backup <compose 이미지명>` → `reset --hard <previous>` → `up -d --no-build <services>` → 다시 상태 확인. 결과는 `rolled_back` 또는 `rollback_failed`.
  9. 상태 파일을 쓰고 알림을 보낸다. 알림 제목 예: `배포 완료 · deskora 1ff987a`, `배포 실패 · 되돌림 완료 · deskora 1ff987a`, `배포 실패 · 되돌림도 실패 · deskora`. 본문에는 짧은 sha와 이전 sha를 넣고 비밀값은 넣지 않는다.

  compose 이미지명은 `docker inspect -f {{.Config.Image}} <container>`로 읽는다(`php_secpatch.apply_target`과 같은 방식).

- [ ] **Step 4: 테스트가 통과하는지 확인한다.**
  Run: `python -m unittest deploy/ops/test_app_deploy.py deploy/ops/test_php_secpatch.py -v`
  Expected: 전부 OK (기존 31개 + 새 테스트)

- [ ] **Step 5: 커밋한다.** 메시지는 `feat(ops): 앱 배포 실행 — 이미지 백업·빌드·상태 확인·실패 시 되돌림, 동시 실행 잠금, SSH 강제 명령 모드`.

---

### Task 5: VPS 설치·읽기 전용 배포 키·실제 배포 확인·문서

**Files:**
- Modify: `deploy/server-setup.md` (새 절 "앱 배포 (deskora, 2026-11-30)")
- VPS(커밋하지 않음): `/opt/acp/bin/app_deploy.py`, `/etc/acp-deploy/projects.json`, `/etc/acp-deploy/keys/deskora`, `/var/lib/acp-deploy/`

**Interfaces:**
- Consumes: Task 4의 CLI와 결과 JSON
- Produces (계획 2가 쓴다): VPS에서 `sudo /usr/bin/python3 /opt/acp/bin/app_deploy.py deploy deskora <sha>`가 동작한다. 강제 명령 연결(봇용 SSH 키)은 계획 2에서 붙인다.

- [ ] **Step 1: 읽기 전용 배포 키를 만들고 등록한다.**
  ```bash
  # VPS
  sudo install -d -m 700 /etc/acp-deploy/keys && sudo ssh-keygen -t ed25519 -N "" -C "acp-deploy deskora (read-only)" -f /etc/acp-deploy/keys/deskora
  sudo chown deskora:deskora /etc/acp-deploy/keys/deskora*  # git이 deskora 사용자로 실행됨
  # 로컬: 공개키만 받아서 읽기 전용으로 등록
  gh repo deploy-key add <공개키 파일> -R yoosook75/vibe-coding-shopping-mall-api --title "vps-deploy (read-only)"   # --allow-write 붙이지 않음
  ```
  Expected: `gh repo deploy-key list -R …`에 `read-only`로 보인다.

- [ ] **Step 2: VPS 클론의 원격을 SSH 주소로 바꾸고, 키로 fetch되는지 확인한다.**
  ```bash
  sudo -u deskora git -C /opt/apps/deskora-shopping-mall/api remote set-url origin git@github.com:yoosook75/vibe-coding-shopping-mall-api.git
  sudo -u deskora env GIT_SSH_COMMAND="ssh -i /etc/acp-deploy/keys/deskora -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" git -C /opt/apps/deskora-shopping-mall/api fetch origin main
  ```
  Expected: fetch가 성공하고 `git status --short`에 `?? compose.override.yaml`만 보인다.

- [ ] **Step 3: 설치한다.** `app_deploy.py`와 `php_secpatch.py`, `env_watch.py`를 `/opt/acp/bin/`에 복사한다. 앞의 둘이 import하는 의존 관계라 함께 둔다. 설치된 파일의 md5가 저장소 파일과 같은지 확인한다. 그다음 `/etc/acp-deploy/projects.json`을 example 형식에 실제 도메인을 넣어 만든다(`root:root 640`). `install -d /var/lib/acp-deploy`를 하고, `/run/acp-deploy`는 스크립트가 만든다.

- [ ] **Step 4: 지금 배포된 커밋으로 상태를 맞춘다.**
  Run: `sudo python3 /opt/acp/bin/app_deploy.py deploy deskora $(sudo -u deskora git -C /opt/apps/deskora-shopping-mall/api rev-parse HEAD)`
  Expected: `{"result": "already_deployed", ...}`. 컨테이너는 재시작되지 않는다(`docker ps` Up 시간이 그대로).

- [ ] **Step 5: 실제 배포.** Task 1·2와 Task 2 Step 8의 PR이 병합된 main 최신 커밋으로 배포한다. 배포 전에 VPS 전용 파일 4개의 md5를 기록해 둔다.
  Run: `sudo python3 /opt/acp/bin/app_deploy.py deploy deskora <main 최신 sha>`
  Expected:
  - `"result": "deployed"`
  - `https://deskora.twstore.kr/`과 `/api/health`가 200
  - VPS 전용 파일 4개의 md5가 배포 전과 같다
  - 디스코드 ops에 "배포 완료 · deskora …"가 온다
  - `docker images`에 `deskora-api:deploy-backup`, `deskora-web:deploy-backup`이 있다

- [ ] **Step 6: 거절 경로를 실서버에서 확인한다.**
  - 같은 sha를 다시 넣으면 `already_deployed`
  - 이전 sha를 넣으면 `stale`
  - 브랜치에만 있는 sha를 넣으면 `rejected`

  셋 다 컨테이너 Up 시간이 그대로여야 한다.

- [ ] **Step 7: 문서를 쓰고 PR을 연다.** `deploy/server-setup.md`에 새 절을 추가한다.
  - 무엇을 하는지
  - 설정·키·상태 파일 위치
  - 결과 문자열 표
  - 수동 실행 명령
  - 되돌리기: 백업 이미지 태그와 `reset --hard`
  - 테스트 명령

  ai-collab-pipeline에 PR을 연다(`claude/app-deploy`). 제목은 `feat(ops): deskora 앱 배포 스크립트(main 커밋만·실패 시 자동 되돌림)`. 본문 테스트 방법에는 Step 4~6의 실제 결과를 적는다.

---

## 완료 기준

- deskora PR마다 서버 테스트, 클라이언트 린트·테스트·빌드, 비밀키 검사, AI 리뷰, 위험도 라벨이 돌고 디스코드 dev로 결과가 온다.
- deskora 이슈의 `@claude`로 AI가 PR을 만든다. 지라 키가 있으면 브랜치·제목·커밋에 들어간다.
- 실패하던 NAS 배포 실행이 더 이상 생기지 않는다.
- VPS에서 `app_deploy.py deploy deskora <sha>`로 배포하고, 실패하면 되돌린다. 결과는 JSON 한 줄과 디스코드 ops로 나온다.
- 계획 2(봇)는 이 결과 문자열과 CLI, 지라 키 규칙을 그대로 쓴다.
