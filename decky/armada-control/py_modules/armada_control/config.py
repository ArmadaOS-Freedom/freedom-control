from .power import factory_power_defaults, parse_power
from .rgb import rgb_supported
from .steam import installed_games
from .system import (
    bottom_screen_brightness,
    bottom_screen_active,
    bottom_screen_enabled,
    device_env,
    fan_supported,
    freq_limits,
    mtp_enabled,
    os_version,
    perf_info,
    desktop_mode,
    desktop_mode_info,
    desktop_modes,
    sleep_modes,
    ssh_enabled,
    swipe_gestures_enabled,
    swipe_gestures_in_game_enabled,
    usb_network_state,
)
from .tweaks import (
    fex_profile_labels,
    load_env_presets,
    load_fex_contract,
    load_tweak_defaults,
    load_tweaks,
    turnip_drivers,
)


def build_initial_config(env=None, include_games=False, legacy=False):
    env = device_env() if env is None else env
    result = {
        "tweaks": load_tweaks(),
        "installedGames": installed_games() if include_games else [],
        "fexProfiles": fex_profile_labels(load_fex_contract()),
        "turnipDrivers": turnip_drivers(),
        "envPresets": load_env_presets(),
        "perf": perf_info(),
        "cpuDeviceClass": env.get("ARMADA_SOC_CLASS", ""),
        "deviceId": env.get("ARMADA_DEVICE_ID", ""),
        "rgbSupported": rgb_supported(),
        "protonDefaults": [
            default.strip()
            for default in env.get("ARMADA_PROTON_DEFAULTS", "").split(":")
            if default.strip()
        ],
    }
    if not legacy:
        result["tweaksDefaults"] = load_tweak_defaults()
        result["fanSupported"] = fan_supported()
    return result


def build_profiles_config(power=None, env=None):
    return {
        "power": parse_power() if power is None else power,
        "powerDefaults": factory_power_defaults(),
        "freqLimits": freq_limits(env),
    }


def build_device_config(power=None):
    power = parse_power() if power is None else power
    return {
        "chargingFanPwm": int(power["fan"].get("charging_pwm", 0)),
        "fanSupported": fan_supported(),
    }


def build_experimental_config(env=None):
    env = device_env() if env is None else env
    secondary_brightness = bottom_screen_brightness()
    usb_network = usb_network_state()
    desktop = desktop_mode_info()
    return {
        "bottomScreenSupported": bool(
            env.get("ARMADA_SECONDARY_CONNECTOR") and env.get("ARMADA_SECONDARY_TOUCHSCREEN")
        ),
        "bottomScreenEnabled": bottom_screen_enabled(),
        "bottomScreenBrightnessSupported": secondary_brightness is not None,
        "bottomScreenActive": bottom_screen_active(),
        "bottomScreenBrightness": secondary_brightness or 0,
        "swipeGesturesEnabled": swipe_gestures_enabled(),
        "swipeGesturesInGameEnabled": swipe_gestures_in_game_enabled(),
        "mtpEnabled": mtp_enabled(),
        "usbNetworkEnabled": usb_network["enabled"],
        "usbNetworkSupported": usb_network["supported"],
        "usbNetworkPaused": usb_network.get("paused", False),
        "desktopMode": desktop_mode(desktop),
        "desktopModes": desktop_modes(desktop),
        "sleepMode": env.get("ARMADA_SUSPEND_MODE", "s2idle"),
        "sleepModes": sleep_modes(),
    }


def build_about_config():
    return {"osVersion": os_version(), "sshEnabled": ssh_enabled()}


def build_config(include_games=True):
    env = device_env()
    power = parse_power()
    return {
        **build_initial_config(env, include_games, legacy=True),
        **build_profiles_config(power, env),
        **build_device_config(power),
        **build_experimental_config(env),
        **build_about_config(),
    }
