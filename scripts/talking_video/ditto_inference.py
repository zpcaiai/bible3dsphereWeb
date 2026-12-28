"""Offline StreamSDK boundary for the reviewed Ditto revision in modal_ditto_app.

The caller holds the model lock for setup, rendering and close.  Playback audio
already lives in the browser, so only the silent video track leaves this worker.
"""
from pathlib import Path
from typing import Any
import wave

import numpy as np


def _read_mono_pcm(path: Path) -> np.ndarray:
    try:
        with wave.open(str(path), "rb") as stream:
            count = stream.getnframes()
            if (stream.getnchannels(), stream.getframerate(), stream.getsampwidth()) != (1, 16000, 2):
                raise ValueError("Expected 16 kHz mono signed 16-bit PCM")
            if count < 1 or count > 180 * 16000:
                raise ValueError("Audio duration out of bounds")
            data = stream.readframes(count)
    except (wave.Error, EOFError) as exc:
        raise ValueError("Invalid WAV container") from exc
    if len(data) != count * 2:
        raise ValueError("Truncated PCM payload")
    return np.frombuffer(data, dtype="<i2").astype(np.float32) / np.float32(32768)


def render_cached_offline(sdk: Any, source_info: dict, wav: Path, output: Path) -> None:
    """Render one turn using previously registered features and the offline queue."""
    writer_path = Path(str(output) + ".tmp.mp4")
    if output.exists() or writer_path.exists():
        raise FileExistsError("A render requires fresh output paths")
    samples = _read_mono_pcm(wav)
    original = sdk.avatar_registrar

    def registered_source(source_path: str, **_options: Any) -> dict:
        # setup passes an image path positionally. Its only consumer is this registrar.
        if source_path != "registered-portrait":
            raise ValueError("Unexpected registration input")
        return source_info

    try:
        sdk.avatar_registrar = registered_source
        sdk.setup("registered-portrait", str(output), online_mode=False)
    finally:
        sdk.avatar_registrar = original

    try:
        if sdk.online_mode or Path(sdk.tmp_output_path) != writer_path:
            raise RuntimeError("Unexpected Ditto pipeline configuration")
        # One 25 fps frame per 640 PCM samples, including the last partial frame.
        sdk.setup_Nd(N_d=(len(samples) + 639) // 640)
        features = sdk.wav2feat.wav2feat(samples)
        sdk.audio2motion_queue.put(features, timeout=5)
    finally:
        # close drains the frame queues, joins the workers and propagates thread errors.
        sdk.close()
    if not writer_path.is_file() or writer_path.stat().st_size == 0:
        raise RuntimeError("The video writer produced no frames")
    writer_path.rename(output)
