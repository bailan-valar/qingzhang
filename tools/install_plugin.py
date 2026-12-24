"""Build and deploy the local desktop view to this user's main Obsidian vault."""
import _bootstrap  # noqa: F401
from pathlib import Path
import json
import subprocess
import sys

root = Path(__file__).resolve().parent.parent
src = root / "plugin"
target = Path(r"E:\lifeos\main\.obsidian\plugins\personal-ledger-imports")


def read(name):
    return (src / name).read_text(encoding="utf-8-sig")


def install():
    assert target.parent.is_dir()
    manifest = read("manifest.json")
    assert json.loads(manifest)["id"] == target.name
    config = json.dumps({"python":sys.executable, "bridge":str(root / "plugin_bridge.py")},ensure_ascii=False)
    bundle = read("main.js").replace("require('./local-config')",config)
    bundle = bundle.replace("// include parties.js", read("parties.js"))
    bundle = bundle.replace("require('./editor')",
                            "(()=>{const module={exports:{}};\n"+read("editor.js")+"\nreturn module.exports;})()")
    subprocess.run(["node","--check"],input=bundle.encode("utf-8"),check=True)
    target.mkdir(exist_ok=True)
    for name,text in [("styles.css",read("styles.css")+"\n"+read("editor.css")+"\n"+read("parties.css")),
                      ("main.js",bundle),("manifest.json",manifest)]:
        path=target/name
        if not path.exists() or path.read_bytes()!=text.encode("utf-8"):
            path.write_bytes(text.encode("utf-8"))
    print(target)


if __name__ == "__main__":
    install()
