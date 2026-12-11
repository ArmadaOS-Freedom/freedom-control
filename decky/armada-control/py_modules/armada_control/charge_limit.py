"""Use the Lenovo charge protection switch without changing its thresholds."""

import json
import os
import tempfile
from pathlib import Path
from threading import Lock


class ChargeLimit:
    def __init__(self, battery=Path("/sys/class/power_supply/battery")):
        self._switch = battery / "charge_control_en"
        self._lock = Lock()

    @staticmethod
    def _settings_path():
        directory = os.environ.get("DECKY_PLUGIN_SETTINGS_DIR")
        return Path(directory) / "charge-limit.json" if directory else None

    def _enabled(self):
        value = self._switch.read_text().strip()
        if value not in ("0", "1"):
            raise RuntimeError("Invalid Lenovo charge protection state")
        return value == "1"

    def _apply(self, enabled):
        if self._enabled() != enabled:
            self._switch.write_text(f"{int(enabled)}\n")
            if self._enabled() != enabled:
                raise RuntimeError("Battery firmware did not accept the charge protection setting")

    def get_state(self):
        with self._lock:
            if not self._switch.exists():
                return None
            return {"enabled": self._enabled()}

    def set_state(self, enabled):
        if type(enabled) is not bool:
            raise ValueError("Invalid charge protection preference")
        with self._lock:
            if not self._switch.exists():
                raise RuntimeError("Lenovo charge protection is unavailable on this kernel")
            path = self._settings_path()
            if path is None:
                raise RuntimeError("Decky settings directory is unavailable")
            previous = self._enabled()
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, name = tempfile.mkstemp(dir=path.parent, prefix=".charge-limit-")
            pending = Path(name)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as file:
                    json.dump({"enabled": enabled}, file)
                    file.flush()
                    os.fsync(file.fileno())
                self._apply(enabled)
                try:
                    pending.replace(path)
                except OSError:
                    self._apply(previous)
                    raise
            finally:
                pending.unlink(missing_ok=True)
            return {"enabled": enabled}

    def sync(self):
        with self._lock:
            path = self._settings_path()
            if not self._switch.exists() or path is None:
                return
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
            except (FileNotFoundError, ValueError):
                return
            # Older settings may also have a slider value. Only restore the switch.
            if isinstance(saved, dict) and type(saved.get("enabled")) is bool:
                self._apply(saved["enabled"])
