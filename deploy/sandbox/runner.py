#!/usr/bin/env python3
"""rbbrowser code sandbox runner.

Runs inside a container with NO network, a read-only root filesystem and a
memory/CPU/process cap. It watches /jobs/queue for jobs written by rbbrowser,
runs each one as the unprivileged user 65534 (nobody) with time, memory,
file-size and process limits, and writes the result to /jobs/done/<id>.

Job layout (written by rbbrowser):
  /jobs/queue/<id>/job.json    {"timeout": 60}
  /jobs/queue/<id>/main.py     the code
  /jobs/queue/<id>/in/...      input files (copied into the working folder)
Result:
  /jobs/done/<id>/result.json  exit code, stdout, stderr, timing, output files
  /jobs/done/<id>/out/...      files the code saved in out/
"""
import json, os, resource, shutil, signal, subprocess, sys, time

JOBS = "/jobs"
UID = GID = 65534
MAX_TIMEOUT = int(os.environ.get("SANDBOX_MAX_TIMEOUT", "300"))
MEM_BYTES = int(os.environ.get("SANDBOX_MEM_MB", "1024")) * 1024 * 1024
FILE_BYTES = int(os.environ.get("SANDBOX_FILE_MB", "100")) * 1024 * 1024
OUT_TAIL = 20000
PYLIB = os.environ.get("SANDBOX_PYLIB", "/pylib/site")
HARNESS = "/pylib/harness.py"

for d in ("queue", "run", "done"):
    os.makedirs(os.path.join(JOBS, d), exist_ok=True)
    os.chmod(os.path.join(JOBS, d), 0o711 if d == "run" else 0o700)
os.chmod(JOBS, 0o711)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def reap():
    """Collect exited children (orphans of sandboxed code come to us as subreaper)."""
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            return


def kill_all_nobody():
    """Kill every process owned by the sandbox user (a child that drops to it and signals -1)."""
    pid = os.fork()
    if pid == 0:
        try:
            os.setgroups([]); os.setgid(GID); os.setuid(UID)
            os.kill(-1, signal.SIGKILL)
        except Exception:
            pass
        os._exit(0)
    os.waitpid(pid, 0)
    for _ in range(20):  # give killed processes a moment, then collect them
        time.sleep(0.05); reap()


def clean_tmp():
    for name in os.listdir("/tmp"):
        p = os.path.join("/tmp", name)
        try:
            shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.unlink(p)
        except Exception:
            pass


def chown_tree(path):
    for root, dirs, files in os.walk(path):
        os.chown(root, UID, GID)
        for f in files:
            try: os.chown(os.path.join(root, f), UID, GID, follow_symlinks=False)
            except Exception: pass


def demote(timeout):
    def fn():
        os.setsid()
        os.setgroups([]); os.setgid(GID); os.setuid(UID)
        resource.setrlimit(resource.RLIMIT_AS, (MEM_BYTES * 2, MEM_BYTES * 2))  # address space (BLAS reserves extra)
        resource.setrlimit(resource.RLIMIT_DATA, (MEM_BYTES, MEM_BYTES))
        resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_BYTES, FILE_BYTES))
        resource.setrlimit(resource.RLIMIT_NPROC, (64, 64))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
        resource.setrlimit(resource.RLIMIT_CPU, (timeout + 5, timeout + 5))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.umask(0o022)
    return fn


def tail(path):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2); size = f.tell(); f.seek(max(0, size - OUT_TAIL))
            data = f.read().decode("utf-8", "replace")
        return ("…(earlier output cut)…\n" if size > OUT_TAIL else "") + data
    except Exception:
        return ""


