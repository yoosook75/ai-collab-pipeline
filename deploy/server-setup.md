# 서버 설정 기록

VPS(Ubuntu 24.04, Docker 29, 기존 사이트: deskora, g7-chatbot, webstack)에 이 프로젝트를 올리기 위해 실행한 작업입니다.
비밀값은 적지 않습니다. 비밀값 목록은 [docs/operations/secrets.md](../docs/operations/secrets.md)를 보세요.

원칙
- 기존 컨테이너는 재시작·수정하지 않는다. 예외는 Caddy 설정 **덧붙이기 + reload**, Caddy를 `acp-edge` 네트워크에 **추가 연결**하는 것 두 가지.
- 이 프로젝트의 DB는 기존 MySQL을 공유하지 않는다.
- 서버에서 이미지를 빌드하지 않는다(깃헙에서 빌드해 GHCR에서 받음).
- IP 차단은 앱에서만 한다(서버 방화벽 수정 없음).

## 1. 임시 관리 계정 (작업 후 삭제)

사용자가 직접 실행: `claude-setup` 계정 생성, 서버 설정용 공개키 등록, 비밀번호 없는 sudo 부여(`/etc/sudoers.d/claude-setup`).
설정이 끝나면 `sudo deluser --remove-home claude-setup && sudo rm /etc/sudoers.d/claude-setup`으로 삭제.

## 2. 네트워크와 배포 계정 (2026-11-26)

```bash
docker network create --subnet 172.30.0.0/16 acp-edge      # 기존 대역(172.17~172.20)과 겹치지 않음
docker network connect acp-edge webstack-caddy-1             # 재시작 없음, 기존 web_proxy 연결 유지
sudo adduser --disabled-password --gecos "" acp-deploy       # 비밀번호 로그인 없음, sudo 없음
sudo usermod -aG docker acp-deploy
sudo mkdir -p /opt/acp/bin /opt/acp/staging /opt/acp/prod
sudo install -o root -g root -m 755 deploy.sh   /opt/acp/bin/deploy.sh   # 저장소 deploy/deploy.sh
sudo install -o root -g root -m 644 compose.yml /opt/acp/compose.yml     # 저장소 docker/compose.yml
sudo chown acp-deploy:acp-deploy /opt/acp/staging /opt/acp/prod && sudo chmod 750 /opt/acp/staging /opt/acp/prod
```

배포 키는 환경마다 하나씩, 서버가 키마다 배포할 환경을 고정합니다(`/home/acp-deploy/.ssh/authorized_keys`, 600):

```
restrict,command="/opt/acp/bin/deploy.sh staging" ssh-ed25519 ... acp-deploy-staging
restrict,command="/opt/acp/bin/deploy.sh prod"    ssh-ed25519 ... acp-deploy-production
```

확인: 스테이징 키로 `deploy prod` → 거부(2), 운영 키로 `deploy staging` → 거부(2), 각자 환경 → 통과(0).

## 3. 환경 설정 파일

`/opt/acp/staging/.env`, `/opt/acp/prod/.env` (소유자 acp-deploy, 600). 항목은 [docker/env.example](../docker/env.example)과 같고,
`APP_KEY`·DB 비밀번호는 서버에서 `openssl rand`로 환경마다 다르게 생성(화면 출력 없음).
`MAIL_PASSWORD`(Resend API 키)와 `GITHUB_INCIDENT_TOKEN`은 사용자가 직접 입력:

```bash
read -rsp "Resend API key: " K; echo; read -rsp "장애 이슈 토큰: " T; echo
for e in staging prod; do sudo sed -i "s|^MAIL_PASSWORD=.*|MAIL_PASSWORD=$K|; s|^GITHUB_INCIDENT_TOKEN=.*|GITHUB_INCIDENT_TOKEN=$T|" /opt/acp/$e/.env; done; unset K T
```

## 4. Caddy

`/opt/webstack/Caddyfile`은 파일 하나만 컨테이너에 연결돼 있어, 파일을 통째로 바꾸면 컨테이너가 못 볼 수 있습니다. 그래서 **끝에 덧붙이기**로 수정했습니다.

```bash
sudo cp -p /opt/webstack/Caddyfile /opt/webstack/Caddyfile.bak-20261126
cat caddy-snippet.caddy | sudo tee -a /opt/webstack/Caddyfile      # 저장소 deploy/caddy-snippet.caddy
docker exec webstack-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec webstack-caddy-1 caddy reload   --config /etc/caddy/Caddyfile --adapter caddyfile
```

