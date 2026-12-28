"""Open, check or delete the signed-in caller's private media generation."""

from __future__ import annotations

import importlib.util
import pathlib
from urllib.parse import urlparse

_ADAPTER_PATH = pathlib.Path(__file__).resolve().parents[4] / "talking_video.py"
_SPEC = importlib.util.spec_from_file_location("talking_video_me_adapter", _ADAPTER_PATH)
_ADAPTER = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_ADAPTER)


class handler(_ADAPTER.handler):
    def _route_me(self):
        parsed = urlparse(self.path or "")
        if parsed.path in ("", "/"):
            suffix = f"?{parsed.query}" if parsed.query else ""
            self.path = f"/api/v1/digital-human/talking-video/avatars/me{suffix}"

    def do_GET(self):
        self._route_me()
        super().do_GET()

    def do_POST(self):
        self._route_me()
        super().do_POST()

    def do_DELETE(self):
        self._route_me()
        super().do_DELETE()
