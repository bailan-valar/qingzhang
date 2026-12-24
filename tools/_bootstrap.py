"""Allow tool modules and root modules to import each other while staying in tools/."""
from pathlib import Path
import sys

_ROOT = Path(__file__).resolve().parent.parent
_TOOLS = Path(__file__).resolve().parent
for _path in (str(_ROOT), str(_TOOLS)):
    if _path not in sys.path:
        sys.path.insert(0, _path)
