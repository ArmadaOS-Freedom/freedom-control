"""Hardware boundaries for the Freedom touch controller.

This module stays importable without python-evdev or PyGObject.  ``evdev`` is
imported only by :func:`create_source` and ``gi`` only when the real
InputPlumber bridge is used.  Tests and the pure engine can therefore run on
any machine.
"""

import math
import re
import threading
import xml.etree.ElementTree as _ElementTree
from pathlib import Path

# Mirrors runtime_policy.COMPOSITE_IFACE.  Kept local so importing this module
# does not depend on how the plugin package root is placed on sys.path.
COMPOSITE_IFACE = "org.shadowblip.Input.CompositeDevice"

# Linux input constants.  Keeping the used values local avoids importing
# python-evdev at module import time.
EV_KEY = 1
EV_ABS = 3

ABS_X = 0
ABS_Y = 1
ABS_Z = 2
ABS_RX = 3
ABS_RY = 4
ABS_RZ = 5
ABS_HAT0X = 16
ABS_HAT0Y = 17

BTN_SOUTH = 304
BTN_EAST = 305
BTN_NORTH = 307
BTN_WEST = 308
BTN_TL = 310
BTN_TR = 311
BTN_SELECT = 314
BTN_START = 315
BTN_MODE = 316
BTN_THUMBL = 317
BTN_THUMBR = 318

SOURCE_NAME = "Freedom Touch Controller Source"
SOURCE_BUS_USB = 3
SOURCE_VENDOR = 0x0000
SOURCE_PRODUCT = 0x4654
SOURCE_VERSION = 1

QAM_CHORD = "Gamepad:Button:QuickAccess"
GUIDE_CHORD = "Gamepad:Button:Guide"

PAD_MOTION_CAPS = {
    "left": "Touchpad:LeftPad:Motion",
    "right": "Touchpad:RightPad:Motion",
}
PAD_PRESS_CHORDS = {
    "left": "Touchpad:LeftPad:Button:Press",
    "right": "Touchpad:RightPad:Button:Press",
}

# ABXY follow the physical layout, not the Deck label order.  The evdev codes
# name positions (BTN_SOUTH/EAST/NORTH/WEST), and InputPlumber maps them one
# to one (evdev.rs: BTN_NORTH => North, BTN_WEST => West).  On the default
# layout X sits on the west and Y on the north, so X is 308 and Y is 307.
_BUTTON_CODES = {
    "a": BTN_SOUTH,
    "b": BTN_EAST,
    "x": BTN_WEST,
    "y": BTN_NORTH,
    "lb": BTN_TL,
    "rb": BTN_TR,
    "back": BTN_SELECT,
    "start": BTN_START,
    "guide": BTN_MODE,
    "l3": BTN_THUMBL,
    "r3": BTN_THUMBR,
}
_TRIGGER_AXES = {"lt": ABS_Z, "rt": ABS_RZ}
_STICK_AXES = {"lx": ABS_X, "ly": ABS_Y, "rx": ABS_RX, "ry": ABS_RY}
_DPAD_AXES = {"dx": ABS_HAT0X, "dy": ABS_HAT0Y}

_STICK_MAX = 32767
_BLUETOOTH_HID_ADDRESS = re.compile(
    rb"^HID_UNIQ=(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$", re.I | re.M
)


def physical_gamepad_connected(sys_root=Path("/sys"), udev_data=Path("/run/udev/data")):
    """Check for a physical joystick using sysfs and udev's input classification."""

    virtual_root = sys_root / "devices/virtual"
    for event in (sys_root / "class/input").glob("event*"):
        try:
            device = event.resolve(strict=True)
            if device.is_relative_to(virtual_root):
                # BlueZ creates UHID nodes for real Bluetooth controllers.
                # Require their Bluetooth bus ID and remote address so Steam
                # Input, InputPlumber targets and our own uinput source are ignored.
                parts = device.relative_to(virtual_root).parts
                if (
                    len(parts) < 3
                    or parts[:2] != ("misc", "uhid")
                    or not parts[2].startswith("0005:")
                ):
                    continue
                hid_uevent = virtual_root.joinpath(*parts[:3], "uevent")
                if not _BLUETOOTH_HID_ADDRESS.search(hid_uevent.read_bytes()):
                    continue

            devnum = (device / "dev").read_text(encoding="ascii").strip()
            properties = (udev_data / ("c" + devnum)).read_bytes().splitlines()
            if b"E:ID_INPUT_JOYSTICK=1" in properties:
                return True
        except OSError:
            # Sysfs and the udev database can change during a scan.
            continue
    return False


