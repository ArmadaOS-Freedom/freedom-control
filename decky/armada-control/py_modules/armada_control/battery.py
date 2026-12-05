"""Charge-window capability probe.

Bypass charging needs two things: an EC that actually honours the charge window
and a model we have checked.  Some handhelds expose the sysfs nodes but ignore
writes, so presence alone is not proof, hence the explicit model list.  A device
config may override the list with ARMADA_BYPASS_CHARGE=1/0.
"""

from pathlib import Path

BATTERY = Path("/sys/class/power_supply/battery")
CHARGE_END = BATTERY / "charge_control_end_threshold"
CHARGE_START = BATTERY / "charge_control_start_threshold"

# Charge window applied while bypass charging is active and a game is running.
BYPASS_WINDOW = (80, 70)
# Charge window restored when bypass charging is released.
FULL_WINDOW = (100, 95)

# Models whose EC honours the charge window.  Add a device id here once the
# window has been checked on that machine, or set ARMADA_BYPASS_CHARGE=1 in its
# device config to enable it without a code change.
SUPPORTED_DEVICES = frozenset({
    "lenovo-tb322fc",
    "lenovo-tb323fu",
})
TRUE_VALUES = ("1", "true", "yes", "on")
FALSE_VALUES = ("0", "false", "no", "off")


def device_id(env=None):
    if env is not None:
        return str(env.get("ARMADA_DEVICE_ID", "")).strip().lower()
    from .system import device_env

    return str(device_env().get("ARMADA_DEVICE_ID", "")).strip().lower()


def supported(device=None, env=None):
    if not CHARGE_END.exists() or not CHARGE_START.exists():
        return False
    override = "" if env is None else str(env.get("ARMADA_BYPASS_CHARGE", "")).strip().lower()
    if override in FALSE_VALUES:
        return False
    if override in TRUE_VALUES:
        return True
    return (device or device_id(env)) in SUPPORTED_DEVICES


def read_window():
    """Current (end, start) charge window, or None when unavailable."""
    try:
        return (int(CHARGE_END.read_text()), int(CHARGE_START.read_text()))
    except (OSError, ValueError):
        return None
