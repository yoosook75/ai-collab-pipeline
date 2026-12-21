# 봇 반영 자동화 설계 (짧은 설계)

2026-12-21 · 대표 요청: "봇 반영 자동화 설계 시작해 줘"

## 왜

봇(`bot/`)을 고칠 때마다 VPS 4에 들어가 `BOT_IMAGE`를 바꿔 손으로 올리고 있다. 서버에 손대지 않고 GitHub 화면의 승인 버튼 하나로 반영되게 한다. 매번 대표 승인을 받는다는 원칙은 그대로 둔다.

## 범위

- 하는 일: 봇 이미지 교체(`/opt/acp/slackbot`의 `acp-slackbot` 컨테이너), 정상 확인, 실패하면 이전 이미지로 자동 되돌리기, 알림.
- 하지 않는 일: 네트워크, 비밀값, `config.json`, `compose.yaml` 변경, MANAGER. 이것들은 지금처럼 손으로, 따로 승인받아 바꾼다.
- 안 되는 일: 승인 없는 교체. 봇이 자기 자신을 교체하는 것(봇이 가진 열쇠로는 봇 교체를 할 수 없다).

## 방법 (대표 선택: 앱 운영 배포와 같은 틀)

검토한 것:
- **앱 운영 배포와 같은 틀 (선택):** GitHub 승인 → 명령 하나만 받는 SSH 열쇠 → 서버 스크립트. 이미 검증된 방식이고 알림·승인 화면을 그대로 쓴다.
- 봇이 가진 deskora 배포 경로에 얹기: 봇이 자기 자신을 바꿀 수 있게 되어 제외.
- 서버가 새 이미지를 스스로 받기(Watchtower 등): 승인 단계가 없어 제외.
- MANAGER에서 교체: MANAGER에 `/opt/acp` Docker 권한을 줘야 해서 제외.

## 흐름

1. `bot` 워크플로: main에 `bot/` 변경이 들어오면 지금처럼 시험 → 이미지(`ghcr.io/yoosook75/acp-slackbot:<커밋>`) 빌드.
2. 이미지가 만들어지면 #dev-pipeline에 "봇 반영 승인 대기: <커밋>" 알림, `deploy` 작업은 GitHub 환경 `bot`에서 대표 승인을 기다린다(필수 검토자: 대표). 같은 시간에 하나만 실행(`concurrency: deploy-bot`, 취소 안 함).
3. 승인되면 환경 `bot`의 비밀값(봇 반영 전용 SSH 열쇠, 서버 주소·지문)으로 `acp-deploy@VPS 4`에 접속해 `deploy-bot <40자리 커밋>`만 보낸다. 열쇠는 작업이 끝나기 전에 지운다.
4. 서버 `authorized_keys`: `restrict,command="/opt/acp/bin/bot_deploy.py --ssh" ssh-ed25519 … acp-deploy-bot`. 이 열쇠는 이 명령 하나만 실행한다.
5. 결과에 따라 알림: 성공 → #dev-pipeline "봇 반영 완료", 되돌림 → #ops-alerts 경고, 되돌리기도 실패 → #ops-alerts 긴급(손으로 되돌리는 명령 포함).

## 서버 스크립트 `bot_deploy.py` (표준 라이브러리만, `app_deploy.py`와 같은 모양)

- 받는 것: `deploy-bot <40자리 소문자 16진수>`만. 다른 것은 `rejected`.
- 잠금:
  - 봇 반영끼리: `/var/lib/acp-botdeploy/bot.lock` (acp-deploy 소유 700 폴더, 설치 때 만듦). 잡혀 있으면 `busy`.
  - **deskora 배포 중이면 교체하지 않는다**: `/run/acp-deploy/deskora.lock`을 읽기로 열어 공유 잠금을 바로 못 잡으면 `busy`("deskora 배포 중이라 봇을 바꾸지 않았습니다. 배포가 끝난 뒤 다시 실행해 주세요."). 봇이 배포 결과를 알리는 중에 사라지지 않게 하기 위함.
- 순서: 잠금 → 지금 이미지 기록(`docker inspect acp-slackbot`) → 같은 이미지면 `already_deployed` → `docker pull`(실패하면 `rejected`: main에서 만들어진 이미지만 있다) → 상태 파일에 `in_progress` → `BOT_IMAGE=<새 이미지> docker compose -f /opt/acp/slackbot/compose.yaml up -d` → 정상 확인 → 성공이면 상태 파일에 `sha`, `previous` 기록.
- **정상 기준 (90초 안에 모두):**
  - 컨테이너가 `running`이고 재시작 횟수가 늘지 않음
  - 새로 뜬 뒤의 로그에 `[bot] 시작:` 줄이 있음(슬랙 연결과 GitHub 앱 인증까지 끝났다는 뜻)
  - 컨테이너 안에서 `http://localhost:3000/slackbot/healthz`가 200
  - 교체 전 로그에 `#manager 켜짐`이 있었다면 새 로그에도 있음(설정·열쇠 문제로 #manager만 조용히 꺼지는 것을 실패로 본다)
- 실패 → 이전 이미지로 같은 방법으로 다시 올리고 같은 기준으로 확인 → `rolled_back`(종료 1) 또는 `rollback_failed`(종료 1, 긴급).
- 결과: JSON 한 줄 `{"result","sha","previous","detail"}`. result: `deployed | already_deployed | rolled_back | rollback_failed | busy | rejected`.
- 로그나 결과에 비밀값을 넣지 않는다(컨테이너 로그는 시작 줄만 찾고 출력하지 않는다).
- 손으로 되돌리기: 이전에 성공한 `bot` 실행의 `deploy` 작업을 다시 실행(Re-run)하거나, 서버에서 `sudo -u acp-deploy env SSH_ORIGINAL_COMMAND="deploy-bot <이전 커밋>" /opt/acp/bin/bot_deploy.py --ssh`. 상태 파일 `/var/lib/acp-botdeploy/state.json`에 이전 커밋이 있다.

## 설치 (한 번, 대표 승인 뒤)

- 서버: `bot_deploy.py`를 `/opt/acp/bin/`(root 755)에, `/var/lib/acp-botdeploy`(acp-deploy 700), `authorized_keys`에 위 한 줄 추가.
- GitHub: 환경 `bot`(필수 검토자 대표, main 브랜치만), 비밀값 `BOT_DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_PORT`, `DEPLOY_KNOWN_HOSTS`.
- 열쇠는 새로 만들고 개인 열쇠는 GitHub 비밀값에만 둔다(만든 파일은 바로 지움).
- 첫 실행은 지금 이미지와 같은 커밋으로 해서 `already_deployed`를 확인한 뒤, 다음 봇 변경에서 실제 교체를 본다.

## 만드는 사람에게 맡기는 것

- 정상 확인의 시도 간격, 로그를 읽는 방법(`docker logs --since <시작 시각>`).
- 시험: `app_deploy.py`처럼 `run` 함수를 바꿔 끼워 명령 순서·결과를 확인하는 `unittest`(성공, 같은 이미지, 받기 실패, deskora 배포 중, 봇 반영 중, 정상 확인 실패→되돌림, 되돌리기도 실패, #manager 꺼짐→되돌림, 잘못된 명령). CI `script-tests`에 추가.