def _clamp(value, low, high):
    return min(high, max(low, value))


def _float(value, default=None):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(number):
        return default
    return number


class InputSink:
    """Translate engine output tuples into uinput and InputPlumber calls.

    ``device`` exposes ``write(type, code, value)``, ``syn()`` and ``close()``.
    ``bridge`` exposes ``send_touch``, ``send_event`` and ``send_chord``.  The
    two objects are intentionally injected so this class can be tested with
    plain fakes.
    """

    def __init__(self, device, bridge):
        self.device = device
        self.bridge = bridge
        self._buttons = set()
        self._axes = {}
        self._pads = {}
        # False once a write reached the device but its frame report has not;
        # the kernel only applies written values when a SYN follows.
        self._synced = True

    def emit(self, events):
        """Apply one engine frame and emit SYN-separated uinput batches.

        Buttons, the trigger axes that mirror them, and the ABS_HAT0X/Y
        D-pad switches are digital and keep their input order.  When a code
        reverses inside one frame, the earlier value is committed under its
        own SYN before the later value is recorded, so a rapid
        press/release/press or release/press sequence cannot collapse into
        one final state.  Duplicates of the still-current value are skipped.
        Only the analog stick axes are coalesced by ``(event_type, code)``
        to their final value for the whole frame.  Independent codes may
        share one SYN.

        A native chord that the bridge rejects with an explicit ``False``
        raises ``RuntimeError``; a raised bridge exception propagates
        unchanged.  Both reach the runtime's device-recovery path.  Nothing
        here sends a synthetic release, because the chord owns its own.
        """

        entries = []
        for event in events or ():
            try:
                kind = event[0]
            except (TypeError, IndexError):
                continue

            if kind == "button":
                if len(event) < 3:
                    continue
                self._button_event(event[1], bool(event[2]), entries)
            elif kind == "axis":
                if len(event) < 3:
                    continue
                self._axis_event(event[1], event[2], entries)
            elif kind == "pad":
                if len(event) < 3:
                    continue
                self._pad_event(event[1], event[2])
            elif kind == "pad_press":
                if len(event) < 3 or not event[2]:
                    # The native chord owns its release; never send a second
                    # "release" event.
                    continue
                chord = PAD_PRESS_CHORDS.get(event[1])
                if chord is not None:
                    self._send_chord([chord])

        digital = []
        seen = {}
        analog = {}
        for key, value, is_digital in entries:
            if not is_digital:
                analog[key] = value
                continue
            if key in seen and seen[key] != value:
                # Commit the previous state of this code now, so the
                # following opposite value gets its own SYN at frame end.
                if digital:
                    self._flush(dict(digital))
                digital = []
                seen = {}
            digital.append((key, value))
            seen[key] = value

        pending = dict(digital)
        pending.update(analog)
        if pending:
            self._flush(pending)
        # A frame whose SYN never reached the kernel still owes one, even
        # when this frame carries no new value at all.
        self._sync_if_needed()

    def _button_event(self, output, pressed, entries):
        if output == "qam":
            if pressed:
                self._send_chord([QAM_CHORD])
            return

        trigger = _TRIGGER_AXES.get(output)
        if trigger is not None:
            entries.append(((EV_ABS, trigger), 255 if pressed else 0, True))
            return

        code = _BUTTON_CODES.get(output)
        if code is not None:
            entries.append(((EV_KEY, code), 1 if pressed else 0, True))

    def _axis_event(self, name, value, entries):
        number = _float(value)
        if number is None:
            return
        code = _STICK_AXES.get(name)
        if code is not None:
            scaled = int(round(_clamp(number, -1.0, 1.0) * _STICK_MAX))
            entries.append(((EV_ABS, code), scaled, False))
            return
        code = _DPAD_AXES.get(name)
        if code is None:
            return
        scaled = int(round(_clamp(number, -1.0, 1.0)))
        entries.append(((EV_ABS, code), scaled, True))

    def _pad_event(self, side, payload):
        cap = PAD_MOTION_CAPS.get(side)
        if cap is None or not isinstance(payload, dict):
            return

        touching = bool(payload.get("touching", False))
        pressure = _float(payload.get("pressure", 0.0))
        x = _float(payload.get("x"))
        y = _float(payload.get("y"))
        if pressure is None or x is None or y is None:
            return
        pressure = _clamp(pressure, 0.0, 1.0)
        x = _clamp(x, 0.0, 1.0)
        y = _clamp(y, 0.0, 1.0)

        if touching:
            self._pads[side] = (x, y)
        self._send_touch(cap, touching, pressure, x, y)
        if not touching:
            # Only forget the contact once the bridge accepted the release;
            # a failed release stays recorded so neutralize() can retry it.
            self._pads.pop(side, None)

    def _send_touch(self, cap, touching, pressure, x, y):
        """Send one contact and treat an explicit ``False`` reply as failure.

        ``None`` keeps the older test-double contract and counts as success.
        A raised exception propagates unchanged.  Either way the runtime sees
        a failure and takes its existing device-recovery path.
        """

        if self.bridge.send_touch(cap, 0, touching, pressure, x, y) is False:
            raise RuntimeError("touch send failed for %s" % (cap,))

    def _send_chord(self, caps):
        """Send one native chord and treat an explicit ``False`` as failure.

        ``None`` keeps the older test-double contract and counts as success;
        a raised exception propagates unchanged.  A failed chord is only
        reported, never "released": the bridge owns the whole chord, so a
        second event here could leave the composite half-pressed.
        """

        if self.bridge.send_chord(list(caps)) is False:
            raise RuntimeError("chord send failed for %s" % (caps[0],))

    def _flush(self, pending):
        changed = False
        for (event_type, code), value in pending.items():
            if event_type == EV_KEY:
                current = 1 if code in self._buttons else 0
            else:
                current = self._axes.get(code, 0)
            if current == value:
                continue

            self.device.write(event_type, code, value)
            # The kernel holds this value now: even if a later write in the
            # same batch fails, its frame report is still owed.
            self._synced = False
            changed = True
            if event_type == EV_KEY:
                if value:
                    self._buttons.add(code)
                else:
                    self._buttons.discard(code)
            elif value:
                self._axes[code] = value
            else:
                self._axes.pop(code, None)

        if changed:
            self.device.syn()
            self._synced = True

    def _sync_if_needed(self):
        """Report writes the kernel never acknowledged with exactly one SYN."""

        if self._synced:
            return
        self.device.syn()
        self._synced = True

    def neutralize(self):
        """Release every held control and return to a neutral state.

        The method is idempotent: once state is clear it performs no writes,
        bridge calls, or SYN.  A contact is only forgotten after the bridge
        accepted its release, so a failed release is retried by the next
        call.  Buttons and axes are released even when a pad release fails;
        the pad failure is reported afterwards, as ``RuntimeError`` for an
        explicit ``False`` or unchanged for a raised bridge exception, so the
        runtime can recover.

        A release whose SYN was lost is finished here as well: the caches are
        already neutral, so without this the kernel would keep the last
        reported state and the controls would appear stuck.
        """

        failure = None
        for side in ("left", "right"):
            position = self._pads.get(side)
            if position is None:
                continue
            try:
                self._send_touch(
                    PAD_MOTION_CAPS[side],
                    False,
                    0.0,
                    position[0],
                    position[1],
                )
            except Exception as exc:
                if failure is None:
                    failure = exc
            else:
                self._pads.pop(side, None)

        pending = {}
        for code in sorted(self._buttons):
            pending[(EV_KEY, code)] = 0
        for code in sorted(self._axes):
            pending[(EV_ABS, code)] = 0

        if pending:
            self._flush(pending)
        self._buttons.clear()
        self._axes.clear()
        self._sync_if_needed()

        if failure is not None:
            # An explicit False already surfaced as RuntimeError; a bridge
            # exception is re-raised unchanged.  Either one reaches the
            # runtime's existing device-recovery path.
            raise failure

    def close(self):
        try:
            self.neutralize()
        finally:
            self.device.close()


