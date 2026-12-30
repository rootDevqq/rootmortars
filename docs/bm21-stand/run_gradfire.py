"""Runs the rootmortars BM-21 firing stand on a dedicated server with the WIU Krynki mod set.

py -3 run_gradfire.py <tag> [extra server args...]   e.g.  run_gradfire.py calm   /  run_gradfire.py wind -rmGradWind=15
Kills only its own PID. Copies the console.log to results/<tag>.log.
"""
import glob, os, re, shutil, subprocess, sys, time

WB = os.environ.get("WIU_WORKBENCH", os.path.expanduser(os.path.join("~", "OneDrive", "Documents", "My Games", "ArmaReforgerWorkbench")))
sys.path.insert(0, os.path.join(WB, "tools", "compile"))
import wiu_compile as wc  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
STAND = os.path.join(HERE, "RM_StandGradFire")
ROOT_ADDON = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("-") else "WIU_Krynki_Conflict"
extra = [a for a in sys.argv[2:] if a.startswith("-")]
tag = sys.argv[1]
farm_name = "farm_rmgrad" if ROOT_ADDON == "WIU_Krynki_Conflict" else "farm_rmgrad_" + ROOT_ADDON.lower()
wc.FARM = os.path.join(wc.BASE, farm_name)
wc.PROFILE = os.path.join(wc.BASE, "prof_rmgrad")
os.makedirs(wc.PROFILE, exist_ok=True)

idx = wc.index()
guid, pid, deps = wc.read_gproj(STAND)
by_name = {os.path.basename(p): g for g, (p, _, _) in idx.items()}
root_guid = by_name[ROOT_ADDON]
deps = ["58D0FB3206B6F859", root_guid]
idx[guid] = (STAND, pid, deps)
# the server reads dependencies from the file, so point it at the chosen mod set
gproj = os.path.join(STAND, "addon.gproj")
text = open(gproj, encoding="utf-8").read()
text = re.sub(r'Dependencies \{\s*[^}]*\}', 'Dependencies {\n  "58D0FB3206B6F859" "%s"\n }' % root_guid, text)
open(gproj, "w", encoding="utf-8").write(text)
need, missing, ids = wc.resolve([guid], idx)
print("farm", wc.FARM, wc.sync_farm(need, idx), "missing", sorted(missing), flush=True)

world = "worlds/GameMaster/GM_Eden.ent"
args = [os.path.join(wc.SERVER, "ArmaReforgerServer.exe"), "-server", world, "-profile", wc.PROFILE,
        "-addonsDir", wc.FARM, "-addons", ",".join(ids), "-maxFPS", "60", "-addr", "0.0.0.0:2131",
        "-rmGradFire"] + extra
p = subprocess.Popen(args, cwd=wc.SERVER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=subprocess.CREATE_NO_WINDOW)
print("pid", p.pid, flush=True)
t = time.time()
log = None
s = ""
limit = float(os.environ.get("RMGRAD_LIMIT", "900"))
try:
    while time.time() - t < limit and p.poll() is None:
        time.sleep(2)
        logs = glob.glob(os.path.join(wc.PROFILE, "logs", "logs_*", "console.log"))
        if not logs:
            continue
        log = max(logs, key=os.path.getmtime)
        if os.path.getmtime(log) < t - 5:
            continue
        s = open(log, encoding="utf-8", errors="replace").read()
        if "[RMGRAD] DONE" in s or "Can't compile" in s or "Unable to start replication" in s:
            time.sleep(1)
            break
finally:
    if p.poll() is None:
        subprocess.run(["taskkill", "/PID", str(p.pid), "/F"], capture_output=True)
os.makedirs(os.path.join(HERE, "results"), exist_ok=True)
if log:
    shutil.copy(log, os.path.join(HERE, "results", tag + ".log"))
    s = open(log, encoding="utf-8", errors="replace").read()
for line in s.splitlines():
    if "[RMGRAD]" in line and " HIT " not in line or "SCRIPT    (E)" in line or "Module: Game" in line or "can't be added" in line:
        print(line[:300])
print("hits", s.count("[RMGRAD] HIT"), "elapsed", round(time.time() - t), "s")
