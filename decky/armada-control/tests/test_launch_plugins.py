import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))
with mock.patch.dict(sys.modules, {
    name: types.ModuleType(name) for name in ("armada_game_tweaks", "armada_turnip")
}):
    from armada_control import launch_plugins


class LaunchWrapperTokensTests(unittest.TestCase):
    def test_cleanup_requires_image_support_and_preserves_disabled_declarations(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        marker = directory / "plugin-features"
        self.enterContext(mock.patch.object(launch_plugins, "PLUGIN_FEATURES", marker))
        self.enterContext(mock.patch.object(launch_plugins, "USER_HOME", directory))
        helper = types.ModuleType("armada_launch_plugins")
        enabled = {"disabled": False, "wrapper": "~/one"}
        disabled = {"disabled": True, "wrapper": "~/.lsfg"}
        helper.declared = mock.Mock(return_value=[enabled, disabled])
        helper.launch_option_tokens = mock.Mock(side_effect=lambda plugin: [plugin["wrapper"], "/home/armada/one"])
        with mock.patch.dict(sys.modules, {helper.__name__: helper}):
            self.assertEqual(launch_plugins.launch_wrapper_tokens(), [])
            marker.write_text("other.feature\n", encoding="utf-8")
            self.assertEqual(launch_plugins.launch_wrapper_tokens(), [])
            helper.declared.assert_not_called()
            marker.write_text("other.feature\nlaunch.wrapper\n", encoding="utf-8")
            self.assertEqual(launch_plugins.launch_wrapper_tokens(), ["/home/armada/one", "~/.lsfg", "~/one"])
            helper.declared.assert_called_once_with(directory)