def create_source(*, enable_rumble=False):
    """Create the dedicated uinput gamepad and return ``(ui, device_path)``.

    The path comes from ``ui.device.path`` and is never guessed.  Imports are
    local so this module stays hardware-free.  If the event node cannot be
    resolved, the just-created uinput is closed before the original exception
    propagates so failed attempts do not leak virtual devices.
    """

    import evdev
    from evdev import AbsInfo, UInput

    ecodes = evdev.ecodes

    def axis_range(low, high):
        return AbsInfo(
            value=0, min=low, max=high, fuzz=0, flat=0, resolution=0
        )

    capabilities = {
        ecodes.EV_KEY: [
            ecodes.BTN_SOUTH,
            ecodes.BTN_EAST,
            ecodes.BTN_NORTH,
            ecodes.BTN_WEST,
            ecodes.BTN_TL,
            ecodes.BTN_TR,
            ecodes.BTN_SELECT,
            ecodes.BTN_START,
            ecodes.BTN_MODE,
            ecodes.BTN_THUMBL,
            ecodes.BTN_THUMBR,
        ],
        ecodes.EV_ABS: [
            (ecodes.ABS_X, axis_range(-_STICK_MAX, _STICK_MAX)),
            (ecodes.ABS_Y, axis_range(-_STICK_MAX, _STICK_MAX)),
            (ecodes.ABS_RX, axis_range(-_STICK_MAX, _STICK_MAX)),
            (ecodes.ABS_RY, axis_range(-_STICK_MAX, _STICK_MAX)),
            (ecodes.ABS_Z, axis_range(0, 255)),
            (ecodes.ABS_RZ, axis_range(0, 255)),
            (ecodes.ABS_HAT0X, axis_range(-1, 1)),
            (ecodes.ABS_HAT0Y, axis_range(-1, 1)),
        ],
    }

    options = {}
    if enable_rumble:
        from .game_rumble import MAX_EFFECTS

        capabilities[ecodes.EV_FF] = [ecodes.FF_RUMBLE]
        options["max_effects"] = MAX_EFFECTS

    ui = UInput(
        capabilities,
        name=SOURCE_NAME,
        bustype=SOURCE_BUS_USB,
        vendor=SOURCE_VENDOR,
        product=SOURCE_PRODUCT,
        version=SOURCE_VERSION,
        **options,
    )
    try:
        device = ui.device
        if device is None:
            raise RuntimeError(
                "source event node unavailable: uinput device was not created"
            )
        return ui, device.path
    except Exception:
        try:
            ui.close()
        except Exception:
            pass
        raise


