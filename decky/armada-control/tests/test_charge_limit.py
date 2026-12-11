import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))

from armada_control.charge_limit import ChargeLimit


class ChargeLimitTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.switch = root / "charge_control_en"
        self.switch.write_text("1\n")
        self.start = root / "charge_control_start_threshold"
        self.end = root / "charge_control_end_threshold"
        self.start.write_text("70\n")
        self.end.write_text("80\n")
        self.control = ChargeLimit(root)
        self.settings = root / "settings" / "charge-limit.json"
        env = {"DECKY_PLUGIN_SETTINGS_DIR": str(self.settings.parent)}
        self.enterContext(patch.dict(os.environ, env))

    def test_toggle_changes_the_enable_bit_and_preserves_both_thresholds(self):
        self.assertEqual(self.control.get_state(), {"enabled": True})
        self.assertEqual(self.control.set_state(False), {"enabled": False})
        self.assertEqual(self.switch.read_text(), "0\n")
        self.assertEqual(self.control.set_state(True), {"enabled": True})
        self.assertEqual(self.switch.read_text(), "1\n")
        self.assertEqual(self.start.read_text(), "70\n")
        self.assertEqual(self.end.read_text(), "80\n")
        self.assertEqual(json.loads(self.settings.read_text()), {"enabled": True})

    def test_old_slider_value_is_ignored_at_startup(self):
        self.settings.parent.mkdir()
        self.settings.write_text('{"enabled": false, "limit": 65}')
        self.control.sync()
        self.assertEqual(self.switch.read_text(), "0\n")
        self.assertEqual(self.end.read_text(), "80\n")

    def test_kernel_without_native_switch_does_not_offer_toggle(self):
        self.switch.unlink()
        self.assertIsNone(self.control.get_state())
        with self.assertRaises(RuntimeError):
            self.control.set_state(False)
        self.assertEqual(self.end.read_text(), "80\n")

    def test_firmware_refusal_does_not_persist_preference(self):
        with patch.object(Path, "write_text"):
            with self.assertRaisesRegex(RuntimeError, "did not accept"):
                self.control.set_state(False)
        self.assertFalse(self.settings.exists())
