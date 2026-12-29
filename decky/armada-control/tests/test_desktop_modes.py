from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))
from armada_control import system


class DesktopModesTest(unittest.TestCase):
    def test_denial_option_and_saved_selection_follow_freedom(self):
        with patch.object(system, "call", return_value={
            "value": "denial", "modes": ["desktop", "mobile", "denial"],
        }):
            self.assertEqual(system.desktop_mode(), "denial")
            self.assertEqual(system.desktop_modes(), [
                {"data": "desktop", "label": "Plasma Desktop"},
                {"data": "mobile", "label": "Plasma Mobile"},
                {"data": "denial", "label": "Denial Mobile"},
            ])

    def test_existing_freedom_keeps_both_plasma_choices(self):
        with patch.object(system, "call", return_value={"value": "mobile"}):
            self.assertEqual(system.desktop_mode(), "mobile")
            self.assertEqual([option["data"] for option in system.desktop_modes()], ["desktop", "mobile"])

    def test_missing_denial_is_not_shown(self):
        with patch.object(system, "call", return_value={"value": "mobile", "modes": ["desktop", "mobile"]}):
            self.assertEqual([option["data"] for option in system.desktop_modes()], ["desktop", "mobile"])


if __name__ == "__main__":
    unittest.main()
