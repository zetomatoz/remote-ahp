"""Compatibility entry point for the shared ACA exec subprocess bridge."""

from aca_tunnel.bridge import READY_MARKER as READY, main

__all__ = ["READY", "main"]

if __name__ == "__main__":
    raise SystemExit(main())