확인: 기존 사이트 2곳 200, `acp-staging.trueway.kr`·`acp.trueway.kr` 인증서 발급 정상(앱 배포 전 502).

DNS(Cloudflare): `acp-staging`, `acp` A 레코드 → VPS IP, **프록시 끔**(켜면 앱의 IP 차단이 Cloudflare IP를 막게 됨).

## 되돌리기

```bash
docker compose -p acp-staging -f /opt/acp/compose.yml down    # 각 환경(볼륨까지 지우려면 -v)
docker compose -p acp-prod    -f /opt/acp/compose.yml down
sudo cp -p /opt/webstack/Caddyfile.bak-20261126 /opt/webstack/Caddyfile   # 내용 복원(같은 inode로 덮어씀)
docker exec webstack-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
docker network disconnect acp-edge webstack-caddy-1 && docker network rm acp-edge
sudo deluser --remove-home acp-deploy && sudo rm -rf /opt/acp
```

## 5. compose 파일 변경은 서버에 수동 반영

배포 스크립트는 서버의 `/opt/acp/compose.yml`(root 소유)을 씁니다. AI나 자동 배포가 서버 구성을 바꿀 수 없게 하려는 것이라,
저장소의 `docker/compose.yml`이 바뀌어도 서버에는 자동으로 반영되지 않습니다. 해당 PR이 머지되면 다음을 실행합니다.

```bash
git show origin/main:docker/compose.yml > compose.yml                     # 머지된 내용
sudo cp -p /opt/acp/compose.yml /opt/acp/compose.yml.bak-$(date +%Y%m%d%H%M)
sudo install -o root -g root -m 644 compose.yml /opt/acp/compose.yml
SHA=$(sudo cat /opt/acp/staging/last_sha)                                 # 이미지는 그대로, 설정만 다시 반영
sudo -u acp-deploy env ACP_ENV_FILE=/opt/acp/staging/.env APP_IMAGE=ghcr.io/yoosook75/ai-collab-pipeline:$SHA \
  docker compose -p acp-staging --env-file /opt/acp/staging/.env -f /opt/acp/compose.yml up -d
```

기록: 2026-11-26 PR #9(상태 점검 수정) 머지 후 위 절차로 반영 → web healthy, worker/scheduler 점검 없음.

## 6. Caddy 변경 규칙 (기존 사이트와 공유하는 단일 입구)

`webstack-caddy-1`은 이 프로젝트와 기존 사이트(deskora, g7-chatbot)가 **함께 쓰는 유일한 입구**입니다.
컨테이너·네트워크·DB는 분리돼 있지만, Caddy가 멈추면 모든 사이트가 같이 멈춥니다.

| 상황 | 기존 사이트 영향 |
|---|---|
| 잘못된 설정으로 **reload** | 없음 — Caddy는 새 설정 적용에 실패하면 기존 설정으로 계속 동작 |
| 잘못된 설정이 파일에 남은 채 **재시작**(재부팅, 도커 업데이트 포함) | **전부 중단** — 시작 자체가 실패 |

그래서 Caddy 변경은 항상 이 순서로만 합니다.

1. 백업: `sudo cp -p /opt/webstack/Caddyfile /opt/webstack/Caddyfile.bak-$(date +%Y%m%d%H%M)`
2. 수정은 **덧붙이기**로(`sudo tee -a`). 파일 하나만 컨테이너에 연결돼 있어 통째로 바꾸면 컨테이너가 못 볼 수 있음
3. 검증: `docker exec webstack-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`
   - 실패하면 즉시 백업으로 되돌림(`sudo cp -p 백업 /opt/webstack/Caddyfile`) — 잘못된 설정을 파일에 남겨 두지 않음
4. 반영은 **reload만**: `docker exec webstack-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`
   - `docker restart`, `docker compose restart`는 쓰지 않음
5. 확인: 모든 사이트에 `curl -sI https://<도메인>/` → 200/30x

감시: `uptime` 워크플로가 10분마다 이 프로젝트(`/up`)와 기존 사이트(저장소 변수 `EXTRA_UPTIME_URLS`, 한 줄에 하나. VPS 4에 사이트를 직접 올리거나 내릴 때 고침)를 밖에서 확인하고,
이상이 있으면 디스코드 `#ops-alerts`로 알립니다.

나중에 더 분리하려면: 메인 Caddyfile에 `import` 한 줄만 두고 이 프로젝트 블록을 별도 파일로 옮깁니다.
단, 지금은 파일 하나만 연결돼 있어 폴더를 연결하려면 **Caddy 재시작이 한 번 필요**하므로(기존 사이트가 잠깐 끊김) 계획된 점검 시간에 합니다.

