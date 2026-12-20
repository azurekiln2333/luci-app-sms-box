#!/usr/bin/env python3
"""Repair wwand's same-date ucode snapshot floor for opkg, without bypassing dependencies."""

from __future__ import annotations

import argparse
from contextlib import contextmanager, nullcontext
import copy
from datetime import datetime, timezone
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import stat
import tarfile
import tempfile
import uuid


TOOL_VERSION = 1
DEFAULT_CONFIG = Path("/etc/opkg.conf")
DEFAULT_STATUS = Path("/usr/lib/opkg/status")
DEFAULT_LOCK = Path("/var/lock/opkg.lock")
DEFAULT_BACKUPS = Path("/root/sms-inbox-backups/wwand-opkg-compat")
FIELD = re.compile(br"(?m)^([A-Za-z0-9-]+):[ \t]*([^\r\n]*)(?:\r?\n[ \t][^\r\n]*)*")
FLOOR = re.compile(br"(?<![A-Za-z0-9.+_-])ucode[ \t]*\([ \t]*>=[ \t]*(\d{4}\.\d{2}\.\d{2})(?=[ \t]*\))")
VERSION = re.compile(r"^(\d{4}\.\d{2}\.\d{2})(?:~([A-Za-z0-9][A-Za-z0-9.+_]*))?(?:-r[0-9][A-Za-z0-9.+_]*)?$")


def sha256(content):
    return hashlib.sha256(content).hexdigest()


def records(content):
    """Return control records and separators without normalizing unrelated bytes."""
    return re.split(br"(\r?\n[ \t]*\r?\n)", content)


def fields(record):
    return {match.group(1).decode("ascii"): re.sub(br"\r?\n[ \t]+", b" ",
            match.group(0).split(b":", 1)[1]).strip().decode("utf-8")
            for match in FIELD.finditer(record)}


def decoded_index(content):
    compressed = content.startswith(b"\x1f\x8b")
    return (gzip.decompress(content) if compressed else content), compressed


def gzip_bytes(content, mtime=0):
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, filename="", mode="wb", mtime=mtime) as archive:
        archive.write(content)
    return output.getvalue()


def runtime_version(version):
    match = VERSION.fullmatch(version)
    if not match:
        raise ValueError("Unrecognized ucode version; no dependency metadata was changed: " + version)
    date = datetime.strptime(match.group(1), "%Y.%m.%d").date()
    return date, bool(match.group(2))


def patch_record(record, version):
    """Patch only a wwand Depends field and only a same-date snapshot floor."""
    metadata = fields(record)
    if metadata.get("Package") != "wwand":
        return record, []
    changes = []

    def dependency_field(field):
        if field.group(1) != b"Depends":
            return field.group(0)

        def replace(match):
            minimum = match.group(1).decode("ascii")
            minimum_date = datetime.strptime(minimum, "%Y.%m.%d").date()
            installed_date, snapshot = runtime_version(version)
            if installed_date < minimum_date:
                raise ValueError("ucode " + version + " is older than wwand's required " + minimum
                                 + "; upgrade from a compatible firmware feed instead")
            if installed_date != minimum_date or not snapshot:
                return match.group(0)
            changes.append({"package": "wwand", "version": metadata.get("Version", ""),
                            "before": minimum, "after": minimum + "~"})
            return match.group(0) + b"~"

        return FLOOR.sub(replace, field.group(0))

    return FIELD.sub(dependency_field, record), changes


def patch_index(content, version):
    plain, compressed = decoded_index(content)
    parts = records(plain)
    changes = []
    for index in range(0, len(parts), 2):
        parts[index], updated = patch_record(parts[index], version)
        changes.extend(updated)
    if not changes:
        return content, []
    revised = b"".join(parts)
    return (gzip_bytes(revised, int.from_bytes(content[4:8], "little")) if compressed else revised), changes


def installed_ucode(status_file=DEFAULT_STATUS):
    content = Path(status_file).read_bytes()
    for record in records(content)[::2]:
        metadata = fields(record)
        if metadata.get("Package") == "ucode" and metadata.get("Status", "").split()[-1:] == ["installed"]:
            version = metadata.get("Version", "")
            runtime_version(version)
            return version
    raise ValueError("Installed ucode was not found in " + str(status_file))


