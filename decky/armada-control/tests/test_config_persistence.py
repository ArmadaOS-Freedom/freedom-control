import configparser
import copy
import sys
import tempfile
import types
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, current_thread
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "py_modules"))
from armada_control import fan_curves, power

with mock.patch.dict(sys.modules, {
    name: types.ModuleType(name) for name in ("armada_game_tweaks", "armada_turnip")
}):
    from armada_control import tweaks


class CompatHistoryTests(unittest.TestCase):
    def test_only_missing_state_is_a_fresh_install(self):
        state = Path(self.enterContext(tempfile.TemporaryDirectory())) / "compat-applied.json"
        self.enterContext(mock.patch.object(tweaks, "COMPAT_APPLIED_STATE", state))
        write = self.enterContext(mock.patch.object(tweaks, "call"))
        self.assertEqual(tweaks.load_compat_applied(), {"appids": [], "protonDefault": ""})
        for damaged in ("{", "[]", '{"appids":"620"}', '{"appids":[],"protonDefault":null}'):
            with self.subTest(damaged=damaged):
                state.write_text(damaged, encoding="utf-8")
                with self.assertRaises(ValueError):
                    tweaks.load_compat_applied()
                with self.assertRaises(ValueError):
                    tweaks.save_compat_applied(["620"], "new-default")
                write.assert_not_called()
                self.assertEqual(state.read_text(encoding="utf-8"), damaged)
        state.write_text('{"appids":[620]}', encoding="utf-8")
        self.assertEqual(tweaks.load_compat_applied(), {"appids": ["620"], "protonDefault": ""})


