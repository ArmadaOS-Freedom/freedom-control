from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

STEAM_ROOT = Path("/var/home/armada/.local/share/Steam")
STEAM_APPS_DIR = STEAM_ROOT / "steamapps"
CONFIG_VDF = STEAM_ROOT / "config/config.vdf"


def _read_cstring(data, offset):
    end = data.index(b"\0", offset)
    return data[offset:end].decode("utf-8", errors="replace"), end + 1


def _read_binary_vdf_object(data, offset=0):
    values = {}
    while offset < len(data):
        value_type = data[offset]
        offset += 1
        if value_type == 8:
            return values, offset
        key, offset = _read_cstring(data, offset)
        if value_type == 0:
            value, offset = _read_binary_vdf_object(data, offset)
        elif value_type == 1:
            value, offset = _read_cstring(data, offset)
        elif value_type == 2:
            if offset + 4 > len(data):
                raise ValueError("truncated binary VDF integer")
            value = int.from_bytes(data[offset:offset + 4], "little")
            offset += 4
        else:
            raise ValueError(f"unsupported binary VDF type {value_type}")
        values[key] = value
    return values, offset


def _shortcut_games():
    games = []
    for shortcuts_file in sorted((STEAM_ROOT / "userdata").glob("*/config/shortcuts.vdf")):
        try:
            root, _ = _read_binary_vdf_object(shortcuts_file.read_bytes())
        except (OSError, ValueError):
            continue
        shortcuts = root.get("shortcuts", {})
        if not isinstance(shortcuts, dict):
            continue
        for shortcut in shortcuts.values():
            if not isinstance(shortcut, dict):
                continue
            appid = None
            name = None
            for key, value in shortcut.items():
                folded = key.casefold()
                if folded == "appid":
                    appid = value
                elif folded == "appname":
                    name = value
            if isinstance(appid, int) and appid and isinstance(name, str) and name:
                games.append({"appid": str(appid), "name": name, "nonSteam": True})
    return games


_VDF_TOKEN = re.compile(r'\s+|//[^\n]*|"(?:[^"\\]|\\.)*"|[{}]|.')
_STEAM_CONFIG_PATH = ["installconfigstore", "software", "valve", "steam"]


def compat_mappings():
    # Steam reports a pin to a removed tool as unset. Do not accept a partial config as empty.
    text = CONFIG_VDF.read_text(encoding="utf-8-sig")
    tokens = (m[0] for m in _VDF_TOKEN.finditer(text) if not m[0].isspace() and not m[0].startswith("//"))
    mappings = {}
    stack = []
    steam_seen = False
    for key in tokens:
        if key == "}" and stack:
            stack.pop()
            continue
        value = next(tokens, "")
        if not key.startswith('"') or len(key) < 2:
            raise ValueError("Invalid Steam config key")
        name = key[1:-1].casefold()
        if value == "{":
            stack.append(name)
            steam_seen |= stack == _STEAM_CONFIG_PATH
        elif len(value) >= 2 and value.startswith('"') and stack:
            if (stack[:-1] == [*_STEAM_CONFIG_PATH, "compattoolmapping"] and name == "name"
                    and re.fullmatch(r"0|[1-9][0-9]{0,9}", stack[-1]) and int(stack[-1]) <= 0xffffffff):
                tool = re.sub(r'\\(["\\])', r'\1', value[1:-1])
                if tool:
                    mappings[stack[-1]] = tool
        else:
            raise ValueError("Invalid Steam config value")
    if stack or not steam_seen:
        raise ValueError("Incomplete Steam config")
    return mappings


def compat_mapped_appids(tool_name):
    if not tool_name:
        return []
    return [appid for appid, tool in compat_mappings().items() if appid != "0" and tool == tool_name]


def steamapps_dirs():
    libraries = {STEAM_APPS_DIR}
    for library_file in (STEAM_APPS_DIR / "libraryfolders.vdf", STEAM_ROOT / "config/libraryfolders.vdf"):
        try:
            lines = library_file.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            parts = line.strip().split('"')
            if len(parts) >= 4 and parts[1] == "path":
                library = Path(parts[3])
                if library.is_absolute() and ".." not in library.parts:
                    libraries.add(library / "steamapps")
    return sorted(libraries)


def installed_games():
    games = []
    seen = set()
    for steamapps_dir in steamapps_dirs():
        for manifest in sorted(steamapps_dir.glob("appmanifest_*.acf")):
            values = {}
            try:
                lines = manifest.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            for line in lines:
                parts = line.strip().split('"')
                if len(parts) >= 4 and parts[1] in ("appid", "name"):
                    values[parts[1]] = parts[3]
            appid = values.get("appid")
            name = values.get("name")
            if appid and name and appid not in seen:
                games.append({"appid": str(appid), "name": name})
                seen.add(appid)
    for game in _shortcut_games():
        if game["appid"] not in seen:
            games.append(game)
            seen.add(game["appid"])
    return sorted(games, key=lambda game: game["name"].casefold())


FEX_CACHE = "fex-emu"
PREFIX_FEX_CACHE = ("pfx", "drive_c", "users", "steamuser", "AppData", "Local", FEX_CACHE)
VKD3D_FILES = {"vkd3d-proton.cache", "vkd3d-proton.cache.write"}
CATEGORIES = ("shaderCache", "fexCache", "prefix")
PROC_ROOT = Path("/proc")