def lists_directory(config=DEFAULT_CONFIG):
    config = Path(config)
    result = None
    for line in config.read_text(encoding="utf-8").splitlines():
        tokens = shlex.split(line, comments=True)
        if tokens and tokens[0] == "lists_dir" and len(tokens) in (2, 3):
            result = Path(tokens[-1])
    if result is None:
        # This is opkg's OpenWrt default when no explicit lists_dir is set.
        result = Path("/var/opkg-lists")
    if not result.is_absolute():
        raise ValueError("lists_dir must be absolute: " + str(result))
    return result


@contextmanager
def opkg_lock(path=DEFAULT_LOCK):
    """Use the same POSIX record lock as opkg's lockf(F_TLOCK), not flock."""
    try:
        import fcntl
    except ImportError as error:
        raise RuntimeError("Applying a router repair requires POSIX lockf support") from error
    path = Path(path)
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o644)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise RuntimeError("opkg lock is not a regular file: " + str(path))
        try:
            fcntl.lockf(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("opkg is busy; retry after its current operation finishes") from error
        yield
    finally:
        os.close(descriptor)
        # Do not unlink: another process may already be waiting on this inode.


def atomic_replace(path, content, metadata):
    """Replace one cache file without changing its owner or access mode."""
    path = Path(path)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix="." + path.name + ".compat-", dir=path.parent,
                                         delete=False) as output:
            temporary = Path(output.name)
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
            if hasattr(os, "fchown"):
                os.fchown(output.fileno(), metadata.st_uid, metadata.st_gid)
            if hasattr(os, "fchmod"):
                os.fchmod(output.fileno(), stat.S_IMODE(metadata.st_mode))
            else:
                os.chmod(temporary, stat.S_IMODE(metadata.st_mode))
        os.utime(temporary, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def plan_repairs(directory, version):
    directory = Path(directory).resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("Package lists directory is not a directory: " + str(directory))
    plans = []
    for path in sorted(directory.iterdir()):
        if path.name.startswith(".") or path.name.endswith(".sig") or not path.is_file():
            continue
        if path.is_symlink():
            raise ValueError("Refusing to rewrite a symlinked package list: " + str(path))
        metadata = path.stat()
        original = path.read_bytes()
        revised, changes = patch_index(original, version)
        if changes:
            plans.append({"path": path, "original": original, "revised": revised,
                          "metadata": metadata, "changes": changes})
    return plans


def apply_repairs(plans, directory, version, backup_root=DEFAULT_BACKUPS):
    """Called while holding opkg_lock; keep an exact backup before any replacement."""
    if not plans:
        return None
    directory = Path(directory).resolve(strict=True)
    backup_root = Path(backup_root).resolve()
    if backup_root.is_relative_to(directory):
        raise ValueError("Backups must be outside the active package lists directory")
    backup_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = backup_root / (stamp + "-" + uuid.uuid4().hex[:8])
    backup.mkdir(mode=0o700)
    manifest = {"tool_version": TOOL_VERSION, "created_utc": stamp, "ucode_version": version,
                "lists_dir": str(directory), "state": "prepared", "files": []}
    for plan in plans:
        path = plan["path"]
        if path.is_symlink() or path.read_bytes() != plan["original"]:
            raise RuntimeError("Package list changed during repair; retry: " + str(path))
        saved = backup / (path.name + ".original")
        saved.write_bytes(plan["original"])
        saved.chmod(0o600)
        manifest["files"].append({"path": str(path), "backup": saved.name,
                                  "sha256_before": sha256(plan["original"]),
                                  "sha256_after": sha256(plan["revised"]), "changes": plan["changes"]})
    manifest_path = backup / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    manifest_path.chmod(0o600)
    applied = []
    try:
        for plan in plans:
            if plan["path"].is_symlink() or plan["path"].read_bytes() != plan["original"]:
                raise RuntimeError("Package list changed during repair; retry: " + str(plan["path"]))
            atomic_replace(plan["path"], plan["revised"], plan["metadata"])
            applied.append(plan)
        manifest["state"] = "applied"
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    except Exception:
        for plan in reversed(applied):
            atomic_replace(plan["path"], plan["original"], plan["metadata"])
        manifest["state"] = "rolled_back"
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        raise
    return manifest_path


def restore_backup(manifest_path, apply=False):
    manifest_path = Path(manifest_path).resolve(strict=True)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    directory = Path(manifest["lists_dir"]).resolve(strict=True)
    plans = []
    for record in manifest["files"]:
        path = Path(record["path"])
        if path.is_symlink() or path.resolve().parent != directory:
            raise ValueError("Restore target is not an original package index: " + str(path))
        name = record["backup"]
        if Path(name).name != name:
            raise ValueError("Invalid backup filename in manifest")
        original = (manifest_path.parent / name).read_bytes()
        if sha256(original) != record["sha256_before"]:
            raise ValueError("Backup checksum mismatch: " + name)
        current = path.read_bytes()
        if sha256(current) == record["sha256_before"]:
            continue
        if sha256(current) != record["sha256_after"]:
            raise ValueError("Package list has changed since repair; refusing to overwrite " + str(path))
        plans.append((path, original, path.stat()))
    if apply:
        for path, original, metadata in plans:
            atomic_replace(path, original, metadata)
    return {"mode": "restore", "applied": apply, "files": [str(path) for path, _, _ in plans]}


def archive_entries(content):
    if not content.startswith(b"\x1f\x8b"):
        raise ValueError("Expected an OpenWrt gzip/tar IPK or control archive")
    with tarfile.open(fileobj=io.BytesIO(content), mode="r:gz") as archive:
        entries = []
        names = set()
        for member in archive:
            name = re.sub(r"^(?:\./)+", "", member.name)
            if name in names:
                raise ValueError("Duplicate package archive member: " + name)
            names.add(name)
            data = archive.extractfile(member).read() if member.isfile() else None
            entries.append((copy.copy(member), data))
    return entries


def packed_archive(entries, mtime):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for member, data in entries:
            member = copy.copy(member)
            if data is not None:
                member.size = len(data)
            archive.addfile(member, io.BytesIO(data) if data is not None else None)
    return gzip_bytes(output.getvalue(), mtime)


def named_entry(entries, name):
    matches = [(member, data) for member, data in entries if member.name.removeprefix("./") == name]
    if len(matches) != 1 or matches[0][1] is None:
        raise ValueError("Expected one regular archive entry: " + name)
    return matches[0]


def replace_field(record, name, value):
    pattern = re.compile(br"(?m)^(" + re.escape(name.encode("ascii")) + br":[ \t]*)[^\r\n]*")
    updated, count = pattern.subn(lambda match: match.group(1) + value.encode("utf-8"), record)
    if count != 1:
        raise ValueError("Expected one metadata field: " + name)
    return updated


def repack_package(package_path, index_path, version, output_dir, apply=False):
    package_path, index_path, output_dir = Path(package_path), Path(index_path), Path(output_dir)
    original = package_path.read_bytes()
    index_bytes = index_path.read_bytes()
    outer = archive_entries(original)
    if named_entry(outer, "debian-binary")[1] != b"2.0\n":
        raise ValueError("Unknown IPK container version")
    _, control_archive = named_entry(outer, "control.tar.gz")
    controls = archive_entries(control_archive)
    control_info, control_bytes = named_entry(controls, "control")
    metadata = fields(control_bytes)
    if metadata.get("Package") != "wwand":
        raise ValueError("This repair only repackages wwand")
    matches = [record for record in records(decoded_index(index_bytes)[0])[::2]
               if all(fields(record).get(key) == metadata.get(key)
                      for key in ("Package", "Version", "Architecture"))]
    if len(matches) != 1:
        raise ValueError("Expected one matching wwand version/architecture in the supplied index")
    index_record = matches[0]
    source = fields(index_record)
    expected = source.get("SHA256sum", "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected) or sha256(original) != expected.lower():
        raise ValueError("Original IPK SHA256 does not match the supplied feed index")
    if source.get("Size") and int(source["Size"]) != len(original):
        raise ValueError("Original IPK size does not match the supplied feed index")
    revised_control, changes = patch_record(control_bytes, version)
    if not changes:
        raise ValueError("Package has no affected same-date ucode snapshot floor")
    old_version = metadata.get("Version", "")
    new_version = old_version + ".1"
    architecture = metadata.get("Architecture", "")
    if not all(re.fullmatch(r"[A-Za-z0-9.+_~\-]+", value) for value in (new_version, architecture)):
        raise ValueError("Unexpected package version or architecture")
    revised_control = replace_field(revised_control, "Version", new_version)
    controls = [(member, revised_control if member.name == control_info.name else data)
                for member, data in controls]
    control_mtime = int.from_bytes(control_archive[4:8], "little")
    new_controls = packed_archive(controls, control_mtime)
    revised_outer = [(member, new_controls if member.name.removeprefix("./") == "control.tar.gz" else data)
                     for member, data in outer]
    revised = packed_archive(revised_outer, int.from_bytes(original[4:8], "little"))
    data_archive = named_entry(outer, "data.tar.gz")[1]
    if named_entry(archive_entries(revised), "data.tar.gz")[1] != data_archive:
        raise RuntimeError("Payload preservation check failed")
    filename = "wwand_" + new_version + "_" + architecture + ".ipk"
    target = output_dir / filename
    report = {"mode": "repack", "applied": apply, "tool_version": TOOL_VERSION,
              "source_package": str(package_path), "source_package_sha256": sha256(original),
              "source_index": str(index_path), "source_index_sha256": sha256(index_bytes),
              "package": str(target), "sha256": sha256(revised), "size": len(revised),
              "version_before": old_version, "version_after": new_version,
              "ucode_version": version, "data_archive_sha256": sha256(data_archive),
              "changes": changes, "payload_identical": True}
    if apply:
        output_dir.mkdir(parents=True, exist_ok=True)
        if target.exists() and target.read_bytes() != revised:
            raise ValueError("Output already exists with different bytes: " + str(target))
        target.write_bytes(revised)
        (output_dir / (filename + ".sha256")).write_text(report["sha256"] + "  " + filename + "\n", encoding="ascii")
        (output_dir / (filename + ".provenance.json")).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        corrected_record, _ = patch_record(index_record, version)
        for key, value in (("Version", new_version), ("Filename", filename), ("Size", str(len(revised))),
                           ("SHA256sum", report["sha256"])):
            corrected_record = replace_field(corrected_record, key, value)
        (output_dir / (filename + ".record")).write_bytes(corrected_record.rstrip(b"\r\n") + b"\n")
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write the reviewed repair; default is dry-run")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--lists-dir", type=Path, help="override lists_dir for an offline index directory")
    parser.add_argument("--status-file", type=Path, default=DEFAULT_STATUS)
    parser.add_argument("--ucode-version", help="explicit runtime version for offline inspection/repackaging")
    parser.add_argument("--backup-dir", type=Path, default=DEFAULT_BACKUPS)
    parser.add_argument("--lock-file", type=Path, default=DEFAULT_LOCK)
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--restore", type=Path, metavar="MANIFEST")
    actions.add_argument("--package", type=Path, help="derive a corrected wwand IPK instead of repairing caches")
    parser.add_argument("--feed-index", type=Path, help="original index used to verify --package SHA256")
    parser.add_argument("--output-dir", type=Path, default=Path("wwand-compat"))
    args = parser.parse_args(argv)
    try:
        if args.package:
            if not args.feed_index:
                raise ValueError("--package requires --feed-index for checksum verification")
            version = args.ucode_version or installed_ucode(args.status_file)
            report = repack_package(args.package, args.feed_index, version, args.output_dir, args.apply)
        else:
            with opkg_lock(args.lock_file) if args.apply else nullcontext():
                if args.restore:
                    report = restore_backup(args.restore, args.apply)
                else:
                    version = args.ucode_version or installed_ucode(args.status_file)
                    directory = args.lists_dir or lists_directory(args.config)
                    plans = plan_repairs(directory, version)
                    manifest = apply_repairs(plans, directory, version, args.backup_dir) if args.apply else None
                    report = {"mode": "cache", "applied": args.apply, "ucode_version": version,
                              "lists_dir": str(directory), "backup_manifest": str(manifest) if manifest else None,
                              "files": [{"path": str(plan["path"]), "sha256_before": sha256(plan["original"]),
                                         "sha256_after": sha256(plan["revised"]), "changes": plan["changes"]}
                                        for plan in plans]}
        print(json.dumps(report, ensure_ascii=True, indent=2))
        return 0
    except (OSError, ValueError, RuntimeError, tarfile.TarError) as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=True))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