class PowerPersistenceTests(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.override = directory / "power-profiles.conf"
        factory = directory / "factory.conf"
        settings = (
            "\ncpu_governor=schedutil\ncpu_max=0.60\ncpu_underclock=none\n"
            "gpu_max=0.60\ngpu_min=0.00\nfan_curve=relaxed\n"
        )
        factory.write_text(
            "[general]\ndefault_profile=balanced\n"
            + "".join(f"[profile.{name}]" + settings for name in power.PROFILES)
            + "[fan]\ncharging_pwm=0\n",
            encoding="utf-8",
        )
        self.override.write_text(
            "[profile.eco]\ngpu_max=0.70\ncpu_policy_hand_authored=42\n"
            "[general]\nspecial=keep\n",
            encoding="utf-8",
        )
        for module in (power, fan_curves):
            self.enterContext(mock.patch.object(module, "POWER_CONFIG", self.override))
            self.enterContext(mock.patch.object(module, "FACTORY_POWER_CONFIG", factory))
            self.enterContext(mock.patch.object(module, "call", self.write_config))
        self.enterContext(mock.patch.object(power, "device_env", return_value={}))

    def write_config(self, action, *, name, text):
        self.assertEqual((action, name), ("write_config", "power"))
        self.override.write_text(text, encoding="utf-8")

    def change(self, value="0.78"):
        return {"path": ["profiles", "balanced", "gpu_max"], "value": value}

    def test_reject_the_whole_batch_before_touching_overrides(self):
        initial = self.override.read_bytes()
        for bad in (
            self.change("1.01"),
            self.change("nan"),
            {"path": ["profiles", "eco", "label"], "value": "overwrite"},
            {"path": ["profiles", "balanced", "gpu_min"], "value": "0.92"},
            {"path": ["profiles", "balanced", "gpu_min_mhz"], "value": True},
            {"path": ["profiles", "balanced", "cpu_max_policy6"], "value": 0},
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                power.patch_power_config([self.change(), bad])
            self.assertEqual(self.override.read_bytes(), initial)

    def test_absolute_edits_and_clear_preserve_legacy_and_dormant_values(self):
        with self.override.open("a", encoding="utf-8") as target:
            target.write("[profile.balanced]\ncpu_max_policy8=1804800\nhand_written=keep\n")
        changes = [
            {"path": ["profiles", "balanced", "gpu_max_mhz"], "value": 550},
            {"path": ["profiles", "balanced", "cpu_max_policy6"], "value": 2438400},
        ]

        balanced = power.patch_power_config(changes)["profiles"]["balanced"]

        self.assertEqual(balanced["gpu_max_mhz"], 550)
        self.assertEqual(balanced["gpu_max"], "0.60")
        self.assertEqual(balanced["cpu_max_policy6"], 2438400)
        self.assertEqual(balanced["cpu_max_policy8"], 1804800)
        before_clear = configparser.ConfigParser()
        before_clear.read(self.override, encoding="utf-8")
        self.assertEqual(before_clear.get("profile.balanced", "gpu_max_mhz"), "550")
        self.assertEqual(before_clear.get("profile.balanced", "cpu_max_policy6"), "2438400")
        self.assertFalse(before_clear.has_option("profile.balanced", "gpu_max"))

        balanced = power.patch_power_config([
            {**change, "value": None} for change in changes
        ])["profiles"]["balanced"]

        self.assertIsNone(balanced["gpu_max_mhz"])
        self.assertEqual(balanced["gpu_max"], "0.60")
        self.assertNotIn("cpu_max_policy6", balanced)
        after_clear = configparser.ConfigParser()
        after_clear.read(self.override, encoding="utf-8")
        self.assertEqual(dict(after_clear["profile.balanced"]), {
            "cpu_max_policy8": "1804800",
            "hand_written": "keep",
        })

    def test_absolute_gpu_min_uses_the_same_opp_as_the_legacy_max(self):
        limits = {"gpuHz": [257_000_000, 550_500_000, 650_000_000, 900_000_000]}
        self.enterContext(mock.patch.object(power, "freq_limits", return_value=limits))
        power.patch_power_config([self.change("0.65")])
        edit_min = {"path": ["profiles", "balanced", "gpu_min_mhz"], "value": 550}

        balanced = power.patch_power_config([edit_min])["profiles"]["balanced"]
        self.assertEqual(balanced["gpu_min_mhz"], 550)
        before_invalid_edit = self.override.read_bytes()
        with self.assertRaisesRegex(ValueError, "GPU minimum exceeds maximum"):
            power.patch_power_config([{**edit_min, "value": 650}])
        self.assertEqual(self.override.read_bytes(), before_invalid_edit)

    def test_performance_edit_preserves_legacy_extreme_values(self):
        factory = configparser.ConfigParser()
        factory.read(power.FACTORY_POWER_CONFIG, encoding="utf-8")
        factory.remove_section("profile.extreme")
        factory["profile.performance"]["gpu_max"] = "0.604"
        factory["profile.performance"]["cpu_max_policy0"] = "2208000"
        with power.FACTORY_POWER_CONFIG.open("w", encoding="utf-8") as target:
            factory.write(target)

        current = power.patch_power_config([
            {"path": ["profiles", "performance", "gpu_max"], "value": "0.91"},
        ])
        self.assertEqual(current["profiles"]["performance"]["gpu_max"], "0.91")
        self.assertEqual(current["profiles"]["extreme"]["gpu_max"], "0.604")
        saved = configparser.ConfigParser()
        saved.read(self.override, encoding="utf-8")
        self.assertEqual(saved["profile.extreme"]["cpu_max_policy0"], "2208000")
        self.assertEqual(saved["profile.eco"]["cpu_policy_hand_authored"], "42")

    def test_performance_edit_preserves_partial_extreme_and_allows_explicit_changes(self):
        factory = configparser.ConfigParser()
        factory.read(power.FACTORY_POWER_CONFIG, encoding="utf-8")
        factory.remove_section("profile.extreme")
        factory["profile.extreme"] = {"cpu_governor": "performance"}
        with power.FACTORY_POWER_CONFIG.open("w", encoding="utf-8") as target:
            factory.write(target)

        result = power.patch_power_config([
            {"path": ["profiles", "performance", "gpu_max"], "value": "0.91"},
            {"path": ["profiles", "performance", "cpu_max"], "value": "0.92"},
            {"path": ["profiles", "extreme", "cpu_max"], "value": "0.94"},
        ])
        self.assertEqual(result["profiles"]["extreme"]["cpu_governor"], "performance")
        self.assertEqual(result["profiles"]["extreme"]["gpu_max"], "0.60")
        self.assertEqual(result["profiles"]["extreme"]["cpu_max"], "0.94")

    def test_performance_edit_preserves_interpolated_extreme_fallback(self):
        factory = configparser.ConfigParser()
        factory.read(power.FACTORY_POWER_CONFIG, encoding="utf-8")
        factory["profile.performance"]["cpu_max"] = "0.70"
        factory["profile.performance"]["gpu_max"] = "%(cpu_max)s"
        factory.remove_section("profile.extreme")
        factory["profile.extreme"] = {"gpu_min": "0.60"}
        with power.FACTORY_POWER_CONFIG.open("w", encoding="utf-8") as target:
            factory.write(target)

        result = power.patch_power_config([
            {"path": ["profiles", "performance", "cpu_max"], "value": "0.50"},
        ])
        self.assertEqual(result["profiles"]["performance"]["gpu_max"], "0.50")
        self.assertEqual(result["profiles"]["extreme"]["gpu_max"], "0.70")

    def test_rounded_edit_does_not_clear_a_distinct_factory_value(self):
        factory = configparser.ConfigParser()
        factory.read(power.FACTORY_POWER_CONFIG, encoding="utf-8")
        factory["profile.balanced"]["gpu_max"] = "0.604"
        with power.FACTORY_POWER_CONFIG.open("w", encoding="utf-8") as target:
            factory.write(target)

        result = power.patch_power_config([self.change("0.60")])
        self.assertEqual(result["profiles"]["balanced"]["gpu_max"], "0.60")
        saved = configparser.ConfigParser()
        saved.read(self.override, encoding="utf-8")
        self.assertEqual(saved["profile.balanced"]["gpu_max"], "0.60")

    def test_reject_gpu_range_made_invalid_by_rendering(self):
        with self.override.open("a", encoding="utf-8") as target:
            target.write("[profile.balanced]\ngpu_min=0.604\ngpu_max=0.70\n")
        before = self.override.read_bytes()
        with self.assertRaisesRegex(ValueError, "GPU minimum exceeds maximum"):
            power.patch_power_config([self.change("0.604")])
        self.assertEqual(self.override.read_bytes(), before)

    def test_power_and_charging_fan_share_one_transaction_lock(self):
        self.assertIs(power.POWER_CONFIG_LOCK, fan_curves.POWER_CONFIG_LOCK)
        lock = power.POWER_CONFIG_LOCK
        first_writing, second_waiting, release = Event(), Event(), Event()

        class ObserveChargingWrite:
            def __enter__(inner):
                if current_thread().name.startswith("charging"):
                    second_waiting.set()
                return lock.__enter__()

            def __exit__(inner, *args):
                return lock.__exit__(*args)

        def pause_before_first_write(action, *, name, text):
            first_writing.set()
            if not release.wait(5):
                raise RuntimeError("test did not release power write")
            self.write_config(action, name=name, text=text)

        observer = ObserveChargingWrite()
        with (mock.patch.object(power, "POWER_CONFIG_LOCK", observer),
              mock.patch.object(fan_curves, "POWER_CONFIG_LOCK", observer),
              mock.patch.object(power, "call", pause_before_first_write),
              ThreadPoolExecutor(max_workers=1, thread_name_prefix="profile") as profiles,
              ThreadPoolExecutor(max_workers=1, thread_name_prefix="charging") as charging):
            first = profiles.submit(power.patch_power_config, [self.change()])
            try:
                self.assertTrue(first_writing.wait(5))
                second = charging.submit(fan_curves.save_charging_pwm, 50)
                self.assertTrue(second_waiting.wait(5))
            finally:
                release.set()
            self.assertEqual(first.result(timeout=5)["profiles"]["balanced"]["gpu_max"], "0.78")
            self.assertEqual(second.result(timeout=5), 50)

        parsed = configparser.ConfigParser()
        parsed.read(self.override, encoding="utf-8")
        self.assertEqual(parsed["profile.balanced"]["gpu_max"], "0.78")
        self.assertEqual(parsed["profile.eco"]["gpu_max"], "0.70")
        self.assertEqual(parsed["profile.eco"]["cpu_policy_hand_authored"], "42")
        self.assertEqual(parsed["fan"]["charging_pwm"], "50")
        self.assertEqual(parsed["general"]["special"], "keep")
        self.assertFalse(parsed.has_section("profile.extreme"))


class TweaksPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.state = {
            "global": {"keep": 1},
            "games": {
                "100": {"env": {"OLD": "1", "KEEP": "yes"}},
                "200": {"flag": 1},
            },
        }
        self.enterContext(mock.patch.object(
            tweaks, "load_tweaks", side_effect=lambda: copy.deepcopy(self.state),
        ))
        self.enterContext(mock.patch.object(tweaks, "save_tweaks", side_effect=self.save))
        self.patch = tweaks.patch_tweaks

    def save(self, value):
        self.state.clear()
        self.state.update(copy.deepcopy(value))

    def test_patch_merges_and_preserves_untouched_fields(self):
        self.patch([
            {"path": ["games", "100", "env", "OLD"], "remove": True},
            {"path": ["games", "100", "env", "NULL"], "value": None},
        ])
        self.assertEqual(self.state["games"]["100"]["env"], {"KEEP": "yes", "NULL": None})
        self.assertEqual(self.state["games"]["200"], {"flag": 1})
        self.assertEqual(self.state["global"], {"keep": 1})

    def test_queued_removals_do_not_recreate_missing_profiles_or_replace_scalars(self):
        before = copy.deepcopy(self.state)
        result = self.patch([
            {"path": ["games", "300", "flag"], "remove": True},
            {"path": ["games", "200", "flag", "child"], "remove": True},
        ])
        self.assertEqual(result, before)

    def test_invalid_appid_rejects_whole_patch(self):
        snapshot = copy.deepcopy(self.state)
        with self.assertRaises(ValueError):
            self.patch([
                {"path": ["games", "200", "flag"], "value": 2},
                {"path": ["games", "wrong", "env", "X"], "value": "y"},
            ])
        self.assertEqual(self.state, snapshot)
