"""Compatibility entry point for executing a command over ACA.

New integrations can use run_exec(AcaExec(...), command, ...) directly.
This module imports no provider dependencies until the function is called.
"""
from __future__ import annotations


def run_command(config, sandbox_id: str, credential, command: str,
                stdin=None, stdout=None, stderr=None, *, startup_timeout=45,
                open_timeout=30, close_timeout=3) -> int:
    """Execute over ACA while preserving the original transport API."""
    from .core import run_exec
    from .providers.aca import AcaExec

    provider = AcaExec(config, sandbox_id, credential,
                       open_timeout=open_timeout, close_timeout=close_timeout)
    return run_exec(provider, command, stdin, stdout, stderr, startup_timeout=startup_timeout)