## 보안 감시·로그 보관 (2026-11-26 적용)

### SSH
- `/etc/ssh/sshd_config.d/10-hardening.conf`에서 비밀번호 로그인을 끄고 키로만 접속(root는 `prohibit-password`)
- 되돌리기: 파일 삭제 → `sudo sshd -t && sudo systemctl reload ssh`
- 비상 접속: Contabo 패널의 VNC 콘솔(root 비밀번호)

### Caddy 접속 기록
- 네 사이트 블록 맨 앞에 `import accesslog <이름>` 한 줄씩(스니펫 `(accesslog)`은 파일 맨 위)
- 기록 위치(호스트): `/var/lib/docker/volumes/webstack_caddy_data/_data/access/<이름>.log`
  - JSON 형식, 50MiB마다 순환, 30일 보관
  - Cookie·Authorization 헤더는 Caddy가 기록하지 않음
- 백업: `/opt/webstack/Caddyfile.bak-20261126-accesslog`
- 파일이 컨테이너에 단일 파일로 연결돼 있으므로 내용만 덮어씀(`cat 새파일 > /opt/webstack/Caddyfile`). 그다음 위의 검증·reload 순서를 따름

### `.env` 접근 감시 (AI 호출 없음): `deploy/ops/env_watch.py` → `/opt/acp/bin/env_watch.py`
| 타이머 | 시각 | 하는 일 |
|---|---|---|
| `acp-envwatch-daily.timer` | 매일 09:00 KST | 전날 `.env` 요청 전체 건수·응답 코드별·사이트별 건수를 `#ops-alerts`로 1회 보냄 |
| `acp-envwatch-watch.timer` | 5분마다 | `.env` 경로에 **HTML이 아닌 2xx** 응답이 나가면 즉시 critical 경보 |

- 2xx이면서 HTML인 응답은 SPA가 홈페이지를 대신 돌려준 것으로 보고 "파일 노출 아님"으로 따로 셈
  - 예: deskora의 `/.env`는 홈페이지와 같은 파일임을 확인함
- 추가 분석은 가림 처리된 기록만 씀: `sudo python3 /opt/acp/bin/env_watch.py extract --date YYYY-MM-DD`
  - 쿼리 값은 `***`, IP 마지막 자리는 `x`, 헤더는 User-Agent만 남김
- 앱의 탐색 경로 IP 차단은 계속하되, 건별 디스코드 알림은 끔(`SECURITY_NOTIFY_PROBE_BLOCKS=false`). 대량 요청 차단 알림은 그대로 즉시 보냄
- 테스트: `python -m unittest deploy/ops/test_env_watch.py`

### 로그 보관 30일
- `/etc/logrotate.d/rsyslog`: daily, rotate 30
- `/etc/logrotate.d/btmp`: daily, rotate 30, compress
- 원본 백업: `/var/backups/acp-logcfg-20261126/`
- `/etc/systemd/journald.conf.d/30-retention.conf`: `MaxRetentionSec=30day`, `SystemMaxUse=1G`
- 조사용 원본 로그는 `/var/lib/acp-evidence/2026-11-26/`에 있음
  - root 전용, `SHA256SUMS` 포함
  - `/var/log` 밖에 있어 자동 삭제 대상이 아님
- 남은 일: 기존 컨테이너(deskora, g7, webstack)의 도커 로그 순환은 재시작이 필요하므로 점검 시간에 적용

## PHP·nginx 보안 패치 자동 적용 (2026-11-27 적용, nginx 추가 같은 날)

같은 계열 안에서 보안 패치가 나왔을 때만 움직임. 버전업(PHP 8.4 → 8.5, nginx 1.30 → 1.31, phpMyAdmin 5.2 → 5.3)은 하지 않고 알림만 보냄.

- PHP: php.net 릴리스 중 `security` 태그가 붙은 것
- nginx: nginx.org 보안 공지(`security_advisories.html`)의 `Not vulnerable: x.y.z+` 버전. 지금 계열이 최신·안정 두 계열이 아니면(지원 종료) "버전업 필요" 알림을 보냄

