"""Runs main.py; afterwards saves any matplotlib figures left open into out/ so charts are never lost."""
import os, runpy, sys

script = sys.argv[1] if len(sys.argv) > 1 else "main.py"
sys.argv = [script]
sys.path.insert(0, os.getcwd())
os.makedirs("out", exist_ok=True)
code = 0
try:
    runpy.run_path(script, run_name="__main__")
except SystemExit as e:
    code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
finally:
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is not None:
        try:
            nums = plt.get_fignums()
            for i, n in enumerate(nums, 1):
                name = f"out/figure_{i}.png" if len(nums) > 1 else "out/figure.png"
                if not os.path.exists(name):
                    plt.figure(n).savefig(name, dpi=150, bbox_inches="tight")
        except Exception as e:  # never hide the user's own error
            print(f"(could not save open figures: {e})", file=sys.stderr)
sys.exit(code)
