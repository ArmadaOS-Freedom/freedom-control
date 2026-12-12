import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))

from armada_control import steam


class GameMaintenanceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        library = self.root / "Steam"
        self.apps = library / "steamapps"
        self.apps.mkdir(parents=True)
        self.proc = self.root / "proc"
        self.proc.mkdir()
        for target, key, value in (
            (steam, "STEAM_ROOT", library),
            (steam, "STEAM_APPS_DIR", self.apps),
            (steam, "PROC_ROOT", self.proc),
            (os, "geteuid", lambda: 1000),
        ):
            patcher = mock.patch.object(target, key, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.shader = self.apps / "shadercache/620"
        self.prefix = self.apps / "compatdata/620"
        self.game = self.apps / "common/Portal 2"
        self.write(self.apps / "appmanifest_620.acf", '"installdir"  "Portal 2"')

    def write(self, path, content="x"):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def test_data_types_libraries_and_shared_files_are_distinct(self):
        sd = self.root / "sd"
        alias = self.root / "alias"
        alias.symlink_to(sd)
        self.write(self.apps / "libraryfolders.vdf", f'"path" "{sd}"\n"path" "{alias}"')
        self.write(self.shader / "state.patch")
        self.write(sd / "steamapps/shadercache/620/foz/pipelines.foz", "yy")
        self.write(self.shader / "fex-emu/DiskCache/code.foz", "fff")
        self.write(self.prefix.joinpath(*steam.PREFIX_FEX_CACHE) / "code.foz", "gggg")
        save = self.prefix / "pfx/drive_c/users/steamuser/Documents/save.dat"
        self.write(save, "ssssssss")
        for name in steam.VKD3D_FILES:
            self.write(self.game / "bin/x64" / name)
        self.write(self.game / "portal2.exe")
        self.write(self.game / "a/b/c/d/vkd3d-proton.cache")
        self.write(self.apps / "compatdata/6200/save")
        self.assertEqual(steam.game_maintenance("620"),
                         dict(shaderCache=5, fexCache=7, prefix=12, busy=False))
        self.assertEqual(steam.game_maintenance("620", "shaderCache"),
                         dict(shaderCache=0, fexCache=7, prefix=12, busy=False))
        self.assertTrue((self.game / "portal2.exe").is_file())
        self.assertTrue((self.game / "a/b/c/d/vkd3d-proton.cache").is_file())
        self.assertEqual(steam.game_maintenance("620", "fexCache"),
                         dict(shaderCache=0, fexCache=0, prefix=8, busy=False))
        self.assertTrue(save.is_file())
        self.assertEqual(steam.game_maintenance("620", "prefix"),
                         dict(shaderCache=0, fexCache=0, prefix=0, busy=False))
        self.assertFalse(self.prefix.exists())
        self.assertTrue((self.apps / "compatdata/6200/save").is_file())

    def test_invalid_targets(self):
        for bad in ("", "0", "../620", "620/..", "-1", "4294967296", "620\n"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                steam.game_maintenance(bad, "prefix")
        with self.assertRaises(ValueError):
            steam.game_maintenance("620", "unknown")

    def test_busy_processes_block_each_action_at_execution_time(self):
        self.write(self.prefix / "save")
        self.write(self.shader / "cache")
        self.write(self.shader / "fex-emu/code")
        proc = self.proc / "42"
        self.write(proc / "environ", "STEAM_COMPAT_DATA_PATH=/compatdata/6200\0")
        self.assertFalse(steam.game_maintenance("620")["busy"])
        for attr, data in (
            ("environ", "SteamAppId=620\0"),
            ("cmdline", "shader-worker\0/path/shadercache/620\0"),
            ("environ", "STEAM_COMPAT_DATA_PATH=/compatdata/620/pfx\0"),
        ):
            self.write(proc / attr, data)
            for category in steam.CATEGORIES:
                self.assertTrue(steam.game_maintenance("620", category)["busy"])
            (proc / attr).unlink()
        (proc / "fd").mkdir()
        (proc / "fd/6").symlink_to(self.shader / "cache")
        self.assertTrue(steam.game_maintenance("620", "shaderCache")["busy"])
        self.assertTrue((self.shader / "cache").exists())
        self.assertTrue((self.shader / "fex-emu/code").exists())
        self.assertTrue((self.prefix / "save").exists())

    def test_symlinks_and_malformed_install_directory_cannot_redirect_cleanup(self):
        outside = self.root / "outside"
        self.write(outside / "Local/fex-emu/keep")
        self.write(outside / "vkd3d-proton.cache")
        self.shader.parent.mkdir()
        self.shader.symlink_to(outside)
        user = self.prefix / "pfx/drive_c/users/steamuser"
        user.mkdir(parents=True)
        (user / "AppData").symlink_to(outside)
        self.write(self.prefix / "user.reg")
        self.game.mkdir(parents=True)
        (self.game / "bin").symlink_to(outside)
        self.assertEqual(steam.game_maintenance("620"),
                         dict(shaderCache=0, fexCache=0, prefix=1, busy=False))
        steam.game_maintenance("620", "fexCache")
        steam.game_maintenance("620", "shaderCache")
        self.write(self.apps / "appmanifest_620.acf", '"installdir" "../../../outside"')
        steam.game_maintenance("620", "shaderCache")
        steam.game_maintenance("620", "prefix")
        self.prefix.symlink_to(outside)
        steam.game_maintenance("620", "prefix")
        self.assertTrue(self.prefix.is_symlink())
        self.assertTrue((outside / "Local/fex-emu/keep").is_file())
        self.assertTrue((outside / "vkd3d-proton.cache").is_file())
