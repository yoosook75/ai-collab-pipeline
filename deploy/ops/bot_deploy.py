#!/usr/bin/env python3
"""Bot image swap on VPS 4 (acp-slackbot). Stdlib only.

Does exactly one thing: run the bot from ghcr.io/yoosook75/acp-slackbot:<sha>, verify, roll back on failure.

  bot_deploy.py deploy-bot <40-hex sha>
  bot_deploy.py --ssh            forced-command mode: reads SSH_ORIGINAL_COMMAND ("deploy-bot <sha>")

Prints one JSON line {"result", "sha", "previous", "detail"}.
result: deployed | already_deployed | rolled_back | rollback_failed | busy | rejected
Never prints container logs: they are only searched for the start line.
"""
import json
import os
import re
import subprocess
import time

REPO = "ghcr.io/yoosook75/acp-slackbot"
CONTAINER = "acp-slackbot"
COMPOSE = "/opt/acp/slackbot/compose.yaml"
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
START = "[bot] 시작:"
MANAGER_ON = "#manager 켜짐"
HEALTH_JS = ("fetch('http://127.0.0.1:3000/slackbot/healthz',{signal:AbortSignal.timeout(3000)})"
             ".then(r=>process.exit(r.ok?0:1),()=>process.exit(1))")
BUSY_DESKORA = "deskora 배포 중이라 봇을 바꾸지 않았습니다. 배포가 끝난 뒤 다시 실행해 주세요."
EXIT = {"deployed": 0, "already_deployed": 0, "busy": 75}


def run_cmd(cmd, timeout=180):
    """(returncode, combined output). A hung command counts as failed (124) so no lock is held forever."""
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, "timeout"
    return p.returncode, (p.stdout or "").strip()


def utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def parse_command(text):
    """'deploy-bot <sha>' -> sha. Anything else raises ValueError."""
    parts = (text or "").split(" ")
    if len(parts) != 2 or parts[0] != "deploy-bot" or not SHA_RE.match(parts[1]):
        raise ValueError("expected: deploy-bot <40 lowercase hex sha>")
    return parts[1]


def image_of(sha):
    return f"{REPO}:{sha}"


def tag_of(image):
    return image[len(REPO) + 1:] if image and image.startswith(REPO + ":") else image


def _try_lock(path, mode, kind):
    """Non-blocking flock; returns the open file or None when someone else holds it."""
    import fcntl
    f = open(path, mode)
    try:
        fcntl.flock(f.fileno(), kind | fcntl.LOCK_NB)
        return f
    except OSError:
        f.close()
        return None


