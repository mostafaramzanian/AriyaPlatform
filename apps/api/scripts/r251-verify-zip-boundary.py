#!/usr/bin/env python3
"""
R2.5.1 (Gate 3) — INDEPENDENT VERIFICATION OF A REAL 256 MiB-SCALE ARCHIVE.

WHY PYTHON, AND WHY THE STANDARD LIBRARY. Gate 3's claim is that a ~250 MiB archive written by this
repository can be *extracted and verified* by an implementation that is not this repository's. The
most useful such implementation is one that shares no code, no language and no build with the writer.
CPython's `zipfile` + `zlib` is exactly that: it reads the central directory, inflates/stores each
entry and validates the per-entry CRC-32 itself. If it disagrees with the writer's own record, the
archive is wrong — and Python has no way to be polite about it.

WHAT IS CHECKED
  1. The archive opens at all, and reports the entry count the writer claims.
  2. Every entry's UNCOMPRESSED SIZE matches the writer's record.
  3. Every entry's CRC-32, computed by Python as it reads the bytes, matches the CRC the writer wrote
     into the central directory (a mismatch here is silent corruption, which is the failure mode a
     large archive is most likely to exhibit).
  4. Every entry's SHA-256 matches the digest the writer reported, so the bytes are identical and not
     merely similarly shaped.
  5. The cumulative uncompressed total equals 250 MiB, i.e. the ceiling was approached, not avoided.
  6. No ZIP64 end-of-central-directory locator is present, and no entry carries a ZIP64 extra field,
     so the archive stays ZIP32 at a payload size that is already 1/16 of the 4 GiB ZIP32 limit.
  7. The above-limit run produced NO archive file at all, rather than a partial one.

Usage:  python verify_zip_boundary.py <zip> <run-json> [above-json]
"""
import hashlib
import json
import os
import struct
import sys
import zipfile
import zlib

EOCD_SIG = b"PK\x05\x06"
ZIP64_LOCATOR_SIG = b"PK\x06\x07"
ZIP64_ENTRY_SIG = b"PK\x06\x06"
MB = 1024 * 1024


def find_eocd(path: str) -> dict:
    """Locate the end-of-central-directory record by scanning the last 64 KiB, as a reader must."""
    with open(path, "rb") as handle:
        handle.seek(0, os.SEEK_END)
        size = handle.tell()
        window = min(size, 65557)
        handle.seek(size - window)
        tail = handle.read(window)
    index = tail.rfind(EOCD_SIG)
    if index == -1:
        raise SystemExit("FAIL: no end-of-central-directory record found")
    fields = struct.unpack_from("<4s4H2LH", tail, index)
    return {
        "offsetInFile": size - window + index,
        "entriesOnDisk": fields[2],
        "entriesInCentralDirectory": fields[3],
        "centralDirectoryBytes": fields[5],
        "centralDirectoryOffset": fields[6],
        "commentBytes": fields[7],
        "hasZip64Locator": tail.rfind(ZIP64_LOCATOR_SIG) != -1,
    }

def main() -> int:
    zip_path = sys.argv[1]
    run_json = sys.argv[2]
    above_json = sys.argv[3] if len(sys.argv) > 3 else None

    with open(run_json, encoding="utf-8") as handle:
        run = json.load(handle)
    expected = {entry["path"]: entry for entry in run["entries"]}

    archive_bytes = os.path.getsize(zip_path)
    assert archive_bytes == run["archive"]["bytes"], "archive size disagrees with the writer record"
    assert archive_bytes == run["archive"]["onDiskBytes"], "on-disk size disagrees with the record"

    eocd = find_eocd(zip_path)
    assert eocd["entriesInCentralDirectory"] == run["archive"]["entryCount"] == 4
    assert eocd["hasZip64Locator"] is False, "a ZIP64 locator was emitted"
    assert eocd["centralDirectoryOffset"] + eocd["centralDirectoryBytes"] < 0xFFFFFFFF

    report = {
        "gate": "G3-zip-boundary",
        "verifier": f"CPython {sys.version.split()[0]} zipfile + zlib (stdlib only)",
        "archive": {"path": zip_path, "bytes": archive_bytes},
        "eocd": eocd,
        "entries": [],
        "totalUncompressedBytes": 0,
    }

    with zipfile.ZipFile(zip_path) as zf:
        bad = zf.testzip()
        assert bad is None, f"Python's own CRC test failed on {bad}"
        infos = zf.infolist()
        assert len(infos) == 4, f"expected 4 entries, found {len(infos)}"
        for info in infos:
            assert ZIP64_ENTRY_SIG not in info.extra, f"{info.filename} carries a ZIP64 extra field"
            digest = hashlib.sha256()
            crc = 0
            read = 0
            with zf.open(info) as stream:
                while True:
                    chunk = stream.read(4 * MB)
                    if not chunk:
                        break
                    read += len(chunk)
                    crc = zlib.crc32(chunk, crc)
                    digest.update(chunk)
            crc &= 0xFFFFFFFF
            record = expected[info.filename]
            assert read == info.file_size == record["bytes"], f"{info.filename} size mismatch"
            assert crc == info.CRC, (
                f"{info.filename} CRC mismatch: central directory {info.CRC:#010x} vs "
                f"recomputed {crc:#010x}"
            )
            assert digest.hexdigest() == record["sha256"], f"{info.filename} SHA-256 mismatch"
            report["entries"].append(
                {
                    "path": info.filename,
                    "bytes": info.file_size,
                    "crc32": f"{crc:#010x}",
                    "crc32Verified": True,
                    "sha256": digest.hexdigest(),
                    "sha256Verified": True,
                    "compressionMethod": info.compress_type,
                    "compression": {0: "STORE", 8: "DEFLATE"}.get(
                        info.compress_type, str(info.compress_type)
                    ),
                    "compressedBytes": info.compress_size,
                }
            )
            report["totalUncompressedBytes"] += read

    assert report["totalUncompressedBytes"] == 250 * MB, "the payload did not reach 250 MiB"
    report["totalUncompressedMiB"] = report["totalUncompressedBytes"] / MB
    report["overheadBytes"] = archive_bytes - report["totalUncompressedBytes"]

    if above_json:
        with open(above_json, encoding="utf-8") as handle:
            above = json.load(handle)
        # The refusal must be TOTAL: no archive is written, and the accepted payload is EXACTLY the cap.
        refused_archive = os.path.join(os.path.dirname(zip_path), f"zipboundary-{above['label']}.zip")
        assert not os.path.exists(refused_archive), (
            f"the above-limit run left an archive behind at {refused_archive}"
        )
        assert above["outcome"] == "REFUSED"
        assert above["refusal"]["name"] == "ZipArchiveLimitError"
        assert above["refusal"]["message"] == "ZIP_TOO_LARGE"
        assert above["acceptedBytes"] == above["writer"]["zipMaxTotalBytes"] == 268435456
        assert above["acceptedEntries"] == 4
        report["aboveLimit"] = {
            "refused": True,
            "errorClass": above["refusal"]["name"],
            "errorMessage": above["refusal"]["message"],
            "refusedAt": above["refusal"]["path"],
            "acceptedBytes": above["acceptedBytes"],
            "acceptedMiB": above["acceptedBytes"] / MB,
            "acceptedEntries": above["acceptedEntries"],
            "archiveLeftBehind": False,
        }

    report["verdict"] = "VERIFIED"
    out = os.path.join(os.path.dirname(zip_path), "python-verification.json")
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
        handle.write("\n")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())