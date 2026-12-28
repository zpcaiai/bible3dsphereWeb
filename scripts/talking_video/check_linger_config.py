"""Check local Ling’er video settings. Never contacts providers or prints values."""
from __future__ import annotations

import argparse
import json
import os
from typing import Mapping
from urllib.parse import urlparse

from api.talking_video import is_safe_auth_url, is_safe_https_url, load_provider_config


PROVIDER = "TALKING_VIDEO_PROVIDER"
ENDPOINT = "TALKING_VIDEO_ENDPOINT"
AUTH = "TALKING_VIDEO_AUTH_ME_URL"
KEY = "TALKING_VIDEO_API_KEY"
SALT = "OWNER_HASH_SALT"
REQUIRED = {"web": (PROVIDER, ENDPOINT, KEY), "worker": (KEY, SALT)}
WORKER_LIMITS = {
    "DITTO_MAX_CONTAINERS": (1, 1),
    "DITTO_SCALEDOWN_WINDOW": (2, None),
    "DITTO_CLIP_TTL_SEC": (300, None),
    "DITTO_DAILY_QUOTA": (1, None),
}
SERVER_ONLY = (
    PROVIDER, ENDPOINT, KEY, SALT, AUTH, "ELEVENLABS_API_KEY", "DEEPGRAM_API_KEY",
    "DEEPSEEK_API_KEY", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "TAVILY_API_KEY",
    "JDT_DATABASE_URL", "JDT_MAINTENANCE_DATABASE_URL", "DIGITAL_HUMAN_METAPERSON_CLIENT_SECRET",
)


def _private_value(value: str) -> bool:
    return (bool(value) and not value.lower().startswith(("placeholder", "your_", "replace_me", "set_me"))
            and all(33 <= ord(ch) <= 126 and ch not in "<>" for ch in value))


def inspect_settings(role: str, env: Mapping[str, str]) -> dict:
    required = REQUIRED[role]
    missing = {name for name in required if not env.get(name, "").strip()}
    invalid = {"VITE_" + name for name in SERVER_ONLY if env.get("VITE_" + name)}
    for name in (KEY, SALT):
        if name in required and name not in missing and not _private_value(env[name]):
            invalid.add(name)
    if role == "web":
        if env.get("VITE_API_BASE", "/api") != "/api":
            invalid.add("VITE_API_BASE")
        if PROVIDER not in missing and env[PROVIDER].strip().lower() != "custom_gpu":
            invalid.add(PROVIDER)
        if ENDPOINT not in missing:
            endpoint = env[ENDPOINT].strip()
            if not is_safe_https_url(endpoint) or not endpoint.endswith("/render"):
                invalid.add(ENDPOINT)
            elif urlparse(endpoint).query or urlparse(endpoint).fragment or urlparse(endpoint).params:
                invalid.add(ENDPOINT)
        if env.get(AUTH):
            url = env[AUTH].strip()
            if not is_safe_auth_url(url):
                invalid.add(AUTH)
        # An operator check cannot advertise a combination rejected by the actual gateway.
        if not missing and not invalid and load_provider_config(env) is None:
            invalid.update(required)
    else:
        if not missing and env[KEY] == env[SALT]:
            invalid.update((KEY, SALT))
        # Match the deployment parser and flag values it would silently clamp.
        for name, (minimum, maximum) in WORKER_LIMITS.items():
            if name not in env:
                continue
            try:
                amount = int(env[name])
            except ValueError:
                invalid.add(name)
                continue
            if amount < minimum or (maximum is not None and amount > maximum):
                invalid.add(name)

    if invalid:
        state = "INVALID"
    elif len(missing) == len(required):
        state = "DISABLED"
    elif missing:
        state = "INCOMPLETE"
    else:
        state = "LOCAL_CONFIG_OK"
    return {"role": role, "state": state, "fields": sorted(missing | invalid),
            "providerCalls": 0, "runtimeVerified": False}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=tuple(REQUIRED))
    report = inspect_settings(parser.parse_args().role, os.environ)
    print(json.dumps(report, sort_keys=True))
    return 0 if report["state"] == "LOCAL_CONFIG_OK" else 2


if __name__ == "__main__":
    raise SystemExit(main())
