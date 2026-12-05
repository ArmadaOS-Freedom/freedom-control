import configparser
import copy
import math
import shutil
import time
from .power_config import FACTORY_POWER_CONFIG, POWER_CONFIG, POWER_CONFIG_LOCK, render_config
from .privileged import call
from .system import device_env
PROFILES = ("eco", "balanced", "performance", "extreme")


def default_label(name):
    return name.replace("_", " ").title()


def restore_factory_power_config(reason):
    # Remove invalid /etc overrides so factory-only sections keep tracking /usr.
    if not POWER_CONFIG.exists():
        raise reason
    backup = POWER_CONFIG.with_name(f"{POWER_CONFIG.name}.invalid-{time.strftime('%Y%m%d-%H%M%S')}")
    try:
        shutil.copy2(POWER_CONFIG, backup)
        POWER_CONFIG.unlink()
    except OSError:
        raise reason


def chip_power_config():
    # Optional per-SoC factory layer beside the shared factory; no class means
    # no layer at all.
    soc_class = device_env().get("ARMADA_SOC_CLASS", "")
    if not soc_class:
        return None
    return FACTORY_POWER_CONFIG.with_name(f"power-profiles-{soc_class}.conf")


def read_power_parser(path=None, override=None):
    parser = configparser.ConfigParser()
    # Common factory, optional SoC factory, then the effective /etc override.
    if path is None or path == FACTORY_POWER_CONFIG:
        paths = [FACTORY_POWER_CONFIG, chip_power_config()]
        if path is None and override is None:
            paths.append(POWER_CONFIG)
    else:
        paths = [path]
    loaded = parser.read([candidate for candidate in paths if candidate and candidate.exists()])
    if override is not None:
        parser.read_string(override)
    elif not loaded:
        raise FileNotFoundError(path or FACTORY_POWER_CONFIG)
    return parser


def read_power(path=None, repair=True):
    with POWER_CONFIG_LOCK:
        try:
            parser = read_power_parser(path)
            return parser, parsed_power(copy.deepcopy(parser))
        except (configparser.Error, FileNotFoundError, ValueError) as exc:
            # Avoid factory-restore on IO errors or code bugs in the read path.
            if path is None and repair:
                restore_factory_power_config(exc)
                return read_power(FACTORY_POWER_CONFIG, repair=False)
            raise


def parse_power(path=None, repair=True):
    return read_power(path, repair)[1]


def ensure_extreme_profile(parser):
    # Old three-profile configs stay valid: synthesize [profile.extreme] from the
    # effective performance section. An existing extreme section is independent:
    # only fill missing required fields, never optional per-policy caps.
    section = "profile.extreme"
    absent = not parser.has_section(section)
    if absent:
        parser.add_section(section)
        if not parser.has_option(section, "label"):
            parser.set(section, "label", "Extreme")
    if parser.has_section("profile.performance"):
        if absent:
            source = list(parser.items("profile.performance"))
        else:
            source = [(key, parser.get("profile.performance", key))
                      for key in ("cpu_governor", "cpu_max", "cpu_underclock",
                                  "gpu_max", "gpu_min", "fan_curve")
                      if parser.has_option("profile.performance", key)]
        for key, value in source:
            if not parser.has_option(section, key):
                parser.set(section, key, value)
    if not parser.has_option(section, "label"):
        parser.set(section, "label", "Extreme")


def parsed_power(parser):
    for section in ("general", "fan"):
        if not parser.has_section(section):
            raise ValueError(f"missing config section [{section}]")
    data = {
        "general": {"default_profile": parser.get("general", "default_profile")},
        "profiles": {},
        "fan_curves": {},
        "fan": {},
        "underclocks": {},
    }
    ensure_extreme_profile(parser)
    for name in PROFILES:
        section = f"profile.{name}"
        if not parser.has_section(section):
            raise ValueError(f"missing config section [{section}]")
        data["profiles"][name] = {
            "label": parser.get(section, "label", fallback="") or default_label(name),
            "cpu_governor": parser.get(section, "cpu_governor"),
            "cpu_max": parser.get(section, "cpu_max"),
            "cpu_underclock": parser.get(section, "cpu_underclock"),
            "gpu_max": parser.get(section, "gpu_max"),
            "gpu_min": parser.get(section, "gpu_min"),
            "fan_curve": parser.get(section, "fan_curve"),
            "bypass_charge": "1" if parser.get(section, "bypass_charge", fallback="0").strip().lower()
            in ("1", "true", "yes", "on") else "0",
        }
    for section in parser.sections():
        if section.startswith("fan_curve."):
            name = section.split(".", 1)[1]
            data["fan_curves"][name] = {
                "label": parser.get(section, "label", fallback="") or default_label(name),
                "curve": parser.get(section, "curve"),
            }
            continue
        if not section.startswith("underclock."):
            continue
        parts = section.split(".")
        if len(parts) == 3:
            _, device_class, level = parts
            data["underclocks"].setdefault(device_class, {})[level] = dict(parser.items(section))
    data["fan"] = dict(parser.items("fan"))
    return data


# Only editable fields are written to /etc; factory-only fields stay in /usr.
EDITABLE_KEYS = ("cpu_governor", "cpu_max", "cpu_underclock", "gpu_max", "gpu_min", "fan_curve", "bypass_charge")
NUMERIC_KEYS = ("cpu_max", "gpu_max", "gpu_min")
SWITCH_KEYS = ("bypass_charge",)


def profile_overrides(profile):
    out = {}
    for key in EDITABLE_KEYS:
        value = profile[key]
        out[key] = f"{float(value):.2f}" if key in NUMERIC_KEYS else str(value)
    return out


