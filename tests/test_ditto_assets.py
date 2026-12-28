"""Pinned image inputs checked without importing any model or unpickling data."""
import ast
import hashlib
from pathlib import Path
import tempfile
import unittest

from scripts.talking_video import ditto_assets as assets


WORKER = Path(__file__).resolve().parents[1] / "scripts/talking_video/modal_ditto_app.py"


class CheckpointInputs(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.target = self.root / "config.bin"
        self.data = b"binary file for the digest reader\x00" * 18301
        self.digest = hashlib.sha256(self.data).hexdigest()

    def check(self):
        assets.verify_file(self.target, len(self.data), self.digest)

    def test_checks_actual_bytes_and_never_changes_file(self):
        self.target.write_bytes(self.data)
        self.check()
        self.assertEqual(self.target.read_bytes(), self.data)

    def test_same_length_change_rejected(self):
        self.target.write_bytes(b"!" + self.data[1:])
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.check()

    def test_missing_truncated_directory_and_symlink_rejected(self):
        with self.assertRaises(ValueError):
            self.check()
        self.target.write_bytes(self.data[:-1])
        with self.assertRaisesRegex(ValueError, "size"):
            self.check()
        real = self.target.rename(self.root / "real")
        real.write_bytes(self.data)
        self.target.symlink_to(real)
        with self.assertRaises(ValueError):
            self.check()
        self.target.unlink()
        self.target.mkdir()
        with self.assertRaises(ValueError):
            self.check()
        with self.assertRaises(ValueError):
            assets.verify_checkpoints(self.root)

    def test_repository_tree_is_bound_to_all_thirteen_upstream_lfs_records(self):
        self.assertEqual(assets.MODEL_REVISION, "e4a2f60328ee7c32af585ac4b3cce299e4c8e254")
        rows = assets.CHECKPOINTS
        self.assertEqual(len(rows), 13)
        self.assertEqual(sum(n for n, _ in rows.values()), 2080431596)
        ordered = "\n".join(f"{name} {size} {digest}" for name, (size, digest) in sorted(rows.items()))
        # From the pinned HF API file inventory, excluding .DS_Store.
        self.assertEqual(hashlib.sha256(ordered.encode()).hexdigest(),
                         "ac1d38087b48a50830e3e9da008087a32b8677295398876dec34b582080ef058")

    def test_worker_image_and_model_startup_both_check_the_pinned_assets(self):
        tree = ast.parse(WORKER.read_text())
        functions = {node.name: node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)}
        def calls(fn):
            return {ast.unparse(node.func): node.lineno for node in ast.walk(fn) if isinstance(node, ast.Call)}
        download = functions["_download_ditto_checkpoints"]
        startup = functions["load_model"]
        self.assertLess(calls(download)["snapshot_download"], calls(download)["verify_checkpoints"])
        self.assertLess(calls(startup)["verify_checkpoints"], calls(startup)["StreamSDK"])
        snapshot = next(n for n in ast.walk(download)
                        if isinstance(n, ast.Call) and ast.unparse(n.func) == "snapshot_download")
        args = {k.arg: ast.unparse(k.value) for k in snapshot.keywords}
        self.assertEqual(args["revision"], "MODEL_REVISION")
        self.assertEqual(args["allow_patterns"], "list(CHECKPOINTS)")
        statements = [node for node in ast.walk(tree) if isinstance(node, ast.Call)]
        registry = next(node for node in statements if ast.unparse(node.func) == "modal.Image.from_registry")
        self.assertEqual(next(ast.literal_eval(k.value) for k in registry.keywords if k.arg == "add_python"), "3.11")
        literals = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)}
        self.assertIn("build-essential", literals)
        self.assertIn("cuda-python==12.6.2.post1", literals)
        self.assertIn("cython==3.0.11", literals)
        self.assertTrue(any("from core.utils.blend import blend_images_cy" in v for v in literals))
        self.assertTrue(any(n.func.attr == "env" for n in statements if isinstance(n.func, ast.Attribute)))
