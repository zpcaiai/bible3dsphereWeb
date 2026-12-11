"""Verify a sleeping LiveKit deployment through one real, owned RTC room."""
import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent.parent
PROJECT = "p_3vm4lee20k9"
AGENT = "CA_oCnhk7UW3jdZ"
VERSION = "GfLSrbijfAMh"
SOURCES = {
    "xiaodi-rtc-audio-witness-20261210/audio_witness.py": "a3d5bb4b649f3496f148660bbbab1718e656edbb5ac56749a7b31ef392c01468",
    "xiaodi-token-room-20261210/token_room.py": "982c26f6d219d608f6b482444c11065ee1e710a6b398ac221929d982981fef01",
    "xiaodi-browser-app-token-20261210/browser_token_room.py": "8323e572fa51f5f5642b54d73c01e592d6b95127088e8751c4f440be193075b3",
}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def require_sleeping(states):
    require(isinstance(states, list) and states and all(state == "Sleeping" for state in states),
            "COLD_STATE_REQUIRED")


def validate(report):
    require_sleeping(report.get("agentStateBefore"))
    require((report.get("projectId"), report.get("agentId"), report.get("agentVersion"))
            == (PROJECT, AGENT, VERSION), "DEPLOYMENT_MISMATCH")
    require(all(isinstance(report.get(key), str) and report[key].startswith(prefix)
                for key, prefix in (("roomSid", "RM_"), ("dispatchId", "AD_"), ("jobId", "AJ_"),
                                    ("workerId", "CAW_"), ("trackSid", "TR_"))),
            "NO_VERIFIED_DISPATCH")
    require(report.get("transcription") == "EXACT_SYNTHETIC_FIXTURE_MATCH"
            and type(report.get("acceptedFinalSegments")) is int
            and report["acceptedFinalSegments"] > 0, "EXACT_TRANSCRIPTION_REQUIRED")
    require(report.get("remoteAudio", {}).get("nonSilentRtcAudioObserved") is True,
            "REMOTE_AUDIO_REQUIRED")
    require(report.get("rtcDisconnected") is True and report.get("streamErrors") == []
            and report.get("cleanup") == "OWNED_ROOM_ABSENT", "ROOM_CLEANUP_REQUIRED")


def qualify(report):
    for relative_path, digest in SOURCES.items():
        require(sha256((ROOT / relative_path).read_bytes()).hexdigest() == digest,
                "WITNESS_SOURCE_MISMATCH")
    sys.path.insert(0, str(ROOT / "xiaodi-rtc-audio-witness-20261210"))
    import audio_witness
    from token_room import agent_status

    report["preflightAgentStates"] = agent_status()
    require_sleeping(report["preflightAgentStates"])
    asyncio.run(audio_witness.run(report))
    validate(report)


if __name__ == "__main__":
    report = {"pid": os.getpid(), "productionAuthentication": "NOT_RUN",
              "physicalMicrophone": "NOT_RUN"}
    try:
        qualify(report)
    except Exception as error:
        report.update(finding="BLOCKED", errorType=type(error).__name__)
        if isinstance(error, ValueError) and str(error).replace("_", "").isupper():
            report["check"] = str(error)
        print(json.dumps(report, ensure_ascii=False), flush=True)
        raise SystemExit(2)
    report["finding"] = "COLD_DISPATCH_TRANSCRIPTION_VERIFIED"
    print(json.dumps(report, ensure_ascii=False), flush=True)
