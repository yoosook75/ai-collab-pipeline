#!/usr/bin/env python3
"""App deploy for projects on the shared VPS (first: deskora). Stdlib only.

Does exactly one thing: deploy <project> at <commit on origin/main>, verify, roll back on failure.

  app_deploy.py deploy <project> <40-hex sha>
  app_deploy.py --ssh            forced-command mode: reads SSH_ORIGINAL_COMMAND ("deploy <project> <sha>")

Prints one JSON line {"result", "project", "sha", "previous", "detail"}.
result: deployed | already_deployed | rolled_back | rollback_failed | build_failed | preflight_failed |
        interrupted | busy | stale | rejected
"""
import json
import os
import re
import subprocess

CONFIG = os.environ.get("APP_DEPLOY_CONFIG", "/etc/acp-deploy/projects.json")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
REQUIRED_KEYS = ("dir", "git_user", "compose_files", "services", "containers", "health", "resolve", "deploy_key")


def run_cmd(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    return p.returncode, (p.stdout or p.stderr).strip()


def load_projects(path=CONFIG):
    with open(path, encoding="utf-8") as f:
        projects = json.load(f)
    for name, p in projects.items():
        missing = [k for k in REQUIRED_KEYS if k not in p]
        if missing:
            raise ValueError(f"{name}: missing {', '.join(missing)}")
    return projects


def parse_command(text, projects):
    """'deploy <project> <sha>' -> (project, sha). Anything else raises ValueError."""
    parts = (text or "").split(" ")
    if len(parts) != 3 or parts[0] != "deploy":
        raise ValueError("expected: deploy <project> <40-hex sha>")
    _, project, sha = parts
    if project not in projects:
        raise ValueError(f"unknown project: {project}")
    if not SHA_RE.match(sha):
        raise ValueError("sha must be 40 lowercase hex characters")
    return project, sha


def git(project, *args):
    return ["sudo", "-u", project["git_user"], "git", "-C", project["dir"], *args]


def is_ancestor(run, project, a, b):
    rc, _ = run(git(project, "merge-base", "--is-ancestor", a, b))
    return rc == 0


def classify_target(run, project, sha, deployed):
    """ok | rejected (not on origin/<branch>) | stale (older than deployed) | already_deployed."""
    branch = project.get("branch", "main")
    if not is_ancestor(run, project, sha, f"origin/{branch}"):
        return "rejected"
    if deployed == sha:
        return "already_deployed"
    if deployed and is_ancestor(run, project, sha, deployed):
        return "stale"
    return "ok"


# ---------- execution ----------

BACKUP_TAG = "deploy-backup"
EXIT = {"deployed": 0, "already_deployed": 0, "busy": 75}


def acquire_lock(lock_dir, name):
    """Non-blocking exclusive lock per project; returns a handle or None if someone holds it."""
    os.makedirs(lock_dir, exist_ok=True)
    f = open(os.path.join(lock_dir, f"{name}.lock"), "a+")
    try:
        try:
            import fcntl
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except ImportError:  # Windows (local tests only)
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        f.close()
        return None
    return f


def release_lock(f):
    if f is None:
        return
    try:
        try:
            import fcntl
            fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        except ImportError:
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
    finally:
        f.close()


def _state_path(state_dir, name):
    return os.path.join(state_dir, f"{name}.json")


def load_state(state_dir, name):
    try:
        with open(_state_path(state_dir, name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def read_state(state_dir, name):
    return load_state(state_dir, name).get("sha")


def write_state(state_dir, name, sha, in_progress=None):
    """Atomically record the deployed sha; in_progress marks a run that has started changing things."""
    import datetime
    os.makedirs(state_dir, exist_ok=True)
    data = {"sha": sha, "at": datetime.datetime.now(datetime.timezone.utc).isoformat()}
    if in_progress:
        data["in_progress"] = in_progress
    path = _state_path(state_dir, name)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def _healthy(run, project, retries, retry_wait):
    import time
    for attempt in range(retries + 1):
        codes = []
        for url in project["health"]:
            _, code = run(["curl", "-s", "-o", "/dev/null", "-m", "15", "-w", "%{http_code}",
                           "--resolve", project["resolve"], url])
            codes.append(code)
        if all(c == "200" for c in codes):
            return True
        if attempt < retries:
            time.sleep(retry_wait)
    return False


def deploy(project_name, sha, projects, run=run_cmd, settle=10, retries=6, retry_wait=5,
           lock_dir="/run/acp-deploy", state_dir="/var/lib/acp-deploy", send=None):
    import time
    if send is None:
        from php_secpatch import send  # noqa: F811  (ops Discord channel)
    p = projects[project_name]
    short = lambda s: (s or "-")[:7]  # noqa: E731
    out = {"result": "", "project": project_name, "sha": sha, "previous": None, "detail": ""}

    def finish(result, detail="", level=None, title=None):
        out.update(result=result, detail=detail)
        if level:
            body = f"커밋 {short(sha)} (이전 {short(out['previous'])})" + (f"\n{detail}" if detail else "")
            try:
                send(title, body, level)
            except Exception as e:  # 알림 실패가 배포 결과를 바꾸지 않게
                out["detail"] = (out["detail"] + f" / 알림 실패: {e}").strip(" /")
        return out

    def preflight_failed(detail):
        return finish("preflight_failed", detail, "warn", f"배포 중단 · 준비 실패 · {project_name} {short(sha)}")

    lock = acquire_lock(lock_dir, project_name)
    if lock is None:
        return finish("busy", "다른 배포가 진행 중")
    try:
        state = load_state(state_dir, project_name)
        if state.get("in_progress"):
            ip = state["in_progress"]
            return finish("interrupted",
                          f"이전 배포({short(ip.get('sha'))})가 중간에 끊긴 기록이 있음. 사이트·이미지·git 상태를 확인한 뒤 "
                          f"{_state_path(state_dir, project_name)}의 in_progress를 지워야 다음 배포가 가능",
                          "critical", f"배포 막힘 · 이전 배포가 중간에 끊김 · {project_name}")

        branch = p.get("branch", "main")
        ssh = f"ssh -i {p['deploy_key']} -o IdentitiesOnly=yes -o BatchMode=yes"
        rc, msg = run(["sudo", "-u", p["git_user"], "env", f"GIT_SSH_COMMAND={ssh}",
                       "git", "-C", p["dir"], "fetch", "origin", branch])
        if rc != 0:
            return finish("rejected", f"코드를 가져오지 못함: {msg[-200:]}")

        previous = state.get("sha")
        if not previous:
            _, head = run(git(p, "rev-parse", "HEAD"))
            previous = head if SHA_RE.match(head or "") else None
        out["previous"] = previous

        verdict = classify_target(run, p, sha, previous)
        if verdict == "already_deployed":
            write_state(state_dir, project_name, sha)
            return finish(verdict)
        if verdict != "ok":
            why = {"rejected": f"origin/{branch}에 없는 커밋", "stale": "이미 배포된 것보다 오래된 커밋"}[verdict]
            return finish(verdict, why)

        # --- 바꾸기 전 준비: 하나라도 실패하면 아무것도 건드리지 않고 멈춤 ---
        services = p["services"]
        images = {}
        for svc in services:
            c = p["containers"][svc]
            rc1, img_id = run(["docker", "inspect", "-f", "{{.Image}}", c])
            rc2, img_name = run(["docker", "inspect", "-f", "{{.Config.Image}}", c])
            if rc1 != 0 or rc2 != 0 or not img_id or not img_name:
                return preflight_failed(f"{c} 컨테이너 정보를 읽지 못함")
            images[svc] = img_name
            rc, msg = run(["docker", "tag", img_id, f"{c}:{BACKUP_TAG}"])
            if rc != 0:
                return preflight_failed(f"{c} 백업 태그 실패: {msg[-200:]}")
        rc, compose_project = run(["docker", "inspect", "-f",
                                   '{{index .Config.Labels "com.docker.compose.project"}}', p["containers"][services[0]]])
        if rc != 0 or not compose_project:
            return preflight_failed("compose 프로젝트 이름을 읽지 못함")
        compose = ["docker", "compose", "-p", compose_project, "--project-directory", p["dir"]]
        for f in p["compose_files"]:
            compose += ["-f", f"{p['dir']}/{f}"]
        # --no-deps: 앱 배포가 mongo 같은 의존 서비스를 다시 만들지 않게
        up = compose + ["up", "-d", "--no-deps"]

        # 여기서부터 바뀜: 끊기면 다음 실행이 알아챌 수 있도록 먼저 표시
        write_state(state_dir, project_name, previous, in_progress={"sha": sha, "previous": previous})

        def restore(reason, level):
            for svc in services:
                run(["docker", "tag", f"{p['containers'][svc]}:{BACKUP_TAG}", images[svc]])
            if previous:
                run(git(p, "reset", "--hard", previous))
            run(up + ["--no-build", *services])
            time.sleep(settle)
            if _healthy(run, p, retries, retry_wait):
                write_state(state_dir, project_name, previous)
                return finish("rolled_back", f"{reason} → 이전 버전으로 되돌림, 사이트 정상", level,
                              f"배포 실패 · 되돌림 완료 · {project_name} {short(sha)}")
            return finish("rollback_failed", f"{reason}, 되돌린 뒤에도 비정상. 바로 확인 필요", "critical",
                          f"배포 실패 · 되돌림도 실패 · {project_name}")

        try:
            rc, msg = run(git(p, "reset", "--hard", sha))
            _, head = run(git(p, "rev-parse", "HEAD"))
            if rc != 0 or head != sha:
                if previous:
                    run(git(p, "reset", "--hard", previous))
                write_state(state_dir, project_name, previous)
                return preflight_failed(f"git을 {short(sha)}로 옮기지 못함: {msg[-200:]}")

            rc, msg = run(compose + ["build", *services])
            if rc != 0:
                if previous:
                    run(git(p, "reset", "--hard", previous))
                write_state(state_dir, project_name, previous)
                return finish("build_failed", f"빌드 실패, 사이트는 그대로: {msg[-300:]}", "warn",
                              f"배포 실패 · 빌드 오류 · {project_name} {short(sha)}")

            rc, msg = run(up + services)
            if rc != 0:
                return restore(f"컨테이너 시작 실패: {msg[-200:]}", "warn")
            time.sleep(settle)
            if _healthy(run, p, retries, retry_wait):
                write_state(state_dir, project_name, sha)
                return finish("deployed", "", "info", f"배포 완료 · {project_name} {short(sha)}")
            return restore("상태 확인 실패", "warn")
        except Exception as e:  # 예상 못 한 오류: 되돌리고 반드시 알림
            try:
                return restore(f"예상 못 한 오류({type(e).__name__}: {e})", "critical")
            except Exception as e2:
                return finish("rollback_failed", f"오류 {e} 뒤 되돌리기도 실패: {e2}", "critical",
                              f"배포 실패 · 되돌림도 실패 · {project_name}")
    finally:
        release_lock(lock)


def _ignore_hangup():
    """SSH 연결이 끊겨도(SIGHUP) 빌드 도중 죽지 않게 함."""
    import signal
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, signal.SIG_IGN)


def main(argv=None, environ=None, run=run_cmd, projects=None, **kwargs):
    import sys
    argv = sys.argv[1:] if argv is None else argv
    environ = os.environ if environ is None else environ
    out = {"result": "rejected", "project": None, "sha": None, "previous": None, "detail": ""}
    try:
        projects = projects if projects is not None else load_projects()
        if argv == ["--ssh"]:
            _ignore_hangup()
            text = environ.get("SSH_ORIGINAL_COMMAND", "")
        elif len(argv) == 3:
            text = " ".join(argv)
        else:
            raise ValueError("usage: app_deploy.py deploy <project> <sha> | --ssh")
        project, sha = parse_command(text, projects)
    except (ValueError, OSError) as e:
        out["detail"] = str(e)
        print(json.dumps(out, ensure_ascii=False))
        return 1
    out = deploy(project, sha, projects, run=run, **kwargs)
    print(json.dumps(out, ensure_ascii=False))
    return EXIT.get(out["result"], 1)


if __name__ == "__main__":
    raise SystemExit(main())