def _write_state(lock_dir, state):
    path = os.path.join(lock_dir, "state.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, path)


def _read_state(lock_dir):
    try:
        with open(os.path.join(lock_dir, "state.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _swap(run, image):
    rc, _ = run(["env", f"BOT_IMAGE={image}", "docker", "compose", "-f", COMPOSE, "up", "-d"])
    return rc == 0


def _last_start(log):
    return next((ln for ln in reversed(log.splitlines()) if ln.startswith(START)), None)


def _healthy(run, since, need_manager, sleep, tries, wait, stable):
    """(ok, reason). All of: running with no restarts, start line since `since`, healthz 200,
    and '#manager 켜짐' on the start line when it was on before."""
    reason = "봇이 시작 줄을 남기지 않았습니다"
    for _ in range(tries):
        sleep(wait)
        rc, out = run(["docker", "inspect", "-f", "{{.State.Status}} {{.RestartCount}}", CONTAINER])
        status, _, restarts = out.partition(" ")
        if rc != 0 or status != "running":
            reason = "컨테이너가 실행 중이 아닙니다"
            continue
        if restarts.strip() not in ("", "0"):
            return False, "컨테이너가 다시 시작되고 있습니다"
        _, log = run(["docker", "logs", "--since", since, CONTAINER])
        start = _last_start(log)
        if start is None:
            reason = "봇이 시작 줄을 남기지 않았습니다"
            continue
        if need_manager and MANAGER_ON not in start:
            return False, "#manager가 꺼진 채로 시작했습니다"
        rc, _ = run(["docker", "exec", CONTAINER, "node", "-e", HEALTH_JS])
        if rc == 0:
            # stay up for a while: a bot that dies seconds after starting must not count as deployed
            sleep(stable)
            rc, out = run(["docker", "inspect", "-f", "{{.State.Status}} {{.RestartCount}}", CONTAINER])
            if rc == 0 and out.strip() == "running 0":
                return True, ""
            return False, "시작 직후 컨테이너가 다시 시작되었습니다"
        reason = "상태 확인 주소가 응답하지 않습니다"
    return False, reason


def deploy(sha, run=run_cmd, sleep=time.sleep, lock_dir="/var/lib/acp-botdeploy",
           deskora_lock="/run/acp-deploy/deskora.lock", tries=12, wait=5, stable=30, now=utc_now):
    import fcntl
    out = {"result": "rejected", "sha": sha, "previous": None, "detail": ""}

    deskora = None
    if os.path.exists(deskora_lock):
        deskora = _try_lock(deskora_lock, "r", fcntl.LOCK_SH)
        if deskora is None:
            return {**out, "result": "busy", "detail": BUSY_DESKORA}
    os.makedirs(lock_dir, exist_ok=True)
    own = _try_lock(os.path.join(lock_dir, "bot.lock"), "a+", fcntl.LOCK_EX)
    if own is None:
        if deskora:
            deskora.close()
        return {**out, "result": "busy", "detail": "다른 봇 반영이 진행 중입니다."}
    try:
        return _deploy_locked(sha, run, sleep, lock_dir, (tries, wait, stable), now, out)
    finally:
        own.close()
        if deskora:
            deskora.close()


def _deploy_locked(sha, run, sleep, lock_dir, timing, now, out):
    target = image_of(sha)
    rc, current = run(["docker", "inspect", "-f", "{{.Config.Image}}", CONTAINER])
    current = current.strip() if rc == 0 and current.strip() else None
    out["previous"] = tag_of(current)
    if current == target:
        return {**out, "result": "already_deployed", "detail": "이미 이 버전으로 실행 중입니다."}

    prior = _read_state(lock_dir)
    need_manager = False
    if current:
        _, old_log = run(["docker", "logs", CONTAINER])
        start = _last_start(old_log)
        # the start line rotates out of long-running logs: fall back to what the last deploy saw
        need_manager = MANAGER_ON in start if start else bool(prior.get("manager"))

    rc, _ = run(["docker", "pull", target])
    if rc != 0:
        return {**out, "detail": "이미지를 받지 못했습니다. main에서 만들어진 커밋인지 확인해 주세요."}

    _write_state(lock_dir, {**prior, "in_progress": sha})

    since = now()
    if _swap(run, target):
        ok, reason = _healthy(run, since, need_manager, sleep, *timing)
    else:
        ok, reason = False, "새 이미지로 올리지 못했습니다"
    if ok:
        _, new_log = run(["docker", "logs", "--since", since, CONTAINER])
        _write_state(lock_dir, {"sha": sha, "previous": out["previous"],
                                "manager": MANAGER_ON in (_last_start(new_log) or "")})
        return {**out, "result": "deployed", "detail": "봇을 새 버전으로 바꿨습니다."}

    if not current:
        return {**out, "result": "rollback_failed", "detail": f"{reason}. 되돌릴 이전 이미지가 없습니다."}
    since = now()
    if _swap(run, current):
        back, why = _healthy(run, since, need_manager, sleep, *timing)
    else:
        back, why = False, "이전 이미지로 올리지 못했습니다"
    if back:
        _write_state(lock_dir, {k: v for k, v in {**prior, "sha": tag_of(current)}.items() if k != "in_progress"})
        return {**out, "result": "rolled_back", "detail": f"{reason}. 이전 버전으로 되돌렸습니다."}
    return {**out, "result": "rollback_failed", "detail": f"{reason}. 되돌리기도 실패했습니다: {why}."}


def _ignore_hangup():
    """SSH 연결이 끊겨도(SIGHUP) 교체 도중 죽지 않게 함."""
    import signal
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, signal.SIG_IGN)


def main(argv=None, environ=None, run=run_cmd, **kwargs):
    import sys
    argv = sys.argv[1:] if argv is None else argv
    environ = os.environ if environ is None else environ
    try:
        if argv == ["--ssh"]:
            _ignore_hangup()
            text = environ.get("SSH_ORIGINAL_COMMAND", "")
        elif len(argv) == 2:
            text = " ".join(argv)
        else:
            raise ValueError("usage: bot_deploy.py deploy-bot <sha> | --ssh")
        sha = parse_command(text)
    except ValueError as e:
        print(json.dumps({"result": "rejected", "sha": None, "previous": None, "detail": str(e)}, ensure_ascii=False))
        return 1
    out = deploy(sha, run=run, **kwargs)
    print(json.dumps(out, ensure_ascii=False), flush=True)
    return EXIT.get(out["result"], 1)


if __name__ == "__main__":
    raise SystemExit(main())
