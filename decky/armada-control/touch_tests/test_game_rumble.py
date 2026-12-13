import sys
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from evdev import ecodes, ff

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))
from freedom_touch.game_rumble import GameRumble, MAX_DURATION_MS


class GameRumbleTests(unittest.TestCase):
    def test_uinput_upload_play_stop_and_erase_keep_the_channels_separate(self):
        bridge = GameRumble.__new__(GameRumble)
        bridge.ui = Mock()
        bridge.strength = 25
        bridge.effects = {}
        bridge.uploaded = {}
        bridge.devices = {"left": Mock(), "right": Mock()}
        bridge._discover = Mock()
        left, right = bridge.devices.values()
        left.upload_effect.return_value = 2
        right.upload_effect.return_value = 7
        upload = SimpleNamespace(
            retval=-1,
            effect=ff.Effect(
                ecodes.FF_RUMBLE, 1, 0, ff.Trigger(0, 0), ff.Replay(60000, 0),
                ff.EffectType(ff_rumble_effect=ff.Rumble(32000, 12000)),
            ),
        )
        bridge.ui.begin_upload.return_value = upload

        bridge._upload(15)
        bridge.ui.end_upload.assert_called_once_with(upload)
        self.assertEqual(upload.retval, 0)
        bridge._play(1, 3)
        for device, index, magnitude in ((left, 2, 8000), (right, 7, 3000)):
            effect = device.upload_effect.call_args.args[0]
            self.assertEqual(effect.u.ff_rumble_effect.strong_magnitude, magnitude)
            self.assertEqual(effect.ff_replay.length, MAX_DURATION_MS)
            device.write.assert_called_once_with(ecodes.EV_FF, index, 1)

        bridge._play(1, 1)
        bridge._play(1, 0)
        for device, index in ((left, 2), (right, 7)):
            self.assertEqual(device.upload_effect.call_count, 1)
            device.write.assert_called_with(ecodes.EV_FF, index, 0)

        erase = SimpleNamespace(effect_id=1, retval=-1)
        bridge.ui.begin_erase.return_value = erase
        bridge._erase(16)
        bridge.ui.end_erase.assert_called_once_with(erase)
        self.assertEqual(erase.retval, 0)
        left.erase_effect.assert_called_once_with(2)
        right.erase_effect.assert_called_once_with(7)
        self.assertEqual(bridge.effects, {})
        self.assertEqual(bridge.uploaded, {})
