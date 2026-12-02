#!/usr/bin/env python3
"""Extract a matching package manifest and SXR assets from a test APK.

The destination must not exist. Validate every advertised asset before writing
anything, so a partial or mismatched APK cannot silently replace server assets.
"""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def prepare(apk_path: Path, destination: Path) -> None:
    if destination.exists():
        raise FileExistsError(f"Destination already exists: {destination}")

    with ZipFile(apk_path) as apk:
        raw_manifest = apk.read("assets/sxr/pkg.json")
        manifest = json.loads(raw_manifest)
        entries = [("main.sxr", manifest["mainsxr"])]
        for item in manifest["sxrlist"]:
            name = item["sxrname"]
            if not isinstance(name, str) or not name or any(c not in "0123456789abcdef" for c in name):
                raise ValueError(f"Unsafe SXR name: {name!r}")
            version = item["version"]
            if not isinstance(version, int) or not 0 <= version <= 0xFFFF:
                raise ValueError(f"Invalid SXR version: {version!r}")
            entries.append((f"{name}-{version:04x}.sxr", item))

        files = {}
        for name, metadata in entries:
            if name in files:
                raise ValueError(f"Duplicate SXR name: {name}")
            data = apk.read(f"assets/sxr/{name}")
            if len(data) != metadata["size"] or hashlib.md5(data).hexdigest().upper() != metadata["md5"].upper():
                raise ValueError(f"Manifest mismatch: {name}")
            files[name] = data

    destination.mkdir(parents=True)
    (destination / "dl").mkdir()
    (destination / "pkg.json").write_bytes(raw_manifest)
    for name, data in files.items():
        (destination / "dl" / name).write_bytes(data)
    print(f"Prepared {len(files)} validated SXR bundles in {destination}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    prepare(args.apk, args.destination)


if __name__ == "__main__":
    main()