| 타이머 | 시각 | 하는 일 |
|---|---|---|
| `acp-secpatch-check.timer` | 매일 18:00 KST | 컨테이너별 실행 중인 PHP·nginx 버전을 보안 공지와 비교. 공식 이미지에 패치가 들어왔으면 그날 밤 적용을 예약하고 `#ops-alerts`로 예고 |
| `acp-secpatch-apply.timer` | 매일 04:00 KST | 예약이 있을 때만 실행. 이전 이미지를 `:secpatch-backup`으로 남기고 다시 빌드/받기 → 실행 여부·PHP/nginx 버전·사이트 응답 점검 → 실패하면 이전 이미지로 되돌림 → 결과 알림 |

- 대상 목록: `/etc/acp-secpatch/targets.json` (형식: `deploy/ops/secpatch-targets.example.json`)
  - `build`: Dockerfile로 빌드하는 컨테이너 (`compose build --pull`)
  - `pull`: 공식 이미지를 그대로 쓰는 컨테이너 (`compose pull`)
  - `software`: `php`(기본) 또는 `nginx`
  - `compose_files`: override 파일을 쓰는 서비스는 함께 적어야 재배포 때 설정이 빠지지 않음 (예: deskora-web의 WebP·업로드 마운트)
  - `notify`: 알림만. acp는 GitHub Actions 배포 때 최신 PHP로 빌드되므로 재배포로 반영
- 공식 이미지가 아직 패치 버전으로 갱신되지 않았으면 기다렸다가 다음 날 다시 확인
- 같은 내용의 알림은 버전마다 한 번만 보냄 (`/var/lib/acp-secpatch/state.json`)
- 수동 확인: `sudo python3 /opt/acp/bin/php_secpatch.py check --dry-run`
- 테스트: `python -m unittest deploy/ops/test_php_secpatch.py`

## 앱 배포: deskora (2026-11-30 적용)

2단계(슬랙·지라로 일 맡기기)에서 [배포 승인] 버튼이 부를 배포 스크립트. 지금은 손으로 실행하고, 봇 연결은 2단계 계획 2에서 함.
하는 일은 하나: **이 프로젝트를 origin/main에 있는 이 커밋으로 배포하고, 실패하면 되돌림.**

- 스크립트: `deploy/ops/app_deploy.py` → `/opt/acp/bin/app_deploy.py` (ops 알림 때문에 `php_secpatch.py`, `env_watch.py`와 같은 폴더에 둠)
- 설정: `/etc/acp-deploy/projects.json` (root 640, 형식: `deploy/ops/app-deploy-projects.example.json`)
- 코드 가져오기: 저장소 하나에만 쓰는 **읽기 전용 배포 키** `/etc/acp-deploy/keys/deskora` (deskora 사용자 소유, GitHub 배포 키 이름 `vps-deploy (read-only)`). VPS 클론의 origin은 SSH 주소
- 지금 배포된 커밋: `/var/lib/acp-deploy/deskora.json` (없으면 git HEAD)
- 동시 실행 잠금: `/run/acp-deploy/deskora.lock`

순서: 잠금 → 끊긴 배포 기록 확인 → `git fetch` → 대상 판단(main에 없는 커밋·오래된 커밋 거절) → 지금 이미지를 `<컨테이너>:deploy-backup`으로 태그(실패하면 아무것도 안 바꾸고 멈춤) → 상태 파일에 `in_progress` 기록 → `git reset --hard <커밋>`(HEAD가 실제로 옮겨졌는지 확인) → `compose build api web` → `up -d --no-deps`(mongo는 건드리지 않음) → 사이트와 `/api/health`가 200인지 확인(최대 7번) → 실패하면 백업 이미지와 이전 커밋으로 되돌림 → 결과를 ops 디스코드로 알림.

`git clean`은 쓰지 않음: VPS에만 있는 `compose.override.yaml`(추적 안 됨), `server/.env`(ignore), 상위 폴더의 `nginx-perf.conf`, `mongo-keyfile`은 배포가 건드리지 않음.

| 결과 | 뜻 | 종료 코드 |
|---|---|---|
| `deployed` | 배포 완료, 상태 확인 통과 | 0 |
| `already_deployed` | 이미 그 커밋 (기록만 맞춤, 재시작 없음) | 0 |
| `busy` | 다른 배포가 진행 중, 아무것도 안 함 | 75 |
| `rejected` | 형식 오류, 모르는 프로젝트, main에 없는 커밋, 코드 가져오기 실패 | 1 |
| `stale` | 이미 배포된 것보다 오래된 커밋 | 1 |
| `build_failed` | 빌드 실패, 실행 중인 사이트는 그대로 | 1 |
| `preflight_failed` | 백업 태그·컨테이너 정보·git 이동 실패, 사이트는 그대로 | 1 |
| `interrupted` | 이전 배포가 중간에 끊긴 기록이 있어 막음 (critical 알림) | 1 |
| `rolled_back` | 상태 확인 실패 → 이전 버전으로 되돌림, 사이트 정상 | 1 |
| `rollback_failed` | 되돌린 뒤에도 비정상, 바로 확인 필요 (critical 알림) | 1 |

