"""Offline protocol checks. No checkpoint is loaded and no GPU result is claimed."""
import ast
from pathlib import Path
from queue import Queue
import tempfile
from types import SimpleNamespace
import unittest
import wave

import numpy as np


WORKER = Path(__file__).resolve().parents[1] / "scripts" / "talking_video" / "modal_ditto_app.py"


class OfflineProtocol:
    """Record the pinned SDK boundary without importing Modal, CUDA or any model."""

    def __init__(self):
        self.avatar_registrar = object()
        self.wav2feat = SimpleNamespace(wav2feat=self.features)
        self.audio2motion_queue = Queue()
        self.close_count = 0
        self.written = b"test writer payload"

    def setup(self, source_path, output_path, *, online_mode):
        self.online_mode = online_mode
        self.source = self.avatar_registrar(source_path, n_frames=-1, max_dim=1024)
        self.tmp_output_path = output_path + ".tmp.mp4"

    def setup_Nd(self, *, N_d):
        self.frame_count = N_d

    def features(self, audio):
        self.samples = audio
        return np.abs(audio)

    def close(self):
        self.close_count += 1
        if not self.audio2motion_queue.empty():
            Path(self.tmp_output_path).write_bytes(self.written)


class InferenceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.wav = Path(tmp.name) / "normalized.wav"
        self.out = Path(tmp.name) / "render.mp4"
        self.sdk = OfflineProtocol()
        self.registrar = self.sdk.avatar_registrar
        self.source = {"img_rgb_lst": [np.zeros((2, 2, 3), dtype=np.uint8)]}

    def write_pcm(self, samples, channels=1, rate=16000, width=2):
        with wave.open(str(self.wav), "wb") as stream:
            stream.setparams((channels, width, rate, 0, "NONE", "not compressed"))
            stream.writeframes(samples)

    def render(self):
        from scripts.talking_video.ditto_inference import render_cached_offline
        render_cached_offline(self.sdk, self.source, self.wav, self.out)

    def test_worker_uses_offline_pipeline_instead_of_nonexistent_sdk_run(self):
        tree = ast.parse(WORKER.read_text())
        calls = [ast.unparse(node.func) for node in ast.walk(tree) if isinstance(node, ast.Call)]
        self.assertNotIn("self.sdk.run", calls)
        self.assertIn("render_cached_offline", calls)

    def test_rounds_up_partial_frames_and_uses_exact_signed_pcm(self):
        audio = np.resize(np.array([-32768, 0, 8192, 32767], dtype="<i2"), 641)
        self.write_pcm(audio.tobytes())
        self.render()
        self.assertIs(self.sdk.avatar_registrar, self.registrar)
        self.assertIs(self.sdk.source, self.source)
        self.assertFalse(self.sdk.online_mode)
        self.assertEqual(self.sdk.frame_count, 2)
        self.assertEqual(self.sdk.samples.dtype, np.float32)
        np.testing.assert_array_equal(self.sdk.samples, audio.astype(np.float32) / 32768)
        np.testing.assert_array_equal(self.sdk.audio2motion_queue.get_nowait(), np.abs(self.sdk.samples))
        self.assertEqual(self.sdk.close_count, 1)
        self.assertEqual(self.out.read_bytes(), self.sdk.written)
        self.assertFalse(Path(self.sdk.tmp_output_path).exists())

    def test_exact_frame_boundary_and_silence(self):
        self.write_pcm(bytes(32000))
        self.render()
        self.assertEqual(self.sdk.frame_count, 25)
        np.testing.assert_array_equal(self.sdk.samples, np.zeros(16000, dtype=np.float32))

    def test_bad_wav_rejected_before_launch(self):
        for args in [(b"",), (bytes(1280), 2), (bytes(1280), 1, 8000), (bytes(1280), 1, 16000, 1)]:
            with self.subTest(args=args[1:]):
                self.write_pcm(*args)
                with self.assertRaises(ValueError):
                    self.render()
        self.write_pcm(bytes(320))
        self.wav.write_bytes(self.wav.read_bytes()[:-10])
        with self.assertRaises(ValueError):
            self.render()
        self.assertIs(self.sdk.avatar_registrar, self.registrar)
        self.assertEqual(self.sdk.close_count, 0)
        self.assertFalse(self.out.exists())

    def test_registration_restored_even_if_setup_raises(self):
        self.write_pcm(bytes(320))
        def failed_setup(*args, **kwargs):
            raise RuntimeError("setup failed")
        self.sdk.setup = failed_setup
        with self.assertRaisesRegex(RuntimeError, "setup failed"):
            self.render()
        self.assertIs(self.sdk.avatar_registrar, self.registrar)
        self.assertEqual(self.sdk.close_count, 0)

    def test_feature_error_still_closes_all_started_workers(self):
        self.write_pcm(bytes(320))
        def failed_features(_audio):
            raise RuntimeError("feature failure")
        self.sdk.wav2feat.wav2feat = failed_features
        with self.assertRaisesRegex(RuntimeError, "feature failure"):
            self.render()
        self.assertIs(self.sdk.avatar_registrar, self.registrar)
        self.assertEqual(self.sdk.close_count, 1)
        self.assertFalse(self.out.exists())

    def test_empty_writer_or_stale_output_does_not_count_as_video(self):
        self.write_pcm(bytes(320))
        self.sdk.written = b""
        with self.assertRaises(RuntimeError):
            self.render()
        self.assertFalse(self.out.exists())
        self.out.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            self.render()
        self.assertEqual(self.out.read_bytes(), b"existing")
