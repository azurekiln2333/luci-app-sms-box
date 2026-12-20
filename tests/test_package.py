"""Verify the portable OpenWrt IPK container and installation metadata."""
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest

PROJECT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_ipk", PROJECT / "tools/build_ipk.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def unpack(content):
    with tarfile.open(fileobj=io.BytesIO(content), mode="r:gz") as archive:
        return {member.name.removeprefix("./"): (member, archive.extractfile(member).read() if member.isfile() else None)
                for member in archive.getmembers()}


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        shutil.copy2(PROJECT / "Makefile", self.source / "Makefile")
        for directory in ("root", "htdocs"):
            shutil.copytree(PROJECT / directory, self.source / directory)
        self.target, self.checksum_path, self.checksum = builder.build_package(self.source, self.root / "out", epoch=1234567890)
        self.outer = unpack(self.target.read_bytes())
        self.data = unpack(self.outer["data.tar.gz"][1])
        self.control = unpack(self.outer["control.tar.gz"][1])

    def tearDown(self):
        self.temporary.cleanup()

    def test_openwrt_gzip_tar_container_and_metadata(self):
        self.assertEqual(self.target.name, "luci-app-sms-inbox_1.0.0-r3_all.ipk")
        self.assertEqual(self.target.read_bytes()[:2], b"\x1f\x8b")
        self.assertEqual(set(self.outer), {"debian-binary", "data.tar.gz", "control.tar.gz"})
        self.assertEqual(self.outer["debian-binary"][1], b"2.0\n")
        metadata = dict(line.split(": ", 1) for line in self.control["control"][1].decode().splitlines())
        self.assertEqual(metadata["Package"], "luci-app-sms-inbox")
        self.assertEqual(metadata["Version"], "1.0.0-r3")
        self.assertEqual(metadata["Architecture"], "all")
        self.assertEqual(metadata["Depends"].split(", "), ["luci-base", "rpcd", "wwand", "python3", "ca-bundle"])
        self.assertEqual(int(metadata["Installed-Size"]), sum(len(content) for _, content in self.data.values() if content is not None))

    def test_payload_paths_modes_owners_and_private_defaults(self):
        self.assertIn("usr/lib/sms-inbox/daemon.py", self.data)
        self.assertIn("www/luci-static/resources/view/sms-inbox.js", self.data)
        self.assertIn("usr/share/luci/menu.d/luci-app-sms-inbox.json", self.data)
        self.assertEqual(self.data["etc/sms-inbox"][0].mode, 0o700)
        self.assertEqual(self.data[builder.CONFIG][0].mode, 0o600)
        for executable in builder.EXECUTABLES:
            self.assertEqual(self.data[executable][0].mode, 0o755)
        for name, (member, content) in self.data.items():
            self.assertFalse(name.startswith("/"))
            self.assertNotIn("..", Path(name).parts)
            self.assertEqual((member.uid, member.gid, member.uname, member.gname), (0, 0, "", ""))
            if member.isdir() and name != "etc/sms-inbox":
                self.assertEqual(member.mode, 0o755)
            elif member.isfile() and name not in builder.EXECUTABLES | {builder.CONFIG}:
                self.assertEqual(member.mode, 0o644)
        settings = json.loads(self.data[builder.CONFIG][1])
        self.assertEqual(settings["smtp_password"], "")
        self.assertFalse(settings["smtp_enabled"])
        self.assertEqual(settings["smtp_host"], "mail.smtp2go.com")
        self.assertEqual(settings["smtp_port"], 443)

    def test_shared_maintainer_scripts_and_conffile_guard(self):
        blocks = builder.read_metadata(self.source)["blocks"]
        for name in ("postinst", "prerm", "postrm"):
            member, script = self.control[name]
            self.assertEqual(member.mode, 0o755)
            self.assertEqual(script.decode(), blocks[name])
            self.assertIn(b'IPKG_INSTROOT', script)
            self.assertNotIn(b"$${", script)
            self.assertNotIn(b"/mnt/sda4", script)
            self.assertNotIn(b"inbox.sqlite3", script)
        self.assertIn(b"sms-inbox stop", self.control["prerm"][1])
        self.assertIn(b"sms-inbox disable", self.control["prerm"][1])
        self.assertEqual(self.control["conffiles"][1], b"/etc/sms-inbox/config.json\n")

    def test_caches_are_filtered_and_bytes_reproduce(self):
        cache = self.source / "root/usr/lib/sms-inbox/__pycache__"
        cache.mkdir(exist_ok=True)
        (cache / "leak.pyc").write_bytes(b"not package content")
        (self.source / "root/usr/lib/sms-inbox/cache.pyc").write_bytes(b"also excluded")
        second, _, checksum = builder.build_package(self.source, self.root / "second", epoch=1234567890)
        self.assertEqual(second.read_bytes(), self.target.read_bytes())
        self.assertEqual(checksum, self.checksum)
        self.assertEqual(hashlib.sha256(second.read_bytes()).hexdigest(), checksum)
        self.assertEqual(self.checksum_path.read_text().strip(), checksum + "  " + self.target.name)
        self.assertFalse(any("__pycache__" in name or name.endswith(".pyc") for name in self.data))
        self.assertTrue(all(member.mtime == 1234567890 for member, _ in self.data.values()))

    def test_active_smtp_secret_is_not_packaged(self):
        configuration = self.source / "root" / builder.CONFIG
        settings = json.loads(configuration.read_text(encoding="utf-8"))
        settings["smtp_password"] = "must-not-ship"
        configuration.write_text(json.dumps(settings), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "SMTP credentials"):
            builder.build_package(self.source, self.root / "bad", epoch=0)


if __name__ == "__main__":
    unittest.main()