- 수동 실행: `sudo python3 /opt/acp/bin/app_deploy.py deploy deskora <40자리 커밋>` (결과는 JSON 한 줄)
- `interrupted`가 나오면: 사이트 응답, `docker ps`, `git -C … rev-parse HEAD`를 확인해 실제 상태를 맞춘 뒤 `/var/lib/acp-deploy/deskora.json`에서 `in_progress`를 지우고 `sha`를 실제 배포된 커밋으로 적음
- 보안 패치와 같은 잠금: secpatch 대상에 `"deploy_lock": "deskora"`가 있으면 배포 중에는 패치를 다음 날로 미룸 (deskora-web)
- SSH 강제 명령으로 실행되면 연결이 끊겨도(SIGHUP) 빌드를 계속함
- 강제 명령 모드: `app_deploy.py --ssh`는 `SSH_ORIGINAL_COMMAND`의 `deploy <프로젝트> <커밋>`만 받음 (봇용 SSH 키 연결은 계획 2)
- 손으로 되돌리기: `docker tag deskora-api:deploy-backup api-api && docker tag deskora-web:deploy-backup api-web` → `sudo -u deskora git -C /opt/apps/deskora-shopping-mall/api reset --hard <이전 커밋>` → `docker compose -p api --project-directory … -f compose.yaml -f compose.override.yaml up -d --no-build api web`
- 테스트: `python -m unittest deploy/ops/test_app_deploy.py`

## 슬랙 봇 #manager (MANAGER 조회·승인 요청)

설계: trueway-web-starter `docs/superpowers/specs/2026-12-21-manager-slack-ai-design.md`. 봇은 `#manager`에서 @ai 멘션을 받아 Claude Code(도구 없음)로 의도만 뽑고, MANAGER 봇 입구 `/api/bot/*`에 묻습니다. 바꾸는 일은 승인 요청만 만들고, 실행은 MANAGER [승인] 화면에서만 합니다.

준비 (각각 대표 승인 뒤에):
1. VPS 4에 내부 네트워크 만들기 (MANAGER INSTALL.md "Slack @ai 봇 입구"와 같은 것): `docker network create --internal --subnet 172.31.250.0/29 tw-bot`
2. MANAGER를 봇 입구가 있는 버전으로 배포 → MANAGER [연동]에서 [봇 열쇠 만들기]
3. 비밀값 파일 두 개 (`/opt/acp/slackbot/secrets/`, 소유자 uid 1500, 권한 600). 값은 화면에 보이지 않게 넣습니다:
   - `manager_api_key`: MANAGER 봇 열쇠
   - `claude_oauth_token`: PC에서 `claude setup-token`으로 만든 구독 토큰 (만료 1년)
   ```
   sudo install -m 600 -o 1500 -g 1500 /dev/null /opt/acp/slackbot/secrets/manager_api_key
   read -rs V && printf '%s' "$V" | sudo tee /opt/acp/slackbot/secrets/manager_api_key >/dev/null; unset V
   ```
   (`claude_oauth_token`도 같은 방법)
4. `/opt/acp/slackbot/config.json`에 `manager` 블록 추가 (형식: `bot/projects.example.json`): `channelId`는 비공개 채널 `#manager`의 ID, `apiUrl`은 `http://172.31.250.2:8091`, `allowedUsers`는 MANAGER 일을 시킬 수 있는 슬랙 사용자(개발 요청 허용 목록과 따로)
5. 새 이미지로 `compose.yaml` 다시 올리기. 로그 첫 줄에 `#manager 켜짐`이 보이면 연결됨

순서가 바뀌어도 괜찮습니다. 새 이미지는 `manager` 블록이 없으면 이전과 똑같이 동작하고, 블록이 있어도 열쇠 파일이 없거나 비어 있거나 블록이 잘못되면 #manager만 끄고 로그에 `#manager 꺼짐: <이유>`를 남깁니다. #deskora 등 기존 흐름은 그대로 돕니다.

확인: `#manager`에서 `@ai 백업 괜찮아?` → 스레드에 백업 상태. 다른 채널·다른 사람의 멘션은 #manager 일로 처리하지 않습니다.