def run_job(jid):
    src = os.path.join(JOBS, "queue", jid)
    job_dir = os.path.join(JOBS, "run", jid)
    os.rename(src, job_dir)
    os.chmod(job_dir, 0o711)
    try:
        spec = json.load(open(os.path.join(job_dir, "job.json")))
    except Exception:
        spec = {}
    timeout = max(1, min(int(spec.get("timeout") or 60), MAX_TIMEOUT))
    work = os.path.join(job_dir, "work")
    os.makedirs(os.path.join(work, "out"), exist_ok=True)
    inp = os.path.join(job_dir, "in")
    if os.path.isdir(inp):
        for name in os.listdir(inp):
            shutil.move(os.path.join(inp, name), os.path.join(work, name))
    shutil.move(os.path.join(job_dir, "main.py"), os.path.join(work, "main.py"))
    chown_tree(work)
    os.chmod(work, 0o700)

    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": work, "TMPDIR": "/tmp", "LANG": "C.UTF-8",
        "PYTHONPATH": PYLIB, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1", "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": "/tmp/mpl", "OPENBLAS_NUM_THREADS": "2", "OMP_NUM_THREADS": "2", "MKL_NUM_THREADS": "2",
    }
    so, se = os.path.join(job_dir, "stdout.txt"), os.path.join(job_dir, "stderr.txt")
    t0 = time.time(); timed_out = False
    with open(so, "wb") as fo, open(se, "wb") as fe:
        p = subprocess.Popen([sys.executable, HARNESS, "main.py"] if os.path.exists(HARNESS) else [sys.executable, "main.py"],
                             cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=fo, stderr=fe, preexec_fn=demote(timeout), close_fds=True)
        try:
            code = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try: os.killpg(p.pid, signal.SIGKILL)
            except Exception: pass
            code = p.wait()
    kill_all_nobody()
    clean_tmp()
    dur = round(time.time() - t0, 2)

    # Collect outputs (regular files only, no links), then hand everything back to root.
    done = os.path.join(JOBS, "done", jid)
    os.makedirs(os.path.join(done, "out"), exist_ok=True)
    files = []
    out_dir = os.path.join(work, "out")
    for root, dirs, fs in os.walk(out_dir):
        for f in fs:
            full = os.path.join(root, f)
            if os.path.islink(full) or not os.path.isfile(full):
                continue
            rel = os.path.relpath(full, out_dir)
            dest = os.path.join(done, "out", rel)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(full, dest)
            files.append({"name": rel, "bytes": os.path.getsize(dest)})
    sig = -code if code < 0 else None
    res = {
        "id": jid, "exit_code": code, "signal": sig, "timed_out": timed_out, "seconds": dur,
        "stdout": tail(so), "stderr": tail(se), "files": files,
        "memory_hit": bool(sig == signal.SIGKILL and not timed_out) or "MemoryError" in tail(se)[-2000:],
    }
    tmp = os.path.join(done, ".result.json")
    json.dump(res, open(tmp, "w"))
    os.rename(tmp, os.path.join(done, "result.json"))
    shutil.rmtree(job_dir, ignore_errors=True)
    log(f"job {jid}: exit={code} timeout={timed_out} {dur}s files={len(files)}")


def sweep_done():
    """Results nobody collected are removed after an hour."""
    cutoff = time.time() - 3600
    for name in os.listdir(os.path.join(JOBS, "done")):
        p = os.path.join(JOBS, "done", name)
        try:
            if os.path.getmtime(p) < cutoff: shutil.rmtree(p, ignore_errors=True)
        except Exception:
            pass


def main():
    try:  # become a subreaper so background processes started by code are ours to kill and collect
        import ctypes
        ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0)  # PR_SET_CHILD_SUBREAPER
    except Exception:
        pass
    log(f"sandbox runner ready (max {MAX_TIMEOUT}s, {MEM_BYTES // 2**20} MB per job, no network)")
    # Leftovers from a crash: fail them cleanly.
    for name in os.listdir(os.path.join(JOBS, "run")):
        shutil.rmtree(os.path.join(JOBS, "run", name), ignore_errors=True)
    last_sweep = 0
    while True:
        jobs = sorted(os.listdir(os.path.join(JOBS, "queue")), key=lambda n: os.path.getmtime(os.path.join(JOBS, "queue", n)))
        for jid in jobs:
            if not jid.replace("-", "").isalnum():
                continue
            try:
                run_job(jid)
            except Exception as e:
                log(f"job {jid} failed: {e}")
                done = os.path.join(JOBS, "done", jid); os.makedirs(done, exist_ok=True)
                json.dump({"id": jid, "error": f"sandbox error: {e}"}, open(os.path.join(done, "result.json"), "w"))
                shutil.rmtree(os.path.join(JOBS, "run", jid), ignore_errors=True)
                kill_all_nobody(); clean_tmp()
        reap()
        if time.time() - last_sweep > 600:
            sweep_done(); last_sweep = time.time()
        time.sleep(0.3)


if __name__ == "__main__":
    main()
