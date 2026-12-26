"""Vercel literal filesystem entrypoint for GET /api/v1/digital-human/talking-video/clips?clip=<32-hex>.mp4."""

from __future__ import annotations

import importlib.util
import pathlib
from urllib.parse import urlparse

_ADAPTER_PATH = pathlib.Path(__file__).resolve().parents[4] / "talking_video.py"
_SPEC = importlib.util.spec_from_file_location("talking_video_clips_adapter", _ADAPTER_PATH)
_ADAPTER = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_ADAPTER)


class handler(_ADAPTER.handler):
    def do_GET(self):
        parsed = urlparse(self.path or "")
        if parsed.path in ("", "/"):
            suffix = f"?{parsed.query}" if parsed.query else ""
            self.path = f"/api/v1/digital-human/talking-video/clips{suffix}"
        super().do_GET()