되돌리기: `config.json`에서 `manager` 블록을 지우고 봇을 다시 올리면 #manager는 꺼지고 나머지는 그대로입니다. 열쇠가 샜다고 의심되면 MANAGER에서 봇 열쇠를 새로 만들면 이전 열쇠는 바로 막힙니다.

## 봇 반영 자동화 (`bot` 승인)

봇(`bot/`) 변경이 main에 들어오면 `bot` 워크플로가 이미지를 만들고, #dev-pipeline에 "봇 반영 승인 대기"를 보낸 뒤
`bot` 환경에서 대표 승인을 기다립니다. 승인되면 반영 전용 열쇠로 `acp-deploy@VPS 4`에 `deploy-bot <커밋>` 한 명령만 보냅니다.
네트워크·비밀값·`config.json`·`compose.yaml`은 이 경로로 바뀌지 않습니다(손으로, 따로 승인).

서버 스크립트: `deploy/ops/bot_deploy.py` → `/opt/acp/bin/bot_deploy.py` (root 755).

- deskora 배포가 진행 중이면(`/run/acp-deploy/deskora.lock`) 바꾸지 않고 `busy`로 끝남. 봇 반영끼리는 `/var/lib/acp-botdeploy/bot.lock`.
- 순서: 지금 이미지 기록 → 같으면 끝 → `docker pull` → `BOT_IMAGE=… docker compose -f /opt/acp/slackbot/compose.yaml up -d` → 정상 확인.
- 정상 기준(약 1~2분): 컨테이너 실행 중·재시작 0, 교체 뒤 로그에 `[bot] 시작:`, 컨테이너 안 `/slackbot/healthz` 200,
  교체 전에 `#manager 켜짐`이었다면 교체 뒤에도 켜짐(로그가 정리됐으면 `state.json`의 `manager`로 판단).
  모두 통과한 뒤 30초 더 지켜보고 재시작이 없어야 성공. 하나라도 어긋나면 이전 이미지로 되돌림.
- 명령마다 시간 제한(3분), GitHub 작업은 15분 제한. 봇 교체 중(보통 1분 안팎)에는 deskora 배포도 `busy`가 됨.
- 로그는 시작 줄만 찾고 출력하지 않음.

| 결과 | 뜻 | 알림 |
|---|---|---|
| `deployed` | 새 버전으로 바뀜 | #dev-pipeline |
| `already_deployed` | 이미 그 버전 | #dev-pipeline |
| `busy` | deskora 배포 또는 다른 봇 반영 중. 끝난 뒤 다시 실행(Re-run) | #ops-alerts 경고 |
| `rolled_back` | 새 버전이 정상 기준을 못 넘어 이전 버전으로 되돌림 | #ops-alerts 경고 |
| `rollback_failed` | 되돌리기도 실패. 봇이 멈춰 있을 수 있음 | #ops-alerts 긴급 |
| `rejected` | 잘못된 명령 또는 이미지 받기 실패(main에서 만든 커밋이 아님) | #ops-alerts 긴급 |

설치(한 번, 대표 승인 뒤):

```bash
sudo install -m 755 -o root -g root deploy/ops/bot_deploy.py /opt/acp/bin/bot_deploy.py
sudo install -d -m 700 -o acp-deploy -g acp-deploy /var/lib/acp-botdeploy
# 새 열쇠: ssh-keygen -t ed25519 -N "" -C acp-deploy-bot -f <임시파일> → 공개키만 서버에, 개인키는 GitHub 비밀값에만, 임시파일 삭제
# /home/acp-deploy/.ssh/authorized_keys 에 한 줄 추가:
restrict,command="/opt/acp/bin/bot_deploy.py --ssh" ssh-ed25519 AAAA... acp-deploy-bot
```

GitHub: 환경 `bot`(필수 검토자 대표, 배포 브랜치 main만), 비밀값 `BOT_DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`, `DEPLOY_PORT`(선택).
첫 실행은 지금 실행 중인 커밋으로 해서 `already_deployed`를 확인함.

손으로 되돌리기: 이전에 성공한 `bot` 실행의 `deploy` 작업을 Re-run 하거나, 서버에서

```bash
sudo -u acp-deploy env SSH_ORIGINAL_COMMAND="deploy-bot <이전 커밋 40자리>" /opt/acp/bin/bot_deploy.py --ssh
```

이전 커밋은 `/var/lib/acp-botdeploy/state.json`의 `previous`.
