import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))

from armada_control import system


def completed(stdout="", returncode=0):
    return SimpleNamespace(returncode=returncode, stdout=stdout)


class ExtremeThermalBoostTests(unittest.TestCase):
    COMMAND = [
        "/usr/bin/busctl", "--system", "--json=short", "--timeout=2s", "call",
        "org.armada.Power", "/org/armada/Power", "org.armada.Power1",
    ]

    @mock.patch.object(system, "run_cmd")
    def test_read_returns_live_status(self, run_cmd):
        run_cmd.return_value = completed('{"type":"bbbb","data":[true,true,false,false]}')
        self.assertEqual(system.get_extreme_thermal_boost(), {
            "available": True, "activeExtreme": True, "enabled": False, "recoveryPending": False,
        })
        run_cmd.assert_called_once_with(self.COMMAND + ["GetExtremeThermalBoost"], timeout=3)

    @mock.patch.object(system, "run_cmd")
    def test_recovery_state_stays_visible_when_unavailable(self, run_cmd):
        run_cmd.return_value = completed('{"type":"bbbb","data":[false,false,false,true]}')
        self.assertEqual(system.get_extreme_thermal_boost(), {
            "available": False, "activeExtreme": False, "enabled": False, "recoveryPending": True,
        })

    @mock.patch.object(system, "run_cmd")
    def test_old_daemon_and_invalid_replies_hide_switch(self, run_cmd):
        for reply in (
            None,
            completed(returncode=1),
            completed("not JSON"),
            completed('{"type":"bbbb","data":[true,"yes",false,false]}'),
            completed('{"type":"bbbb","data":[true,true,false]}'),
            completed('{"type":"bbb","data":[true,true,false]}'),
        ):
            with self.subTest(reply=reply):
                run_cmd.return_value = reply
                self.assertEqual(system.get_extreme_thermal_boost(), {
                    "available": False, "activeExtreme": False, "enabled": False, "recoveryPending": False,
                })

    @mock.patch.object(system, "run_cmd")
    def test_write_uses_boolean_dbus_signature_and_returns_effective_state(self, run_cmd):
        for requested, argument in ((True, "true"), (False, "false")):
            with self.subTest(requested=requested):
                run_cmd.reset_mock()
                run_cmd.return_value = completed('{"type":"b","data":[false]}')
                self.assertIs(system.set_extreme_thermal_boost(requested), False)
                run_cmd.assert_called_once_with(
                    self.COMMAND + ["SetExtremeThermalBoost", "b", argument], timeout=3,
                )

    @mock.patch.object(system, "run_cmd")
    def test_bad_input_never_dispatches(self, run_cmd):
        for value in (1, 0, "true", None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                system.set_extreme_thermal_boost(value)
        run_cmd.assert_not_called()

    @mock.patch.object(system, "run_cmd")
    def test_write_rejects_failure_and_wrong_reply_type(self, run_cmd):
        for reply in (
            None,
            completed(returncode=1),
            completed('{"type":"s","data":["ok"]}'),
        ):
            with self.subTest(reply=reply), self.assertRaises(RuntimeError):
                run_cmd.return_value = reply
                system.set_extreme_thermal_boost(True)
