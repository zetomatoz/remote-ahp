"""Provider-independent exec streams; ACA and the end-user CLI are optional layers."""

__version__ = "0.2.0"


def __getattr__(name):
    # Keep importing the package cheap for --help and packaging tools.
    if name in {"run_exec", "ExecEvent", "ExecProvider", "ExecSession"}:
        from . import core
        return getattr(core, name)
    if name == "run_command":
        from .transport import run_command
        return run_command
    if name == "Target":
        from .config import Target
        return Target
    raise AttributeError(name)


__all__ = ["run_exec", "ExecEvent", "ExecProvider", "ExecSession", "Target", "run_command", "__version__"]
