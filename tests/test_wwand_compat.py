"""Regression coverage for opkg's same-date ucode snapshot dependency repair."""

from contextlib import contextmanager, redirect_stdout
import gzip
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


PROJECT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("opkg_compat", PROJECT / "root/usr/lib/sms-inbox/opkg_compat.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
RUNTIME = "2026.01.16~85922056-r2"
RECORD = (b"Package: wwand\nVersion: 1.8.0_pre14-r82\n"
          b"Depends: ucode (>=2026.01.16), libc, ucode, ucode-mod-fs\n"
          b"Architecture: x86_64\nDescription: modem manager\n")


def make_archive(entries):
    """Independent fixture builder with non-default metadata worth preserving."""
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz", format=tarfile.GNU_FORMAT) as archive:
        for name, content, mode in entries:
            member = tarfile.TarInfo(name)
            member.mode, member.uid, member.gid, member.mtime = mode, 0, 0, 1792823243
            member.uname = member.gname = "root"
            member.size = len(content)
            archive.addfile(member, io.BytesIO(content))
    return output.getvalue()


def unpack(content):
    with tarfile.open(fileobj=io.BytesIO(content), mode="r:gz") as archive:
        return {member.name.removeprefix("./"): (member, archive.extractfile(member).read())
                for member in archive if member.isfile()}


class IndexRepairTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.lists = self.root / "opkg-lists"
        self.lists.mkdir()
        self.backups = self.root / "backups"

    def tearDown(self):
        self.temporary.cleanup()

    def test_only_wwand_depends_changes_and_other_bytes_survive(self):
        before = (b"Package: other\r\nDepends: ucode (>=2026.01.16)\r\n\r\n"
                  + RECORD.replace(b"\n", b"\r\n").replace(b"Depends: ", b"Depends:\t")
                  + b" Description says ucode (>=2026.01.16) too.\r\n\r\n")
        after, changes = compat.patch_index(before, RUNTIME)
        expected = before.replace(b"Depends:\tucode (>=2026.01.16)", b"Depends:\tucode (>=2026.01.16~)")
        self.assertEqual(after, expected)
        self.assertEqual(len(changes), 1)
        self.assertEqual(changes[0]["after"], "2026.01.16~")

    def test_gzip_magic_without_extension_and_idempotence(self):
        source = gzip.compress(RECORD + b"\n", mtime=123456)
        result, changes = compat.patch_index(source, RUNTIME)
        self.assertTrue(changes)
        self.assertEqual(result[:2], b"\x1f\x8b")
        self.assertEqual(int.from_bytes(result[4:8], "little"), 123456)
        self.assertEqual(gzip.decompress(result), RECORD.replace(b"2026.01.16)", b"2026.01.16~)") + b"\n")
        self.assertEqual(compat.patch_index(result, RUNTIME), (result, []))
        (self.lists / "kwrt_kiddin9").write_bytes(source)
        (self.lists / "kwrt_kiddin9.sig").write_bytes(b"not a control record")
        self.assertEqual(len(compat.plan_repairs(self.lists, RUNTIME)), 1)

    def test_old_runtime_is_rejected_instead_of_lowering_date(self):
        with self.assertRaisesRegex(ValueError, "older than"):
            compat.patch_index(RECORD, "2025.12.31~abcdef12-r1")
        with self.assertRaisesRegex(ValueError, "Unrecognized"):
            compat.patch_index(RECORD, "unknown")
        for version in ("2026.01.17~abcdef12-r1", "2026.01.16-r2"):
            self.assertEqual(compat.patch_index(RECORD, version), (RECORD, []))

    def test_multiline_dependency_and_spacing(self):
        record = RECORD.replace(b"ucode (>=2026.01.16)", b"\n ucode ( >= 2026.01.16 )")
        actual, changes = compat.patch_index(record, RUNTIME)
        self.assertEqual(actual, record.replace(b"2026.01.16 )", b"2026.01.16~ )"))
        self.assertEqual(len(changes), 1)

    def test_read_installed_runtime_and_configured_lists_dir(self):
        status = self.root / "status"
        status.write_bytes(b"Package: ucode\nVersion: " + RUNTIME.encode()
                           + b"\nStatus: install ok installed\n\n" + RECORD)
        self.assertEqual(compat.installed_ucode(status), RUNTIME)
        config = self.root / "opkg.conf"
        config.write_text('dest root /\nlists_dir ext "' + self.lists.as_posix() + '" # cache\n', encoding="utf-8")
        self.assertEqual(compat.lists_directory(config), self.lists)
        config.write_text("lists_dir ext relative/cache\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "absolute"):
            compat.lists_directory(config)

    def test_backup_atomic_apply_restore_and_refusal_after_feed_refresh(self):
        cache = self.lists / "kwrt_kiddin9"
        original = gzip.compress(RECORD, mtime=0)
        cache.write_bytes(original)
        cache.chmod(0o640)
        original_mode = cache.stat().st_mode
        plans = compat.plan_repairs(self.lists, RUNTIME)
        manifest_path = compat.apply_repairs(plans, self.lists, RUNTIME, self.backups)
        manifest = json.loads(manifest_path.read_text())
        self.assertEqual(manifest["state"], "applied")
        self.assertEqual((manifest_path.parent / manifest["files"][0]["backup"]).read_bytes(), original)
        self.assertEqual(cache.stat().st_mode, original_mode)
        self.assertEqual(compat.plan_repairs(self.lists, RUNTIME), [])
        fixed = cache.read_bytes()
        compat.restore_backup(manifest_path, apply=True)
        self.assertEqual(cache.read_bytes(), original)
        self.assertEqual(compat.restore_backup(manifest_path, apply=True)["files"], [])
        cache.write_bytes(fixed + b"upstream refreshed")
        with self.assertRaisesRegex(ValueError, "changed since repair"):
            compat.restore_backup(manifest_path, apply=True)

    def test_dry_run_creates_no_backups_or_changed_files(self):
        cache = self.lists / "kwrt_kiddin9"
        cache.write_bytes(RECORD)
        output = io.StringIO()
        with redirect_stdout(output):
            result = compat.main(["--lists-dir", str(self.lists), "--ucode-version", RUNTIME,
                                  "--backup-dir", str(self.backups)])
        self.assertEqual(result, 0)
        self.assertFalse(json.loads(output.getvalue())["applied"])
        self.assertEqual(cache.read_bytes(), RECORD)
        self.assertFalse(self.backups.exists())

    def test_apply_reads_installed_status_under_opkg_lock(self):
        cache = self.lists / "kwrt_kiddin9"
        cache.write_bytes(RECORD)
        state = {"locked": False}

        @contextmanager
        def lock(_path):
            state["locked"] = True
            yield
            state["locked"] = False

        def installed(_path):
            self.assertTrue(state["locked"])
            return RUNTIME

        with patch.object(compat, "opkg_lock", lock), patch.object(compat, "installed_ucode", installed), redirect_stdout(io.StringIO()):
            code = compat.main(["--apply", "--lists-dir", str(self.lists), "--backup-dir", str(self.backups)])
        self.assertEqual(code, 0)
        self.assertIn(b"2026.01.16~)", cache.read_bytes())

    def test_backup_cannot_be_placed_inside_package_lists(self):
        (self.lists / "kwrt_kiddin9").write_bytes(RECORD)
        plans = compat.plan_repairs(self.lists, RUNTIME)
        with self.assertRaisesRegex(ValueError, "outside"):
            compat.apply_repairs(plans, self.lists, RUNTIME, self.lists / "backup")
        self.assertEqual((self.lists / "kwrt_kiddin9").read_bytes(), RECORD)

    def test_batch_failure_rolls_back_already_replaced_index(self):
        for name in ("first", "second"):
            (self.lists / name).write_bytes(RECORD)
        plans = compat.plan_repairs(self.lists, RUNTIME)
        original_replace = compat.atomic_replace
        failed = [False]

        def fail_second(path, content, metadata):
            if path.name == "second" and not failed[0]:
                failed[0] = True
                raise OSError("controlled write failure")
            return original_replace(path, content, metadata)

        with patch.object(compat, "atomic_replace", side_effect=fail_second), self.assertRaisesRegex(OSError, "controlled"):
            compat.apply_repairs(plans, self.lists, RUNTIME, self.backups)
        self.assertTrue(all((self.lists / name).read_bytes() == RECORD for name in ("first", "second")))
        manifest = next(self.backups.glob("*/manifest.json"))
        self.assertEqual(json.loads(manifest.read_text())["state"], "rolled_back")

    @unittest.skipIf(os.name == "nt", "POSIX record locks require Linux")
    def test_opkg_lock_conflicts_with_other_process_record_lock(self):
        import fcntl
        lockfile = self.root / "opkg.lock"
        with lockfile.open("a+b") as handle:
            fcntl.lockf(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            script = ("import sys;sys.path.insert(0," + repr(str(PROJECT / "root/usr/lib/sms-inbox")) + ");"
                      "import opkg_compat;\nwith opkg_compat.opkg_lock(" + repr(str(lockfile)) + "): pass")
            result = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("opkg is busy", result.stderr)


class RepackTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.data = make_archive([("./usr/sbin/wwand", b"unchanged compiled payload", 0o755)])
        self.scripts = [("./postinst", b"#!/bin/sh\nexit 0\n", 0o755),
                        ("./postinst-pkg", b"#!/bin/sh\n# package lifecycle\n", 0o750),
                        ("./prerm", b"#!/bin/sh\n# stop service\n", 0o755),
                        ("./conffiles", b"/etc/config/wwand\n", 0o644)]
        control = make_archive([("./control", RECORD, 0o644)] + self.scripts)
        self.source = make_archive([("./debian-binary", b"2.0\n", 0o644),
                                    ("./data.tar.gz", self.data, 0o644),
                                    ("./control.tar.gz", control, 0o644)])
        self.package = self.root / "wwand_1.8.0_pre14-r82_x86_64.ipk"
        self.package.write_bytes(self.source)
        self.index = self.root / "kwrt_kiddin9"
        self.index.write_bytes(gzip.compress(RECORD + b"Filename: " + self.package.name.encode()
                               + b"\nSize: " + str(len(self.source)).encode() + b"\nSHA256sum: "
                               + compat.sha256(self.source).encode() + b"\n", mtime=0))
        self.output = self.root / "out"

    def tearDown(self):
        self.temporary.cleanup()

    def test_real_container_payload_scripts_metadata_and_provenance_preserved(self):
        report = compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)
        target = Path(report["package"])
        revised = unpack(target.read_bytes())
        original = unpack(self.source)
        self.assertEqual(revised["data.tar.gz"][1], self.data)
        control = unpack(revised["control.tar.gz"][1])
        source_control = unpack(original["control.tar.gz"][1])
        self.assertEqual(control["control"][1], RECORD.replace(b"r82\n", b"r82.1\n").replace(b"2026.01.16)", b"2026.01.16~)"))
        for name, _content, _mode in self.scripts:
            key = name.removeprefix("./")
            self.assertEqual(control[key][1], source_control[key][1])
            for attribute in ("name", "mode", "uid", "gid", "uname", "gname", "mtime", "type", "linkname"):
                self.assertEqual(getattr(control[key][0], attribute), getattr(source_control[key][0], attribute))
        self.assertEqual(target.name, "wwand_1.8.0_pre14-r82.1_x86_64.ipk")
        self.assertEqual(report["sha256"], compat.sha256(target.read_bytes()))
        self.assertEqual(report["data_archive_sha256"], compat.sha256(self.data))
        self.assertEqual(self.package.read_bytes(), self.source)
        provenance = json.loads(target.with_name(target.name + ".provenance.json").read_text())
        self.assertTrue(provenance["payload_identical"])
        fixed_record = compat.fields(target.with_name(target.name + ".record").read_bytes())
        self.assertEqual(fixed_record["SHA256sum"], report["sha256"])
        self.assertEqual(fixed_record["Version"], "1.8.0_pre14-r82.1")

    def test_repack_dryrun_idempotence_and_reproducibility(self):
        dry = compat.repack_package(self.package, self.index, RUNTIME, self.output)
        self.assertFalse(self.output.exists())
        first = compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)
        second = compat.repack_package(self.package, self.index, RUNTIME, self.root / "other", apply=True)
        self.assertEqual(dry["sha256"], first["sha256"])
        self.assertEqual(Path(first["package"]).read_bytes(), Path(second["package"]).read_bytes())
        compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)
        Path(first["package"]).write_bytes(b"different existing file")
        with self.assertRaisesRegex(ValueError, "already exists"):
            compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)

    def test_original_checksum_or_architecture_mismatch_refused(self):
        bad = gzip.decompress(self.index.read_bytes()).replace(b"SHA256sum: ", b"SHA256sum: 0")
        self.index.write_bytes(bad)
        with self.assertRaisesRegex(ValueError, "SHA256"):
            compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)
        self.assertFalse(self.output.exists())
        self.index.write_bytes(bad.replace(b"Architecture: x86_64", b"Architecture: aarch64"))
        with self.assertRaisesRegex(ValueError, "version/architecture"):
            compat.repack_package(self.package, self.index, RUNTIME, self.output, apply=True)

    def test_repack_never_accepts_a_truly_older_runtime(self):
        with self.assertRaisesRegex(ValueError, "older than"):
            compat.repack_package(self.package, self.index, "2026.01.15~abcdef12-r1", self.output, apply=True)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
