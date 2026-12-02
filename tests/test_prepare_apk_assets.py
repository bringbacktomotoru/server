"""Standalone tests: python -m unittest discover -s tests -p 'test_*.py'."""
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "prepare-apk-assets.py"
SPEC = importlib.util.spec_from_file_location("prepare_apk_assets", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def metadata(data):
    return {"size": len(data), "md5": hashlib.md5(data).hexdigest().upper()}


class PrepareApkAssetsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def make_apk(self, manifest, files):
        apk_path = self.root / "fixture.apk"
        with ZipFile(apk_path, "w") as apk:
            apk.writestr("assets/sxr/pkg.json", json.dumps(manifest))
            for name, data in files.items():
                apk.writestr(f"assets/sxr/{name}", data)
        return apk_path

    def test_extracts_only_manifest_assets(self):
        manifest = {"mainsxr": metadata(b"main"), "sxrlist": [
            {"sxrname": "a", "version": 264, **metadata(b"bundle")},
        ]}
        apk = self.make_apk(manifest, {"main.sxr": b"main", "a-0108.sxr": b"bundle"})
        dest = self.root / "public"
        MODULE.prepare(apk, dest)
        self.assertEqual((dest / "dl" / "a-0108.sxr").read_bytes(), b"bundle")
        self.assertEqual(json.loads((dest / "pkg.json").read_text()), manifest)
        with self.assertRaises(FileExistsError):
            MODULE.prepare(apk, dest)

    def test_rejects_mismatch_before_creating_destination(self):
        manifest = {"mainsxr": metadata(b"expected"), "sxrlist": []}
        apk = self.make_apk(manifest, {"main.sxr": b"wrong"})
        dest = self.root / "public"
        with self.assertRaisesRegex(ValueError, "Manifest mismatch"):
            MODULE.prepare(apk, dest)
        self.assertFalse(dest.exists())

    def test_rejects_path_traversal(self):
        manifest = {"mainsxr": metadata(b"main"), "sxrlist": [
            {"sxrname": "../escape", "version": 1, **metadata(b"other")},
        ]}
        apk = self.make_apk(manifest, {"main.sxr": b"main"})
        with self.assertRaisesRegex(ValueError, "Unsafe SXR name"):
            MODULE.prepare(apk, self.root / "public")


if __name__ == "__main__":
    unittest.main()