def set_or_clear(parser, section, key, value, keep):
    if keep:
        if not parser.has_section(section):
            parser.add_section(section)
        parser.set(section, key, value)
    elif parser.has_section(section) and parser.has_option(section, key):
        parser.remove_option(section, key)


def render_power(data, factory, paths=None, extreme_values=None):
    # Preserve hand-edited /etc fields outside the plugin-owned keys.
    parser = configparser.ConfigParser()
    parser.optionxform = str
    parser.read(POWER_CONFIG)

    for key, value in (extreme_values or {}).items():
        set_or_clear(parser, 'profile.extreme', key, value, True)

    if paths is None or ("general", "default_profile") in paths:
        set_or_clear(parser, "general", "default_profile", data["general"]["default_profile"],
                     data["general"]["default_profile"] != factory["general"]["default_profile"])
    for name in PROFILES:
        keys = EDITABLE_KEYS if paths is None else tuple(
            key for key in EDITABLE_KEYS if ("profiles", name, key) in paths
        )
        if not keys:
            continue
        overrides = profile_overrides(data["profiles"][name])
        defaults = factory["profiles"][name]
        changed = {
            key for key in keys
            if (float(overrides[key]) != float(defaults[key]) if key in NUMERIC_KEYS
                else overrides[key] != defaults[key])
        }
        for key in keys:
            keep = name == "extreme" or (bool(changed) if paths is None else key in changed)
            set_or_clear(parser, f"profile.{name}", key, overrides[key], keep)

    for section in ("general", *(f"profile.{name}" for name in PROFILES)):
        if parser.has_section(section) and not parser.options(section):
            parser.remove_section(section)

    return render_config(parser)


def factory_power_defaults():
    try:
        return parse_power(FACTORY_POWER_CONFIG)
    except OSError:
        return parse_power()


def save_power_config(data):
    if not isinstance(data, dict) or not isinstance(data.get("general"), dict):
        raise ValueError("invalid power config")
    data["general"]["default_profile"] = data["general"].get("default_profile", "")
    if data["general"]["default_profile"] not in PROFILES:
        raise ValueError("invalid power config")
    with POWER_CONFIG_LOCK:
        try:
            rendered = render_power(data, factory_power_defaults())
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"malformed power config: {exc}")
        call("write_config", name="power", text=rendered)


def _power_change(change):
    if not isinstance(change, dict) or set(change) != {"path", "value"}:
        raise ValueError("invalid power change")
    path, value = change["path"], change["value"]
    if not isinstance(path, list) or not all(isinstance(key, str) for key in path):
        raise ValueError("invalid power path")
    if path == ["general", "default_profile"]:
        if value in PROFILES:
            return tuple(path), value
    elif (len(path) == 3 and path[0] == "profiles"
          and path[1] in PROFILES and path[2] in EDITABLE_KEYS and isinstance(value, str) and value):
        if path[2] in NUMERIC_KEYS:
            number = float(value)
            if not math.isfinite(number) or not 0 <= number <= 1:
                raise ValueError("power ratio out of range")
        if path[2] in SWITCH_KEYS and value not in ("0", "1"):
            raise ValueError("power switch out of range")
        return tuple(path), value
    raise ValueError("invalid power field")


def preserved_extreme(parser, updates):
    section = "profile.extreme"
    performance_keys = [key for key in EDITABLE_KEYS if ("profiles", "performance", key) in updates]
    edits_extreme = any(path[:2] == ("profiles", "extreme") for path in updates)
    if not parser.has_section(section) and (performance_keys or edits_extreme):
        # Materialize the legacy synthetic profile before changing its source,
        # including optional per-policy caps inherited by old configurations.
        ensure_extreme_profile(parser)
        return dict(parser.items(section))
    if not performance_keys:
        return {}
    return {
        key: parser.get("profile.performance", key) for key in EDITABLE_KEYS
        if not parser.has_option(section, key) and parser.has_option("profile.performance", key)
    }


def gpu_limits(data):
    return {profile: (values["gpu_min"], values["gpu_max"])
            for profile, values in data["profiles"].items()}


def validate_gpu_ranges(ranges, profiles):
    for profile in profiles:
        minimum, maximum = ranges[profile]
        if float(minimum) > float(maximum):
            raise ValueError("GPU minimum exceeds maximum")


def patch_power_config(changes):
    if not isinstance(changes, list):
        raise ValueError("invalid power changes")
    updates = dict(_power_change(change) for change in changes)
    with POWER_CONFIG_LOCK:
        parser, data = read_power()
        if not updates:
            return data
        original_limits = gpu_limits(data)
        edited_gpu = {path[1] for path in updates if path[-1] in ("gpu_min", "gpu_max")}
        for path, value in updates.items():
            if path[0] == "general":
                data["general"][path[1]] = value
            else:
                data["profiles"][path[1]][path[2]] = value
        validate_gpu_ranges(gpu_limits(data), edited_gpu)
        rendered = render_power(data, factory_power_defaults(), updates, preserved_extreme(parser, updates))
        rendered_limits = gpu_limits(parsed_power(read_power_parser(override=rendered)))
        changed_gpu = {name for name in PROFILES if original_limits[name] != rendered_limits[name]}
        validate_gpu_ranges(rendered_limits, edited_gpu | changed_gpu)
        call("write_config", name="power", text=rendered)
        return parse_power()


def save_power_profile(profile_id, profile):
    if profile_id not in PROFILES or not isinstance(profile, dict):
        raise ValueError("invalid power profile")
    return patch_power_config([
        {"path": ["profiles", profile_id, key], "value": value}
        for key, value in profile.items()
    ])
