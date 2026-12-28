import importlib.util
import json
import os
import pathlib
import tempfile
import time
import unittest

MODULE_PATH = (
    pathlib.Path(__file__).resolve().parents[1]
    / "scripts"
    / "talking_video"
    / "ditto_cache.py"
)
spec = importlib.util.spec_from_file_location("ditto_cache", MODULE_PATH)
dc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dc)

try:
    import numpy as np
except ImportError:
    np = None


class DittoCacheTests(unittest.TestCase):
    def test_derive_owner_hash_is_opaque_and_deterministic(self):
        k1 = dc.derive_owner_hash("alice@example.com", salt="pepper")
        k2 = dc.derive_owner_hash("alice@example.com", salt="pepper")
        k3 = dc.derive_owner_hash("bob@example.com", salt="pepper")
        self.assertEqual(k1, k2)
        self.assertNotEqual(k1, k3)
        self.assertTrue(dc.is_valid_owner_key(k1))
        self.assertNotIn("alice", k1)
        self.assertFalse(dc.is_valid_owner_key("../etc/passwd"))
        self.assertFalse(dc.is_valid_clip_id("../../secret"))
        self.assertTrue(dc.is_valid_clip_id("a" * 32))

    def test_audio_and_image_magic_byte_sniffing(self):
        self.assertEqual(dc.sniff_audio_extension(b"ID3\x04\x00\x00\x00\x00\x00\x00\x00\x00"), ".mp3")
        self.assertEqual(dc.sniff_audio_extension(b"\xff\xfb\x90\x00" + b"\x00" * 12), ".mp3")
        self.assertEqual(dc.sniff_audio_extension(b"RIFF\x24\x00\x00\x00WAVEfmt "), ".wav")
        self.assertEqual(dc.sniff_audio_extension(b"OggS\x00\x02\x00\x00\x00\x00\x00\x00"), ".ogg")
        self.assertEqual(dc.sniff_audio_extension(b"\x00\x00\x00\x1cftypM4A \x00\x00"), ".m4a")
        self.assertIsNone(dc.sniff_audio_extension(b"not-audio-payload"))

        self.assertEqual(dc.sniff_image_extension(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01"), ".jpg")
        self.assertEqual(dc.sniff_image_extension(b"\x89PNG\r\n\x1a\n\x00\x00\x00\r"), ".png")
        self.assertEqual(dc.sniff_image_extension(b"RIFF\x10\x00\x00\x00WEBPVP8 "), ".webp")
        self.assertIsNone(dc.sniff_image_extension(b"GIF89a\x01\x00\x01\x00\x00\x00"))

    def test_avatar_cache_dir_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("user-1")
            sha = "a" * 64
            path = dc.avatar_cache_dir(tmp, owner, sha)
            self.assertTrue(str(path).endswith(f"/avatars/{owner}/{sha}"))
            with self.assertRaises(ValueError):
                dc.avatar_cache_dir(tmp, "../bad", sha)
            with self.assertRaises(ValueError):
                dc.avatar_cache_dir(tmp, owner, "not-a-sha")

    @unittest.skipIf(np is None, "numpy not installed in this Python environment")
    def test_save_load_tamper_and_delete_source_info_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("user-42")
            sha = "b" * 64
            source_info = {
                "img_rgb_lst": [np.zeros((8, 8, 3), dtype=np.uint8)],
                "M_c2o_lst": [np.eye(3, dtype=np.float32)],
                "x_s_info_lst": [{"kp": np.ones((21, 3), dtype=np.float32), "scale": np.float32(1.25)}],
                "meta": ("static", 1, None, True),
            }
            bundle_dir = dc.save_source_info_bundle(tmp, owner, sha, source_info, np_mod=np)
            loaded = dc.load_source_info_bundle(tmp, owner, sha, np_mod=np)
            self.assertIsNotNone(loaded)
            np.testing.assert_array_equal(loaded["img_rgb_lst"][0], source_info["img_rgb_lst"][0])
            np.testing.assert_array_almost_equal(loaded["M_c2o_lst"][0], source_info["M_c2o_lst"][0])
            self.assertEqual(loaded["meta"], ("static", 1, None, True))
            self.assertAlmostEqual(loaded["x_s_info_lst"][0]["scale"], 1.25, places=5)

            # Wrong owner must not access another user's cached avatar.
            other_owner = dc.derive_owner_hash("user-99")
            self.assertIsNone(dc.load_source_info_bundle(tmp, other_owner, sha, np_mod=np))

            # Tampered tensors.npz must fail closed.
            (bundle_dir / "tensors.npz").write_bytes(b"corrupted")
            self.assertIsNone(dc.load_source_info_bundle(tmp, owner, sha, np_mod=np))

            # Owner deletion cleans up cleanly.
            self.assertTrue(dc.delete_owner_avatars(tmp, owner))
            self.assertFalse(dc.delete_owner_avatars(tmp, owner))

    def test_daily_quota_and_clip_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("user-7")
            fixed_ts = 1797724800  # 2026-12-20T00:00:00Z
            self.assertEqual(dc.check_and_record_turn_quota(tmp, owner, daily_limit=2, now_ts=fixed_ts), (True, 1))
            self.assertEqual(dc.check_and_record_turn_quota(tmp, owner, daily_limit=2, now_ts=fixed_ts), (True, 2))
            self.assertEqual(dc.check_and_record_turn_quota(tmp, owner, daily_limit=2, now_ts=fixed_ts), (False, 2))
            # Next UTC day resets quota cleanly.
            self.assertEqual(dc.check_and_record_turn_quota(tmp, owner, daily_limit=2, now_ts=fixed_ts + 86400), (True, 1))

            clips_dir = pathlib.Path(tmp) / "clips"
            clips_dir.mkdir(parents=True)
            old_clip = clips_dir / ("a" * 32 + ".mp4")
            fresh_clip = clips_dir / ("b" * 32 + ".mp4")
            old_clip.write_bytes(b"old")
            fresh_clip.write_bytes(b"fresh")
            now = time.time()
            os.utime(old_clip, (now - 7200, now - 7200))
            os.utime(fresh_clip, (now, now))
            self.assertEqual(dc.cleanup_expired_clips(tmp, ttl_sec=3600, now_ts=now), 1)
            self.assertFalse(old_clip.exists())
            self.assertTrue(fresh_clip.exists())

    def test_clips_need_a_matching_owner_and_expire_at_the_boundary(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner, other = [dc.derive_owner_hash(name) for name in ("alice", "bob")]
            clip_id = "a" * 32
            path = dc.save_owner_clip(tmp, owner, clip_id, b"owner-video")
            saved = path.stat().st_mtime
            self.assertEqual(dc.read_owner_clip(tmp, owner, clip_id, ttl_sec=600, now_ts=saved + 599), b"owner-video")
            self.assertIsNone(dc.read_owner_clip(tmp, other, clip_id))
            self.assertIsNone(dc.read_owner_clip(tmp, owner, clip_id, ttl_sec=600, now_ts=saved + 600))
            self.assertEqual(dc.cleanup_expired_clips(tmp, ttl_sec=600, now_ts=saved + 600), 1)
            self.assertFalse(path.exists())
            # Pre-upgrade files have no verified owner. Leave them inaccessible.
            legacy = pathlib.Path(tmp) / "clips" / f"{clip_id}.mp4"
            legacy.write_bytes(b"unbound")
            self.assertIsNone(dc.read_owner_clip(tmp, owner, clip_id))

    def test_delete_removes_only_owned_portrait_and_video_and_keeps_quota(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner, other = [dc.derive_owner_hash(name) for name in ("alice", "bob")]
            clip_id = "e" * 32
            portrait = dc.avatar_cache_dir(tmp, owner, "7" * 64)
            portrait.mkdir(parents=True)
            (portrait / "manifest.json").write_text("{}")
            self.assertTrue(dc.check_and_record_turn_quota(tmp, owner, daily_limit=1)[0])
            own_clip = dc.save_owner_clip(tmp, owner, clip_id, b"one")
            other_clip = dc.save_owner_clip(tmp, other, clip_id, b"two")
            self.assertTrue(dc.delete_owner_media(tmp, owner))
            self.assertFalse(dc.delete_owner_media(tmp, owner))
            self.assertFalse(own_clip.exists())
            self.assertFalse(portrait.exists())
            self.assertEqual(other_clip.read_bytes(), b"two")
            self.assertTrue(dc.delete_owner_media(tmp, other))
            self.assertFalse(dc.check_and_record_turn_quota(tmp, owner, daily_limit=1)[0])

    def test_grant_survives_reopen_and_is_destroyed_even_before_a_first_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner, other = [dc.derive_owner_hash(name) for name in ("alice", "bob")]
            self.assertFalse(dc.current_media_revision(tmp, owner, None))
            self.assertFalse(dc.current_media_revision(tmp, owner, "0" * 32))
            self.assertFalse(dc.delete_owner_media(tmp, owner))
            rev = dc.open_media_revision(tmp, owner)
            self.assertRegex(rev, r"^[a-f0-9]{32}$")
            self.assertTrue(dc.current_media_revision(tmp, owner, rev))
            self.assertEqual(dc.open_media_revision(pathlib.Path(tmp), owner), rev)
            other_rev = dc.open_media_revision(tmp, other)
            self.assertNotEqual(other_rev, rev)
            for invalid in (None, "", "X" * 32, rev + "\n", other_rev):
                self.assertFalse(dc.current_media_revision(tmp, owner, invalid))
            self.assertTrue(dc.delete_owner_media(tmp, owner))
            self.assertFalse(dc.current_media_revision(tmp, owner, rev))
            self.assertFalse(dc.delete_owner_media(tmp, owner))
            self.assertTrue(dc.current_media_revision(tmp, other, other_rev))
            fresh = dc.open_media_revision(tmp, owner)
            self.assertNotEqual(fresh, rev)
            self.assertFalse(dc.current_media_revision(tmp, owner, rev))
            self.assertTrue(dc.current_media_revision(tmp, owner, fresh))
            dc.save_owner_clip(tmp, owner, "a" * 32, b"video")
            self.assertTrue(dc.delete_owner_media(tmp, owner))
            self.assertFalse(dc.current_media_revision(tmp, owner, fresh))
            self.assertIsNone(dc.read_owner_clip(tmp, owner, "a" * 32))

    def test_only_confirm_the_existing_owner_revision_without_reopening_deleted_media(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("current", salt="local-owner-namespace")
            other = dc.derive_owner_hash("another", salt="local-owner-namespace")
            base = pathlib.Path(tmp)
            self.assertIsNone(dc.confirm_media_revision(tmp, owner, "f" * 32))
            self.assertEqual(list(base.iterdir()), [])
            original = dc.open_media_revision(tmp, owner)
            marker = base / "avatars" / owner / ".revision"
            stat = marker.stat()
            self.assertEqual(dc.confirm_media_revision(tmp, owner, original), original)
            self.assertIsNone(dc.confirm_media_revision(tmp, other, original))
            self.assertFalse((base / "avatars" / other).exists())
            for candidate in (None, "", "invalid", original + "\n", "0" * 33):
                self.assertIsNone(dc.confirm_media_revision(tmp, owner, candidate))
            self.assertEqual(marker.stat().st_mtime_ns, stat.st_mtime_ns)
            self.assertEqual(list((base / "avatars" / owner).iterdir()), [marker])
            self.assertTrue(dc.delete_owner_media(tmp, owner))
            self.assertIsNone(dc.confirm_media_revision(tmp, owner, original))
            self.assertFalse(marker.exists())
            self.assertFalse((base / "quotas").exists())
            fresh = dc.open_media_revision(tmp, owner)
            self.assertIsNone(dc.confirm_media_revision(tmp, owner, original))
            self.assertEqual(dc.confirm_media_revision(tmp, owner, fresh), fresh)

    def test_corrupt_or_linked_revision_never_restores_old_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("alice")
            rev = dc.open_media_revision(tmp, owner)
            marker = pathlib.Path(tmp) / "avatars" / owner / ".revision"
            for data in (b"", b"x" * 32, rev.encode() + b"\n", b"\xff" * 32):
                marker.write_bytes(data)
                with self.assertRaises(ValueError):
                    dc.open_media_revision(tmp, owner)
                with self.assertRaises(ValueError):
                    dc.current_media_revision(tmp, owner, rev)
            target = pathlib.Path(tmp) / "other"
            target.write_text(rev)
            marker.unlink()
            marker.symlink_to(target)
            with self.assertRaises(ValueError):
                dc.current_media_revision(tmp, owner, rev)
            with self.assertRaises(ValueError):
                dc.open_media_revision(tmp, owner)
            self.assertTrue(dc.delete_owner_media(tmp, owner))
            self.assertEqual(target.read_text(), rev)

    def test_clip_paths_and_size_are_bounded_and_never_follow_owner_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("alice")
            clip_id = "c" * 32
            for key, clip, data in [
                ("invalid", clip_id, b"x"), (owner, "../bad", b"x"),
                (owner, clip_id, b""), (owner, clip_id, bytes(dc.MAX_CLIP_BYTES + 1)),
            ]:
                with self.assertRaises(ValueError):
                    dc.save_owner_clip(tmp, key, clip, data)
            old = dc.save_owner_clip(tmp, owner, clip_id, b"one")
            with self.assertRaises(FileExistsError):
                dc.save_owner_clip(tmp, owner, clip_id, b"two")
            other = dc.derive_owner_hash("bob")
            (old.parent.parent / other).symlink_to(old.parent, target_is_directory=True)
            with self.assertRaises(ValueError):
                dc.read_owner_clip(tmp, other, clip_id)
            with self.assertRaises(ValueError):
                dc.delete_owner_media(tmp, other)
            self.assertEqual(old.read_bytes(), b"one")

    def test_source_info_bundle_json_no_pickle_guard_on_object_dtype(self):
        if np is None:
            self.skipTest("numpy not installed")
        with tempfile.TemporaryDirectory() as tmp:
            owner = dc.derive_owner_hash("user-obj")
            sha = "c" * 64
            with self.assertRaises(ValueError):
                dc.save_source_info_bundle(
                    tmp,
                    owner,
                    sha,
                    {"bad": np.array([object()], dtype=object)},
                    np_mod=np,
                )
            # Confirm no pickle file is ever emitted.
            files = list(pathlib.Path(tmp).rglob("*.pkl")) + list(pathlib.Path(tmp).rglob("*.pickle"))
            self.assertEqual(files, [])


if __name__ == "__main__":
    unittest.main()
