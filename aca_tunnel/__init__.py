"""Binary command streams and the optional ACA Sandboxes exec adapter."""

__version__ = "0.1.0.dev0"


def __getattr__(name):
    # Providers load their optional network libraries only when opening a session.
    if name in {"run_exec", "ExecEvent", "ExecProvider", "ExecSession", "ProtocolError"}:
        from . import core
        return getattr(core, name)
    if name == "run_command":
        from .transport import run_command
        return run_command
    if name == "Target":
        from .config import Target
        return Target
    raise AttributeError(name)


__all__ = ["run_exec", "ExecEvent", "ExecProvider", "ExecSession", "ProtocolError",
           "Target", "run_command", "__version__"]
