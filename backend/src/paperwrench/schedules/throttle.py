"""Fixed one-minute windows, in memory: the process is alone."""

from __future__ import annotations

from collections import OrderedDict
from time import monotonic

from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError

WINDOW_SECONDS = 60
MAX_KEYS = 1024


def too_many() -> PaperWrenchError:
    return PaperWrenchError(
        "Too many calls. Try again in a minute.", status_code=429, code=ErrorCode.RATE_LIMITED,
    )


class Throttle:
    def __init__(self, limit: int) -> None:
        self.limit = limit
        self._windows: OrderedDict[int, tuple[float, int]] = OrderedDict()

    def check(self, key: int) -> None:
        now = monotonic()
        start, count = self._windows.pop(key, (now, 0))
        if now - start >= WINDOW_SECONDS:
            start, count = now, 0
        self._windows[key] = (start, count + 1)
        if len(self._windows) > MAX_KEYS:
            self._windows.popitem(last=False)
        if count >= self.limit:
            raise too_many()