class InputPlumberBridge:
    """Minimal synchronous client for our own InputPlumber composite.

    ``bus`` may be injected for tests.  Real use discovers the composite that
    InputPlumber created for our exact source path; there is deliberately no
    fallback to the first target or to composite creation.

    A discovery round may be split off into a detached probe with
    :meth:`make_probe`, so a slow system bus cannot stall the caller: only the
    probe runs the queries, and :meth:`adopt_probe` copies its verdict onto
    this live object from the caller's own thread.  Send paths are never
    touched by a probe, and only a probe carries a cancellable.
    """

    SERVICE = "org.shadowblip.InputPlumber"
    ROOT_PATH = "/org/shadowblip/InputPlumber"
    OBJECT_MANAGER_IFACE = "org.freedesktop.DBus.ObjectManager"
    PROPERTIES_IFACE = "org.freedesktop.DBus.Properties"
    TARGET_IFACE = "org.shadowblip.Input.Target"
    TARGET_DEVICE_TYPE = "deck-uhid"
    MAX_TIMEOUT_MS = 1000

    def __init__(self, bus=None, timeout_ms=MAX_TIMEOUT_MS):
        try:
            timeout = int(timeout_ms)
        except (TypeError, ValueError):
            timeout = self.MAX_TIMEOUT_MS
        if timeout <= 0 or timeout > self.MAX_TIMEOUT_MS:
            timeout = self.MAX_TIMEOUT_MS

        self._bus = bus
        self._timeout = timeout
        self._own_path = None
        # Only a probe may cancel its own D-Bus calls; the live object keeps
        # sending with no cancellable at all.
        self._probe = False
        self._cancellable = None
        self._cancelled = False
        self._cancel_lock = threading.Lock()

    @property
    def own_path(self):
        return self._own_path

    def make_probe(self):
        """Return a detached bridge for one background discovery round.

        The probe is an ordinary bridge object, so it reuses :meth:`discover`
        and its exact source matching unchanged.  Nothing it does reaches this
        live object, whose ``own_path`` is only replaced by
        :meth:`adopt_probe`.  An already connected bus is shared; otherwise
        the probe connects on its first call, inside its own thread and with
        its own cancellable, so the caller never blocks on ``bus_get_sync``
        and a cancelled round can still end that connect.
        """

        probe = InputPlumberBridge(bus=self._bus, timeout_ms=self._timeout)
        probe._probe = True
        return probe

    def cancel(self):
        """Cancel this probe's own D-Bus calls, if any are in flight.

        A live bridge ignores this: it never creates a cancellable, so its
        sends and the shared connection stay untouched.
        """

        with self._cancel_lock:
            self._cancelled = True
            if self._cancellable is not None:
                self._cancellable.cancel()

    def adopt_probe(self, probe):
        """Take a finished probe's verdict, or clear identity without one."""

        self._own_path = getattr(probe, "own_path", None)
        bus = getattr(probe, "_bus", None)
        if self._bus is None and bus is not None:
            # Reuse the connection the probe already made rather than
            # connecting again on the input thread.
            self._bus = bus

    def _probe_cancellable(self):
        if not self._probe:
            return None
        with self._cancel_lock:
            if self._cancellable is None:
                Gio, _ = self._gio()
                self._cancellable = Gio.Cancellable()
                if self._cancelled:
                    self._cancellable.cancel()
            return self._cancellable

    @staticmethod
    def _gio():
        # Lazy so importing this module never requires PyGObject.
        from gi.repository import Gio, GLib

        return Gio, GLib

    def _bus_handle(self):
        if self._bus is None:
            Gio, _ = self._gio()
            # A probe's first connection carries the probe's own cancellable,
            # so abandoning the round can end the connect as well.  The live
            # object passes None and never closes the shared connection.
            self._bus = Gio.bus_get_sync(
                Gio.BusType.SYSTEM, self._probe_cancellable()
            )
        return self._bus

    def discover(self, source_path):
        """Find and validate our composite.  Return ``(ok, detail)``.

        On any failure the cached own path is cleared, so later sends cannot
        hit a stale or unrelated composite.  A probe passes its own
        cancellable here; the live object never does.
        """

        self._own_path = None
        if not isinstance(source_path, str) or not source_path:
            return False, "source path must be a non-empty string"

        Gio, GLib = self._gio()
        try:
            cancel = self._probe_cancellable()
            reply = self._bus_handle().call_sync(
                self.SERVICE,
                self.ROOT_PATH,
                self.OBJECT_MANAGER_IFACE,
                "GetManagedObjects",
                None,
                GLib.VariantType.new("(a{oa{sa{sv}}})"),
                Gio.DBusCallFlags.NONE,
                self._timeout,
                cancel,
            )
            objects = reply.unpack()[0]
        except (GLib.Error, AttributeError, IndexError, TypeError) as exc:
            return False, "GetManagedObjects failed: %s" % (exc,)

        try:
            from .runtime_policy import choose_composite
        except ImportError as exc:
            return False, "composite selector unavailable: %s" % (exc,)

        path = choose_composite(objects, source_path)
        if path is None:
            return False, "no unique composite for %s" % (source_path,)

        interfaces = objects.get(path, {})
        if not isinstance(interfaces, dict):
            return False, "composite properties unavailable"
        composite = interfaces.get(COMPOSITE_IFACE)
        if not isinstance(composite, dict):
            return False, "composite interface unavailable"

        targets = composite.get("TargetDevices")
        if not isinstance(targets, (list, tuple)) or not targets:
            return False, "composite has no target devices"
        if not self._has_target_type(targets, cancel):
            return False, "composite has no %s target" % (
                self.TARGET_DEVICE_TYPE,
            )

        xml = self._introspect(path, cancel)
        if not _has_method(xml, "SendTouchEvent"):
            return False, "composite lacks SendTouchEvent"

        self._own_path = path
        return True, ""

    def _has_target_type(self, targets, cancellable=None):
        for target in targets:
            if not isinstance(target, str):
                continue
            value = self._get_property(
                target, self.TARGET_IFACE, "DeviceType", cancellable
            )
            if value == self.TARGET_DEVICE_TYPE:
                return True
        return False

    def _get_property(self, path, interface, name, cancellable=None):
        Gio, GLib = self._gio()
        try:
            reply = self._bus_handle().call_sync(
                self.SERVICE,
                path,
                self.PROPERTIES_IFACE,
                "Get",
                GLib.Variant("(ss)", (interface, name)),
                GLib.VariantType.new("(v)"),
                Gio.DBusCallFlags.NONE,
                self._timeout,
                cancellable,
            )
            return reply.unpack()[0]
        except (GLib.Error, AttributeError, IndexError, TypeError):
            return None

    def _introspect(self, path, cancellable=None):
        Gio, GLib = self._gio()
        try:
            reply = self._bus_handle().call_sync(
                self.SERVICE,
                path,
                "org.freedesktop.DBus.Introspectable",
                "Introspect",
                None,
                GLib.VariantType.new("(s)"),
                Gio.DBusCallFlags.NONE,
                self._timeout,
                cancellable,
            )
            return reply.unpack()[0]
        except (GLib.Error, AttributeError, IndexError, TypeError):
            return None

    def send_touch(self, cap, index, touching, pressure, x, y):
        if self._own_path is None:
            return False
        _, GLib = self._gio()
        parameters = GLib.Variant(
            "(subddd)",
            (
                str(cap),
                int(index),
                bool(touching),
                float(pressure),
                float(x),
                float(y),
            ),
        )
        return self._call("SendTouchEvent", parameters)

    def send_event(self, cap, pressed):
        if self._own_path is None:
            return False
        _, GLib = self._gio()
        parameters = GLib.Variant(
            "(sv)", (str(cap), GLib.Variant("b", bool(pressed)))
        )
        return self._call("SendEvent", parameters)

    def send_chord(self, caps):
        if self._own_path is None:
            return False
        _, GLib = self._gio()
        parameters = GLib.Variant("(as)", ([str(cap) for cap in caps],))
        return self._call("SendButtonChord", parameters)

    def _call(self, method, parameters):
        path = self._own_path
        if path is None:
            return False

        Gio, GLib = self._gio()
        try:
            self._bus_handle().call_sync(
                self.SERVICE,
                path,
                COMPOSITE_IFACE,
                method,
                parameters,
                None,
                Gio.DBusCallFlags.NONE,
                self._timeout,
                None,
            )
            return True
        except (GLib.Error, AttributeError, TypeError):
            return False


def _has_method(xml, name):
    """Return True when introspection XML exposes *name* on the composite."""

    if not isinstance(xml, str):
        return False
    try:
        root = _ElementTree.fromstring(xml)
    except _ElementTree.ParseError:
        return False

    for interface in root.findall("interface"):
        if interface.get("name") != COMPOSITE_IFACE:
            continue
        for method in interface.findall("method"):
            if method.get("name") == name:
                return True
    return False
