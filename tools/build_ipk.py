#!/usr/bin/env python3
"""Build this pure JS/Python OpenWrt package without an SDK or external tools.

Matches the gzip/tar IPK container used by OpenWrt's scripts/ipkg-build.
Metadata and maintainer scripts come from Makefile, shared with SDK builds.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import tarfile

PROJECT = Path(__file__).resolve().parents[1]
CONFIG = "etc/sms-inbox/config.json"
EXECUTABLES = {"etc/init.d/sms-inbox", "usr/libexec/rpcd/luci.sms"}


def read_metadata(project):
    text = (Path(project) / "Makefile").read_text(encoding="utf-8")
    values = dict(re.findall(r"^([A-Z_]+)\s*:?=\s*([^\n\r]+)$", text, re.MULTILINE))
    required = ("PKG_NAME", "PKG_VERSION", "PKG_RELEASE", "LUCI_TITLE", "LUCI_DEPENDS", "LUCI_PKGARCH")
    if any(not values.get(key) for key in required):
        raise ValueError("Makefile must define package name, version, release, title, dependencies and architecture")
    for key in ("PKG_NAME", "PKG_VERSION", "PKG_RELEASE", "LUCI_PKGARCH"):
        if not re.fullmatch(r"[A-Za-z0-9.+_-]+", values[key]):
            raise ValueError("Package metadata must be literal values: " + key)
    dependencies = [entry.lstrip("+") for entry in values["LUCI_DEPENDS"].split()]
    if any(not re.fullmatch(r"[A-Za-z0-9.+_-]+", entry) for entry in dependencies):
        raise ValueError("This builder requires literal package dependencies")
    name = values["PKG_NAME"]
    blocks = {}
    for block in ("postinst", "prerm", "postrm", "conffiles"):
        match = re.search(r"^define Package/" + re.escape(name) + "/" + block +
                          r"\s*\n(.*?)^endef\s*$", text, re.MULTILINE | re.DOTALL)
        if match:
            blocks[block] = match.group(1).replace("$$", "$").rstrip() + "\n"
    if "postinst" not in blocks or "conffiles" not in blocks:
        raise ValueError("Makefile must define shared postinst and conffiles blocks")
    return {"name": name, "version": values["PKG_VERSION"] + "-r" + values["PKG_RELEASE"],
            "architecture": values["LUCI_PKGARCH"], "description": values["LUCI_TITLE"],
            "license": values.get("PKG_LICENSE", ""), "dependencies": dependencies, "blocks": blocks}


def collect_payload(project):
    entries = {".": (None, 0o755)}
    for directory, prefix in (("root", ""), ("htdocs", "www/")):
        base = Path(project) / directory
        if not base.is_dir():
            raise ValueError("Missing package directory: " + directory)
        for source in sorted(base.rglob("*")):
            relative = source.relative_to(base)
            if "__pycache__" in relative.parts or source.suffix in (".pyc", ".pyo"):
                continue
            if source.is_symlink():
                raise ValueError("Package sources must not contain symlinks: " + str(relative))
            destination = prefix + relative.as_posix()
            path = PurePosixPath(destination)
            for parent in reversed(path.parents):
                if str(parent) != ".":
                    name = parent.as_posix()
                    entries.setdefault(name, (None, 0o700 if name == "etc/sms-inbox" else 0o755))
            if source.is_dir():
                entries[destination] = (None, 0o700 if destination == "etc/sms-inbox" else 0o755)
            elif source.is_file():
                mode = 0o600 if destination == CONFIG else 0o755 if destination in EXECUTABLES else 0o644
                entries[destination] = (source.read_bytes(), mode)
    if CONFIG not in entries:
        raise ValueError("Private default configuration is missing")
    settings = json.loads(entries[CONFIG][0].decode("utf-8"))
    if settings.get("smtp_password") or settings.get("smtp_enabled"):
        raise ValueError("Refusing to package active SMTP credentials; use disabled, empty defaults")
    return entries


def tar_bytes(entries, epoch):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.GNU_FORMAT) as archive:
        for name, (content, mode) in sorted(entries.items()):
            member = tarfile.TarInfo("." if name == "." else "./" + name)
            member.uid = member.gid = 0
            member.uname = member.gname = ""
            member.mtime = epoch
            member.mode = mode
            if content is None:
                member.type = tarfile.DIRTYPE
                archive.addfile(member)
            else:
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
    return buffer.getvalue()


def gzip_bytes(content, epoch):
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, filename="", mode="wb", compresslevel=9, mtime=epoch) as compressed:
        compressed.write(content)
    return buffer.getvalue()


def build_package(project=PROJECT, output_dir=None, epoch=None):
    project = Path(project)
    output_dir = Path(output_dir) if output_dir is not None else project / "artifacts"
    epoch = int(os.environ.get("SOURCE_DATE_EPOCH", "0")) if epoch is None else int(epoch)
    if not 0 <= epoch <= 0xFFFFFFFF:
        raise ValueError("SOURCE_DATE_EPOCH must fit an unsigned 32-bit gzip timestamp")
    metadata = read_metadata(project)
    payload = collect_payload(project)
    conffiles = metadata["blocks"]["conffiles"]
    for configuration in conffiles.splitlines():
        if not configuration.startswith("/") or configuration.lstrip("/") not in payload:
            raise ValueError("Declared conffile is not in package payload: " + configuration)
    installed_size = sum(len(content) for content, _ in payload.values() if content is not None)
    control = (f'Package: {metadata["name"]}\nVersion: {metadata["version"]}\n'
               f'Architecture: {metadata["architecture"]}\n'
               f'Depends: {", ".join(metadata["dependencies"])}\n'
               f'License: {metadata["license"]}\nSection: luci\nPriority: optional\n'
               f'Installed-Size: {installed_size}\nDescription: {metadata["description"]}\n')
    controls = {".": (None, 0o755), "control": (control.encode("utf-8"), 0o644)}
    for name, script in metadata["blocks"].items():
        controls[name] = (script.encode("utf-8"), 0o644 if name == "conffiles" else 0o755)
    container = {
        "debian-binary": (b"2.0\n", 0o644),
        "data.tar.gz": (gzip_bytes(tar_bytes(payload, epoch), epoch), 0o644),
        "control.tar.gz": (gzip_bytes(tar_bytes(controls, epoch), epoch), 0o644),
    }
    package = gzip_bytes(tar_bytes(container, epoch), epoch)
    filename = f'{metadata["name"]}_{metadata["version"]}_{metadata["architecture"]}.ipk'
    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / filename
    target.write_bytes(package)
    checksum = hashlib.sha256(package).hexdigest()
    checksum_path = output_dir / (filename + ".sha256")
    checksum_path.write_text(checksum + "  " + filename + "\n", encoding="ascii")
    return target, checksum_path, checksum


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=PROJECT / "artifacts")
    parser.add_argument("--source-date-epoch", type=int, default=None)
    args = parser.parse_args()
    try:
        target, checksum_path, checksum = build_package(output_dir=args.output_dir, epoch=args.source_date_epoch)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(target)
    print("SHA256: " + checksum)
    print(checksum_path)


if __name__ == "__main__":
    main()
