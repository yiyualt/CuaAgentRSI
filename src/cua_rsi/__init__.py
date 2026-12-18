"""Read bundled computer-use examples without a server or a model."""

from .trajectory import Step, Trace, TraceError, load_example

__all__ = ["Step", "Trace", "TraceError", "load_example"]
