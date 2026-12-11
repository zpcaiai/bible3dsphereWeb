import importlib.util
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("verify_room", ROOT / "verify-room.py")
verify_room = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify_room)


class ColdDispatchEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.report = {
            "agentStateBefore": ["Sleeping"],
            "projectId": verify_room.PROJECT, "agentId": verify_room.AGENT,
            "agentVersion": verify_room.VERSION, "roomSid": "RM_fixture",
            "dispatchId": "AD_fixture", "jobId": "AJ_fixture", "workerId": "CAW_fixture",
            "trackSid": "TR_fixture", "transcription": "EXACT_SYNTHETIC_FIXTURE_MATCH",
            "acceptedFinalSegments": 1, "remoteAudio": {"nonSilentRtcAudioObserved": True},
            "rtcDisconnected": True, "streamErrors": [], "cleanup": "OWNED_ROOM_ABSENT",
        }

    def reject(self, key, value, code):
        self.report[key] = value
        with self.assertRaisesRegex(ValueError, code):
            verify_room.validate(self.report)

    def test_accepts_exact_complete_receipt(self):
        verify_room.validate(self.report)

    def test_rejects_running_worker_at_entry(self):
        self.reject("agentStateBefore", ["Running"], "COLD_STATE_REQUIRED")

    def test_rejects_mixed_worker_states_at_entry(self):
        self.reject("agentStateBefore", ["Sleeping", "Running"], "COLD_STATE_REQUIRED")

    def test_rejects_another_version(self):
        self.reject("agentVersion", "OTHER", "DEPLOYMENT_MISMATCH")

    def test_rejects_missing_worker_assignment(self):
        self.reject("workerId", "", "NO_VERIFIED_DISPATCH")

    def test_rejects_remote_audio_without_exact_transcription(self):
        self.reject("transcription", "TIMEOUT", "EXACT_TRANSCRIPTION_REQUIRED")

    def test_rejects_nonfinal_transcript(self):
        self.reject("acceptedFinalSegments", 0, "EXACT_TRANSCRIPTION_REQUIRED")

    def test_rejects_absent_audio_witness(self):
        self.reject("remoteAudio", {}, "REMOTE_AUDIO_REQUIRED")

    def test_rejects_unverified_cleanup(self):
        self.reject("cleanup", "UNKNOWN", "ROOM_CLEANUP_REQUIRED")
