"""Forward the Elden touch gamepad's evdev output to its two actuators."""

from errno import EINVAL
import os
import selectors
import socket
import threading
import time

from evdev import InputDevice, ecodes, ff, list_devices
from evdev.uinput import UInputError

from .haptics import DEVICE_NAME, ELDEN_SIDE_ADDRESSES, motor_side


MAX_EFFECTS = 8
MAX_DURATION_MS = 5000


class GameRumble:
    """Handle uinput FF requests independently of touch and D-Bus calls."""

    def __init__(self, ui, log):
        self.ui = ui
        self.log = log
        self.requested_strength = 0
        self.strength = 0
        self.stopping = False
        self.effects = {}
        self.devices = {}
        self.uploaded = {}
        self.next_discovery = 0.0
        self.reader, self.writer = socket.socketpair()
        self.writer.setblocking(False)
        self.thread = threading.Thread(target=self._run, name="freedom-game-rumble")
        try:
            self.thread.start()
        except Exception:
            self.reader.close()
            self.writer.close()
            raise

    def set_strength(self, percent):
        if self.requested_strength != percent:
            self.requested_strength = percent
            self._wake()

    def close(self):
        self.stopping = True
        self._wake()
        self.thread.join()
        self.reader.close()
        self.writer.close()

    def _wake(self):
        try:
            self.writer.send(b"\0")
        except BlockingIOError:
            pass  # A pending notification already wakes the worker.

    def _run(self):
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(self.reader, selectors.EVENT_READ)
                selector.register(self.ui.fd, selectors.EVENT_READ)
                while not self.stopping:
                    ready = {key.fileobj for key, _ in selector.select()}
                    if self.reader in ready:
                        self.reader.recv(4096)
                        strength = self.requested_strength
                        if strength != self.strength:
                            self._close_devices()
                            self.strength = strength
                    if not self.stopping and self.ui.fd in ready:
                        self._read_events()
        except OSError as exc:
            self.log(f"game rumble input closed: {exc}")
        finally:
            self._close_devices()

    def _read_events(self):
        try:
            for event in self.ui.read():
                try:
                    if event.type == ecodes.EV_UINPUT:
                        if event.code == ecodes.UI_FF_UPLOAD:
                            self._upload(event.value)
                        elif event.code == ecodes.UI_FF_ERASE:
                            self._erase(event.value)
                    elif event.type == ecodes.EV_FF and event.code in self.effects:
                        self._play(event.code, event.value)
                except UInputError as exc:
                    self.log(f"game rumble request failed: {exc}")
        except BlockingIOError:
            pass

    def _upload(self, request):
        upload = self.ui.begin_upload(request)
        try:
            effect = upload.effect
            effect_id = effect.id
            if effect.type != ecodes.FF_RUMBLE or not 0 <= effect_id < MAX_EFFECTS:
                upload.retval = -EINVAL
                return

            replay = effect.ff_replay
            delay = min(replay.delay, MAX_DURATION_MS - 1)
            length = min(replay.length or MAX_DURATION_MS, MAX_DURATION_MS - delay)
            rumble = effect.u.ff_rumble_effect
            previous = self.effects.get(effect_id)
            settings = (rumble.strong_magnitude, rumble.weak_magnitude, delay, length)
            self.effects[effect_id] = settings
            if previous != settings:
                for side in tuple(self.devices):
                    if (effect_id, side) in self.uploaded:
                        self._sync_motor(effect_id, side)
            upload.retval = 0
        finally:
            self.ui.end_upload(upload)

    def _erase(self, request):
        erase = self.ui.begin_erase(request)
        try:
            self.effects.pop(erase.effect_id, None)
            for side, device in tuple(self.devices.items()):
                cached = self.uploaded.pop((erase.effect_id, side), None)
                if cached is not None:
                    try:
                        device.erase_effect(cached[0])
                    except OSError:
                        self._drop_motor(side)
            erase.retval = 0
        finally:
            self.ui.end_erase(erase)

    def _play(self, effect_id, value):
        if value > 0 and self.strength:
            self._discover()
        strong, weak, delay, length = self.effects[effect_id]
        count = min(max(value, 0), MAX_DURATION_MS // (delay + length))
        for side, magnitude in (("left", strong), ("right", weak)):
            if side not in self.devices:
                continue
            if count and magnitude and self.strength:
                effect = self._sync_motor(effect_id, side)
                if effect is None:
                    continue
            else:
                cached = self.uploaded.get((effect_id, side))
                if cached is None:
                    continue
                effect, _ = cached
            try:
                self.devices[side].write(ecodes.EV_FF, effect, count if magnitude else 0)
            except OSError:
                self._drop_motor(side)

    def _sync_motor(self, effect_id, side):
        strong, weak, delay, length = self.effects[effect_id]
        magnitude = (strong if side == "left" else weak) * self.strength // 100
        key = (effect_id, side)
        motor_id, cached = self.uploaded.get(key, (-1, None))
        settings = (magnitude, delay, length)
        if settings != cached:
            effect = ff.Effect(
                ecodes.FF_RUMBLE,
                motor_id,
                0,
                ff.Trigger(0, 0),
                ff.Replay(length, delay),
                ff.EffectType(ff_rumble_effect=ff.Rumble(magnitude, 0)),
            )
            try:
                motor_id = self.devices[side].upload_effect(effect)
            except OSError:
                self._drop_motor(side)
                return None
            self.uploaded[key] = (motor_id, settings)
        return motor_id

    def _discover(self):
        if len(self.devices) == len(ELDEN_SIDE_ADDRESSES) or time.monotonic() < self.next_discovery:
            return
        self.next_discovery = time.monotonic() + 1.0
        for path in list_devices():
            side = motor_side(path, os.path.realpath, ELDEN_SIDE_ADDRESSES)
            if side is None or side in self.devices:
                continue
            try:
                device = InputDevice(path)
            except OSError:
                continue
            try:
                if device.name == DEVICE_NAME and ecodes.FF_RUMBLE in device.capabilities().get(ecodes.EV_FF, ()):
                    self.devices[side] = device
            except OSError:
                pass
            finally:
                if side not in self.devices:
                    device.close()

    def _drop_motor(self, side):
        device = self.devices.pop(side)
        for key in tuple(self.uploaded):
            if key[1] == side:
                del self.uploaded[key]
        # Closing the evdev fd erases this client's effects, including active ones.
        device.close()

    def _close_devices(self):
        for side in tuple(self.devices):
            self._drop_motor(side)
        self.next_discovery = 0.0