@contextmanager
def _directory(parent, *names):
    # Anchor each component to its open parent throughout the operation.
    with ExitStack() as stack:
        fd = parent
        for name in names:
            try:
                fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except (FileNotFoundError, NotADirectoryError):
                yield None
                return
            stack.callback(os.close, fd)
        yield fd


def _install_name(library, appid):
    try:
        fd = os.open(f"appmanifest_{appid}.acf", os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=library)
    except OSError:
        return None
    with os.fdopen(fd, encoding="utf-8", errors="replace") as manifest:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None
        for line in manifest:
            fields = line.strip().split('"')
            if len(fields) >= 4 and fields[1] == "installdir":
                name = fields[3]
                if name and name not in (".", "..") and "/" not in name and "\0" not in name:
                    return name
    return None


def _targets(category, appid):
    for library in steamapps_dirs():
        with _directory(None, library) as lib:
            if lib is None:
                continue
            if category in ("shaderCache", "fexCache"):
                with _directory(lib, "shadercache", appid) as shader:
                    if shader is not None:
                        if category == "shaderCache":
                            for name in os.listdir(shader):
                                if name != FEX_CACHE:
                                    yield shader, name
                        else:
                            with _directory(shader, FEX_CACHE) as fex:
                                if fex is not None:
                                    yield shader, FEX_CACHE
            if category in ("prefix", "fexCache"):
                with _directory(lib, "compatdata") as compat:
                    if compat is None:
                        continue
                    with _directory(compat, appid) as prefix:
                        if prefix is None:
                            continue
                        if category == "prefix":
                            yield compat, appid
                        else:
                            with _directory(prefix, *PREFIX_FEX_CACHE[:-1]) as local:
                                if local is not None:
                                    with _directory(local, FEX_CACHE) as fex:
                                        if fex is not None:
                                            yield local, FEX_CACHE
            if category == "shaderCache":
                install = _install_name(lib, appid)
                if not install:
                    continue
                with _directory(lib, "common", install) as game:
                    if game is None:
                        continue
                    for root, dirs, files, parent in os.fwalk(".", dir_fd=game):
                        if len(Path(root).parts) >= 3:
                            dirs.clear()
                        for name in VKD3D_FILES.intersection(files):
                            if stat.S_ISREG(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode):
                                yield parent, name


def _game_busy(appid):
    path_pattern = re.compile(rb"(?:compatdata|shadercache)/" + appid.encode() + rb"(?:/|\x00|$)")
    steam_id = b"SteamAppId=" + appid.encode()
    for proc in PROC_ROOT.iterdir():
        if proc.name.isdigit():
            for name in ("environ", "cmdline"):
                try:
                    data = (proc / name).read_bytes()
                except OSError:
                    continue
                if path_pattern.search(data) or (name == "environ" and steam_id in data.split(b"\0")):
                    return True
            try:
                links = [proc / "cwd", *(proc / "fd").iterdir()]
            except OSError:
                continue
            for link in links:
                try:
                    if path_pattern.search(os.fsencode(os.readlink(link))):
                        return True
                except OSError:
                    continue
    return False


def _size(targets):
    sizes = {}
    for parent, name in targets:
        try:
            info = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if not stat.S_ISDIR(info.st_mode):
                sizes[info.st_dev, info.st_ino] = info.st_size
                continue
            for _, _, files, folder in os.fwalk(name, dir_fd=parent):
                for file in files:
                    try:
                        info = os.stat(file, dir_fd=folder, follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    sizes[info.st_dev, info.st_ino] = info.st_size
        except FileNotFoundError:
            continue
    return sum(sizes.values())


def _maintain(appid, action, busy):
    if action != "status" and not busy:
        for parent, name in _targets(action, appid):
            try:
                if stat.S_ISDIR(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode):
                    shutil.rmtree(name, dir_fd=parent)
                else:
                    os.unlink(name, dir_fd=parent)
            except FileNotFoundError:
                continue
    return {**{key: _size(_targets(key, appid)) for key in CATEGORIES}, "busy": busy}


def game_maintenance(appid, action="status"):
    appid = str(appid)
    if not re.fullmatch(r"[1-9][0-9]{0,9}", appid) or int(appid) > 0xffffffff:
        raise ValueError("Invalid Steam app ID")
    if action not in ("status", *CATEGORIES):
        raise ValueError("Invalid game maintenance action")
    busy = _game_busy(appid)
    if os.geteuid():
        return _maintain(appid, action, busy)

    # Decky may run as root. User-selected Steam libraries must only be modified as the Steam user.
    import pwd
    account = pwd.getpwnam("armada")
    if account.pw_uid == 0:
        raise RuntimeError("Steam must use an unprivileged account")
    with open(__file__, "rb") as script:
        result = subprocess.run(
            ["/usr/bin/python3", "-I", "-", action, appid, str(int(busy))],
            stdin=script, capture_output=True, text=True, cwd="/",
            user=account.pw_uid, group=account.pw_gid,
            extra_groups=os.getgrouplist(account.pw_name, account.pw_gid),
        )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Could not access the Steam library")
    return json.loads(result.stdout)


if __name__ == "__main__":
    action, appid, busy = sys.argv[1:]
    if os.geteuid() == 0:
        raise RuntimeError("Game maintenance must run as the Steam user")
    print(json.dumps(_maintain(appid, action, busy == "1" or _game_busy(appid))))
