"""Compatibility launcher for the original private trial command."""

from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from aca_tunnel.providers.wstunnel import main
    raise SystemExit(main())
