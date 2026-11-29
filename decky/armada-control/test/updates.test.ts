import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../py_modules/armada_control/updates.py", import.meta.url), "utf8");
const python = String.raw`
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location("updates", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
`;
const pythonExecutable = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const runProcess = (args) => {
  const result = spawnSync(pythonExecutable, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Python process terminated by ${result.signal}`);
  return result;
};
const runPython = (code, args = []) => {
  const result = runProcess(["-c", python + code, fileURLToPath(new URL("../py_modules/armada_control/updates.py", import.meta.url)), ...args]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
};

test("local update buttons keep selection and deletion recovery from overlapping", async () => {
  const tabSource = readFileSync(new URL("../src/tabs/Updates.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(tabSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const drivers = ["driver-a", "driver-b"].map((id) => ({
    id: `user:${id}`, kind: "turnip", label: id, removable: true,
  }));
  const onlineDriver = { id: "driver-c", releaseKey: "selected-release", kind: "turnip", label: "driver-c", installed: false };
  const catalog = { ok: true, updates: [onlineDriver] };
  const hooks = [catalog, drivers];
  let hookIndex = 0;
  let config = { tweaks: { global: { turnipDriver: "user:driver-a" }, games: {} } };
  let savedTweaks;
  let removalAttempt;
  let failRemoval = true;
  let installedId;
  let installedRelease;
  let inventoryReads = 0;
  let localReads = 0;
  let pendingMigrations = [];
  const migrated = [];
  let finishSave;
  let finishRecovery;
  const savePending = new Promise((resolve) => { finishSave = resolve; });
  const recoveryPending = new Promise((resolve) => { finishRecovery = resolve; });
  const jsx = (type, props) => ({ type, props });
  const modules = {
    "@decky/ui": { ButtonItem: "ButtonItem", Field: "Field", PanelSection: "PanelSection", PanelSectionRow: "PanelSectionRow" },
    react: {
      useState(initial) {
        const index = hookIndex++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], (value) => { hooks[index] = value; }];
      },
      useRef(initial) {
        const index = hookIndex++;
        hooks[index] ??= { current: initial };
        return hooks[index];
      },
      useEffect() {},
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "../backend": {
      saveTweaks(tweaks) {
        savedTweaks = tweaks;
        return tweaks.global.windowsCompatTool ? Promise.resolve({ tweaks }) : savePending;
      },
      async deleteLocalUpdate(_kind, id) {
        removalAttempt = id;
        if (failRemoval) {
          await recoveryPending;
          throw new Error("Could not remove driver");
        }
        return { selectionCleared: false, removed: true };
      },
      async installUpdate(id, releaseKey) { installedId = id; installedRelease = releaseKey; return onlineDriver; },
      async getUpdates() { return catalog; },
      async getLocalUpdates() { localReads += 1; return drivers; },
      async getInstalledGames() { return [{ appid: "1" }, { appid: "2" }, { appid: "3", nonSteam: true }]; },
      async saveCompatApplied() {},
    },
    "../components/ArmadaModalRoot": {},
    "../i18n": { t: (key) => key },
    "../lib/steamCompat": {
      async getProtonTools() { return ["old-tool", "new-tool", "third-tool"].map((id) => ({ id })); },
      defaultWindowsCompatTool() { return "old-tool"; },
      handledGameAppids() { return []; },
      setWindowsCompatTool() {},
      async migrateWindowsCompatTool(appids, previous, target) {
        migrated.push([Array.from(appids), previous, target]);
        return previous === "old-tool" && target === "new-tool" ? ["2"] : [];
      },
    },
  };
  const exports = {};
  runInNewContext(compiled, { exports, require: (name) => modules[name] });
  const renderButtons = () => {
    hookIndex = 0;
    const buttons = [];
    const visit = (node) => {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node?.props) {
        if (node.type === "ButtonItem") buttons.push(node.props);
        visit(node.props.children);
      }
    };
    visit(exports.Updates({
      config,
      applySavedTweaks: (tweaks) => { config = { tweaks }; },
      withSavedTweaks: (action) => action(config.tweaks),
      refreshDriverInventory: async () => { inventoryReads += 1; },
      pendingMigrations,
      setPendingMigrations: (pending) => { pendingMigrations = pending; },
    }));
    return buttons;
  };
  const initial = renderButtons();
  initial.find((button) => button.children === "updates.select").onClick();
  assert.equal(savedTweaks.global.turnipDriver, "user:driver-b");
  assert.ok(renderButtons().every((button) => button.disabled));
  initial.find((button) => button.children === "updates.remove").onClick();
  assert.equal(removalAttempt, undefined);

  finishSave({ tweaks: savedTweaks });
  await new Promise(setImmediate);
  assert.equal(config.tweaks.global.turnipDriver, "user:driver-b");

  const afterSave = renderButtons();
  afterSave.find((button) => button.children === "updates.remove").onClick();
  await new Promise(setImmediate);
  assert.equal(removalAttempt, "user:driver-a");
  assert.ok(renderButtons().every((button) => button.disabled));
  afterSave.find((button) => button.children === "updates.select").onClick();
  assert.equal(savedTweaks.global.turnipDriver, "user:driver-b");
  finishRecovery({ tweaks: savedTweaks });
  await new Promise(setImmediate);
  assert.equal(config.tweaks.global.turnipDriver, "user:driver-b");
  assert.equal(localReads, 1);
  assert.ok(renderButtons().some((button) => !button.disabled));

  failRemoval = false;
  renderButtons().find((button) => button.children === "updates.remove").onClick();
  await new Promise(setImmediate);
  assert.equal(inventoryReads, 1);
  renderButtons().find((button) => button.children === "updates.get").onClick();
  await new Promise(setImmediate);
  assert.equal(installedId, "driver-c");
  assert.equal(installedRelease, onlineDriver.releaseKey);
  assert.equal(inventoryReads, 2);

  drivers.push({ id: "new-release", kind: "compatibility", label: "New Proton", selectionId: "new-tool", removable: true });
  renderButtons().find((button) => button.children === "updates.select").onClick();
  await new Promise(setImmediate);
  assert.equal(config.tweaks.global.windowsCompatTool, "new-tool");
  hooks.splice(2);
  renderButtons().find((button) => button.children === "updates.retryMigration").onClick();
  await new Promise(setImmediate);
  drivers.push({ id: "third-release", kind: "compatibility", label: "Third Proton", selectionId: "third-tool", removable: true });
  renderButtons().find((button) => button.children === "updates.select").onClick();
  await new Promise(setImmediate);
  assert.deepEqual(migrated, [
    [["1", "2"], "old-tool", "new-tool"],
    [["2"], "old-tool", "new-tool"],
    [["2"], "old-tool", "third-tool"],
    [["1"], "new-tool", "third-tool"],
  ]);
  assert.equal(config.tweaks.global.windowsCompatTool, "third-tool");
  assert.equal(renderButtons().some((button) => button.children === "updates.retryMigration"), false);
});

test("compatibility packages with flat archives publish under their catalog IDs", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import pathlib, sys
source, store = map(pathlib.Path, sys.argv[2:])
module.HOME = store.parent
module.os.geteuid = lambda: 1000
source.mkdir(parents=True)
(source / "compatibilitytool.vdf").write_text('"compat_tools" { "tool-one" // Internal name of this tool\\n{} }')
store.mkdir()
item = {"kind": "compatibility"}
module._publish_package(source, store, "catalog-one", item, flat_root=True)
module._publish_package(source, store, "catalog-two", item, flat_root=True)
assert (store / "catalog-one" / "compatibilitytool.vdf").is_file()
assert (store / "catalog-two" / "compatibilitytool.vdf").is_file()
assert module._compat_tool_id(store / "catalog-one") == "tool-one"
`, [join(temp, "unpacked"), join(temp, "store")]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("package IDs cannot replace the store lock", () => {
  runPython(`
import json
entry = {"kind": "turnip", "url": "https://example.test/driver.zip"}
ids = [module.STORE_LOCK_NAME, module.STORE_LOCK_NAME.upper(), "ordinary-driver"]
catalog = module._catalog(json.dumps({"schema": 1, "updates": [dict(entry, id=value) for value in ids]}))
assert [item["id"] for item in catalog["updates"]] == ["ordinary-driver"]
`);
});

test("refreshed release identity must match before download and the privileged worker reports extraction", () => {
  runPython(`
import io, json
item = {"id": "Proton-A", "kind": "compatibility", "label": "Proton A", "version": "1",
        "url": "https://example.test/Proton-A.tar.gz", "sha256": ""}
catalog = {"schema": 1, "updates": [item]}
module._release_catalog = lambda: catalog
module.CATALOG_URL = ""
key = module._release_key(item)
class Download(io.BytesIO):
    headers = {"Content-Length": "3"}
def download(request, timeout):
    assert request.full_url == item["url"]
    return Download(b"tar")
module._urlopen = download
module.os.geteuid = lambda: 0
def worker(code, path, archive, selected):
    assert module.progress(item["id"])["phase"] == "extracting"
    assert pathlib.Path(archive).read_bytes() == b"tar"
    assert json.loads(selected) == item
    return json.dumps({"selectionId": "steam-name"})
module._run_as_armada = worker
assert module.install(item["id"], key)["selectionId"] == "steam-name"
assert module.progress(item["id"])["phase"] == "complete"
catalog["updates"] = [dict(item, url="https://example.test/replacement.tar.gz")]
try:
    module.install(item["id"], key)
except module.UpdateError as error:
    assert "check for updates again" in str(error)
else:
    raise AssertionError("changed release was accepted")
assert module.progress(item["id"])["phase"] == "error"
try:
    module._catalog(json.dumps({"schema": 1, "updates": [item, dict(item, kind="turnip")]}))
except module.UpdateError as error:
    assert "duplicate update ID" in str(error)
else:
    raise AssertionError("duplicate install ID was accepted")
`);
});

test("read-only compatibility package can be installed, upgraded and removed without replacing a different Steam tool", { skip: platform() === "win32" }, () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import stat
module.HOME = pathlib.Path(sys.argv[2])
module.os.geteuid = lambda: 1000
module.COMPAT_DIR = module.HOME / "tools"
source = module.HOME / "Proton-A"
source.mkdir()
manifest = source / "compatibilitytool.vdf"
manifest.write_text('"compat_tools" // Tools\\n{ "tool-a" // Internal tool name\\n{} }')
source.chmod(0o555)
item = {"kind": "compatibility"}
target = module.COMPAT_DIR / source.name
try:
    module._publish_package(source, module.COMPAT_DIR, "catalog-a", item)
    assert stat.S_IMODE(target.stat().st_mode) == 0o555
    assert module._compat_catalog_id(target) == "catalog-a"
    assert module._installed("compatibility", "catalog-a")
    assert not module._installed("compatibility", target.name)
    manifest.write_text('"compat_tools" { "tool-b" // Another tool\\n{} }')
    try:
        module._publish_package(source, module.COMPAT_DIR, "catalog-b", item)
    except module.UpdateError as error:
        assert "Steam compatibility tool" in str(error)
    else:
        raise AssertionError("different tool replaced the existing package")
    assert module._compat_tool_id(target) == "tool-a"
    manifest.write_text('"compat_tools" { "tool-a" // Upgraded tool\\n{} }')
    module._publish_package(source, module.COMPAT_DIR, "catalog-a", item)
    assert (target / manifest.name).read_text() == manifest.read_text()
    result = module.delete_local("compatibility", "catalog-a")
    assert result["selectionId"] == "tool-a" and not target.exists()
finally:
    source.chmod(0o755)
    if target.exists():
        target.chmod(0o755)
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("compatibility deletion revalidates identity after acquiring the store lock", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import contextlib, json, pathlib, sys
home = pathlib.Path(sys.argv[2])
store = home / ".steam/root/compatibilitytools.d"
store.mkdir(parents=True)
module.HOME = home
module.COMPAT_DIR = store
module.os.geteuid = lambda: 1000
target = store / "shared-name"
target.mkdir()
(target / ".armada-control-update.json").write_text(json.dumps({"catalogId": "catalog-one"}))
@contextlib.contextmanager
def replace_before_lock(_store):
    (target / ".armada-control-update.json").write_text(json.dumps({"catalogId": "catalog-two"}))
    yield
module._installation_lock = replace_before_lock
try:
    module.delete_local("compatibility", "catalog-one", "shared-name")
except module.UpdateError:
    pass
else:
    raise AssertionError("stale deletion unexpectedly succeeded")
assert target.is_dir()
assert module._compat_catalog_id(target) == "catalog-two"
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("flushing tweaks waits for submitted writes and restores an unconfirmed snapshot", async () => {
  const hookSource = readFileSync(new URL("../src/hooks/useDebouncedSave.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(hookSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const hooks = [];
  let hookIndex = 0;
  let previousDeps;
  let cleanup;
  const timers = new Map();
  let nextTimer = 0;
  const react = {
    useRef(initial) {
      const index = hookIndex++;
      hooks[index] ??= { current: initial };
      return hooks[index];
    },
    useEffect(effect, deps) {
      if (previousDeps && deps.every((value, index) => value === previousDeps[index])) return;
      cleanup?.();
      previousDeps = deps;
      cleanup = effect();
    },
  };
  const exports = {};
  runInNewContext(compiled, {
    exports,
    require: () => react,
    window: { setTimeout: (callback) => { timers.set(++nextTimer, callback); return nextTimer; }, clearTimeout: (id) => timers.delete(id) },
  });
  const first = { global: { turnipDriver: "driver-a", gamescopeFps: 30 }, games: {} };
  const latest = { global: { ...first.global, gamescopeFps: 60 }, games: {} };
  const unconfirmed = { global: { ...first.global, gamescopeFps: 90 }, games: {} };
  const snapshot = { current: JSON.stringify({ global: {}, games: {} }) };
  const writes = [];
  let persisted;
  let finishFirstWrite;
  const firstWrite = new Promise((resolve) => { finishFirstWrite = resolve; });
  const save = async (tweaks) => {
    writes.push(tweaks);
    if (writes.length === 1) await firstWrite;
    persisted = tweaks;
    if (tweaks === unconfirmed) throw new Error("Could not read the saved configuration");
    return { tweaks };
  };
  const render = (tweaks, paused = false) => {
    hookIndex = 0;
    return exports.useDebouncedSave({ config: { tweaks }, field: "tweaks", snapshot, save, setConfig() {}, paused });
  };
  render(first);
  const submit = timers.get(nextTimer);
  timers.delete(nextTimer);
  submit();
  await new Promise(setImmediate);
  assert.deepEqual(writes, [first]);

  const flush = render(latest);
  assert.equal(timers.size, 1);
  const beforeDelete = flush(latest);
  assert.equal(timers.size, 0);
  render(latest, true);
  await new Promise(setImmediate);
  assert.deepEqual(writes, [first]);

  finishFirstWrite();
  assert.equal(await beforeDelete, latest);
  assert.deepEqual(writes, [first, latest]);
  assert.equal(timers.size, 0);

  const rejected = flush(unconfirmed);
  const restored = flush(latest);
  await assert.rejects(rejected, /Could not read the saved configuration/);
  assert.equal(await restored, latest);
  assert.equal(persisted, latest);
  assert.deepEqual(writes, [first, latest, unconfirmed, latest]);
});

test("discovery offers Linux Turnip assets and skips Android and Wayland builds", () => {
  runPython(`
import json
module.RELEASE_SOURCES = (("Test", "owner", "repo"),)
module.PROTON_SOURCES = ()
module._fetch_url = lambda *_: json.dumps([{"tag_name": "v1", "assets": [
    {"name": name, "browser_download_url": "https://example.test/" + name}
    for name in ("driver-Linux.zip", "driver-Android.zip", "driver-Linux-Wayland.zip")
]}])
assert [item["id"] for item in module._release_catalog()["updates"]] == ["Test-driver-Linux"]
`);
});

test("update downloads require HTTPS and reject traversal IDs", () => {
  runPython(`
import json
from unittest.mock import patch
entry = {"kind": "turnip", "url": "https://example.test/driver.zip"}
catalog = module._catalog(json.dumps({"schema": 1, "updates": [
    dict(entry, id="."), dict(entry, id=".."), dict(entry, id="../driver"),
    dict(entry, id="insecure", url="http://example.test/driver.zip"),
    dict(entry, id="driver"),
]}))
assert [item["id"] for item in catalog["updates"]] == ["driver"]
with patch.object(module.urllib.request, "build_opener") as opener:
    try:
        module._fetch("http://example.test/catalog.json")
    except module.UpdateError as error:
        assert "HTTPS" in str(error)
    else:
        raise AssertionError("insecure catalog URL was accepted")
    opener.assert_not_called()
`);
});

test("Proton catalog uses DroidDeck ARM64 release sources and archive formats", () => {
  assert.match(source, /\("GE-Proton ARM64", "GloriousEggroll", "proton-ge-custom"/);
  assert.match(source, /\("CachyOS Proton ARM64", "CachyOS", "proton-cachyos"/);
  assert.match(source, /\("DroidDeck Proton ARM64", "Droid-Deck", "DroidDeck-Proton"/);
  assert.match(source, /aarch64\\\.tar/);
  assert.match(source, /arm64\\\.tar/);
  assert.match(source, /_safe_extract_tar/);
  assert.match(source, /toolmanifest\.vdf/);
  assert.match(source, /releases\.atom/);
  assert.match(source, /expanded_assets/);
  assert.match(source, /_release_page_assets/);
});

test("compatibility identity and driver-store discovery cover installed edge cases", () => {
  assert.match(source, /def _compat_tool_id\(/);
  assert.match(source, /isinstance\(value, dict\)/);
  assert.match(source, /for library in sorted\(TURNIP_DIR\.glob/);
  assert.match(source, /installed_id=None/);
  assert.match(source, /__armada_control_update__/);
  assert.match(source, /def _validate_package_links\(/);
});

test("compatibility metadata falls back safely and user drivers list without system drivers", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import json, pathlib, sys
root = pathlib.Path(sys.argv[2])
module.HOME = root / "home"
module.SYSTEM_TURNIP_DIR = root / "missing-system-turnip"
module.TURNIP_DIR = module.HOME / ".local/share/armada/turnip"
module.SYSTEM_COMPAT_DIR = root / "missing-system-compat"
module.COMPAT_DIR = module.HOME / ".local/share/Steam/compatibilitytools.d"
package = module.TURNIP_DIR / "custom-driver"
package.mkdir(parents=True)
(package / "libvulkan_freedreno.so").write_text("driver")
items = module.local()
assert any(item["id"] == "user:custom-driver" for item in items), items
compat = module.COMPAT_DIR / "Proton-A"
compat.mkdir(parents=True)
(compat / "compatibilitytool.vdf").write_text('"compatibilitytools" { "compat_tools" { "Steam-Key" { "display_name" "Custom" } } }')
metadata = compat / ".armada-control-update.json"
metadata.write_text("[]")
assert module._compat_catalog_id(compat) == "Proton-A"
assert module._installed("compatibility", "Proton-A")
assert module._compat_tool_id(compat) == "Steam-Key"
rows = [item for item in module.local() if item["kind"] == "compatibility"]
assert rows == [{"id": "Proton-A", "kind": "compatibility", "label": "Custom", "version": "", "removable": True, "installedId": "Proton-A", "selectionId": "Steam-Key", "storeId": "user"}], rows
metadata.write_text(json.dumps({"catalogId": "another-catalog"}))
assert not module._installed("compatibility", "Proton-A")
assert module._installed("compatibility", "another-catalog")
stable = module.SYSTEM_TURNIP_DIR / "stable"
stable.mkdir(parents=True)
(stable / "variant.json").write_text("[]")
assert {row["id"] for row in module.local()} == {"stable", "user:custom-driver", "another-catalog"}
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("compatibility listing preserves duplicate catalog entries by installation", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import json, pathlib, sys
root = pathlib.Path(sys.argv[2])
module.HOME = root / "home"
module.TURNIP_DIR = module.HOME / "missing-turnip"
module.SYSTEM_TURNIP_DIR = root / "missing-system-turnip"
module.SYSTEM_COMPAT_DIR = root / "missing-system-compat"
module.COMPAT_DIR = module.HOME / ".local/share/Steam/compatibilitytools.d"
for name in ("Proton-A", "Proton-B"):
    package = module.COMPAT_DIR / name
    package.mkdir(parents=True)
    (package / "compatibilitytool.vdf").write_text('"compat_tools" { "Shared-Steam-Key" { "display_name" "Shared" } }')
    (package / ".armada-control-update.json").write_text(json.dumps({"catalogId": "shared-catalog"}))
items = [item for item in module.local() if item["kind"] == "compatibility"]
assert [item["installedId"] for item in items] == ["Proton-A", "Proton-B"], items
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("compatibility installs require a runtime manifest and list dual manifests once", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import json, pathlib, sys
root = pathlib.Path(sys.argv[2])
module.HOME = root / "home"
module.COMPAT_DIR = module.HOME / ".local/share/Steam/compatibilitytools.d"
module.SYSTEM_COMPAT_DIR = root / "system-compat"
module.TURNIP_DIR = module.HOME / "missing-turnip"
module.SYSTEM_TURNIP_DIR = root / "missing-system-turnip"
empty = module.COMPAT_DIR / "Empty-Package"
empty.mkdir(parents=True)
(empty / ".armada-control-update.json").write_text(json.dumps({"catalogId": "empty-catalog"}))
assert not module._installed("compatibility", "empty-catalog")
valid = module.COMPAT_DIR / "Valid-Package"
valid.mkdir()
(valid / "compatibilitytool.vdf").write_text('"compat_tools" { "Valid-Key" {} }')
(valid / "toolmanifest.vdf").write_text('"compat_tools" { "Valid-Key" {} }')
(valid / ".armada-control-update.json").write_text(json.dumps({"catalogId": "valid-catalog"}))
items = [item for item in module.local() if item["kind"] == "compatibility"]
assert [item["installedId"] for item in items] == ["Valid-Package"], items
assert module._installed("compatibility", "valid-catalog")
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("compatibility publication rejects links outside its installed subtree", { skip: platform() === "win32" }, () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import pathlib, sys
root = pathlib.Path(sys.argv[2])
package = root / "unpacked" / "Proton"
package.mkdir(parents=True)
(package / "compatibilitytool.vdf").write_text("manifest")
(root / "unpacked" / "Sibling").mkdir()
(root / "unpacked" / "Sibling" / "outside").write_text("outside")
(package / "inside").symlink_to("compatibilitytool.vdf")
module._validate_package_links(package)
(package / "escape").symlink_to("../Sibling/outside")
try:
    module._validate_package_links(package)
except module.UpdateError:
    pass
else:
    raise AssertionError("link escaping the installed package was accepted")
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("local update management follows Armada system and user component paths", () => {
  assert.match(source, /\/usr\/share\/armada\/turnip/);
  assert.match(source, /\.local\/share\/armada\/turnip/);
  assert.match(source, /\/usr\/share\/steam\/compatibilitytools\.d/);
  assert.match(source, /\.local\/share\/Steam\/compatibilitytools\.d/);
  assert.match(source, /USER_PREFIX = "user:"/);
});

test("HTTPS redirect handler rejects downgrade redirects", () => {
  const result = runPython(`
import urllib.error, urllib.request
handler = module._HttpsOnlyRedirectHandler()
request = urllib.request.Request("https://origin.test/file")
try:
    handler.redirect_request(request, None, 302, "Found", {}, "http://example.test/file")
except urllib.error.HTTPError:
    print("blocked")
else:
    raise AssertionError("HTTP redirect was allowed")
assert handler.redirect_request(request, None, 302, "Found", {}, "https://example.test/file") is not None
`);
  assert.match(result, /blocked/);
});

test("tar extraction accepts root directories and preserves safe executable bits", { skip: platform() === "win32" }, () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import io, tarfile
archive, destination = sys.argv[2:]
with tarfile.open(archive, "w:gz") as bundle:
    root = tarfile.TarInfo("./")
    root.type = tarfile.DIRTYPE
    root.mode = 0o755
    bundle.addfile(root)
    content = b"#!/bin/sh\\nexit 0\\n"
    entry = tarfile.TarInfo("Proton/proton")
    entry.size = len(content)
    entry.mode = 0o4755
    bundle.addfile(entry, io.BytesIO(content))
module._safe_extract_tar(archive, pathlib.Path(destination))
mode = (pathlib.Path(destination) / "Proton/proton").stat().st_mode & 0o7777
assert mode == 0o755, oct(mode)
`, [join(temp, "archive.tar.gz"), join(temp, "out")]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("tar extraction rejects files at the extraction root", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    const result = runProcess(["-c", python + `
import io, tarfile
archive, destination = sys.argv[2:]
with tarfile.open(archive, "w") as bundle:
    entry = tarfile.TarInfo(".")
    entry.size = 1
    bundle.addfile(entry, io.BytesIO(b"x"))
try:
    module._safe_extract_tar(archive, pathlib.Path(destination))
except module.UpdateError:
    pass
else:
    raise AssertionError("root file accepted")
`, fileURLToPath(new URL("../py_modules/armada_control/updates.py", import.meta.url)), join(temp, "archive.tar"), join(temp, "out")]);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("zip extraction rejects targets that resolve to the extraction root", () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    const result = runPython(`
import pathlib, sys, zipfile
archive, destination = sys.argv[2:]
with zipfile.ZipFile(archive, "w") as bundle:
    bundle.writestr(".", "root")
try:
    module._safe_extract(archive, pathlib.Path(destination))
except module.UpdateError:
    pass
else:
    raise AssertionError("zip extraction root accepted as a file")
    `, [join(temp, "archive.zip"), join(temp, "out")]);
    assert.equal(result, "");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("safe store rejects symlinked parents", { skip: platform() === "win32" }, () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    runPython(`
import pathlib, sys
module.HOME = pathlib.Path(sys.argv[2]) / "home"
module.HOME.mkdir()
outside = pathlib.Path(sys.argv[2]) / "outside"
outside.mkdir()
(module.HOME / ".local").symlink_to(outside, target_is_directory=True)
try:
    module._safe_store(module.HOME / ".local/share/armada")
except module.UpdateError:
    pass
else:
    raise AssertionError("symlinked store accepted")
`, [temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("publication restores an existing install when staging publication fails", { skip: platform() === "win32" }, () => {
  const temp = mkdtempSync(join(tmpdir(), "armada-update-test-"));
  try {
    const result = runPython(`
import pathlib, unittest.mock
source, store = map(pathlib.Path, sys.argv[2:])
module.HOME = store.parent
module.os.geteuid = lambda: 1000
source.mkdir()
(source / "libvulkan_freedreno.so").write_text("new")
store.mkdir()
destination = store / "driver"
destination.mkdir()
(destination / "libvulkan_freedreno.so").write_text("old")
item = {"kind": "turnip"}
real_rename = pathlib.Path.rename
def fail_staging(self, target):
    if self.name.endswith(".tmp"):
        raise OSError("simulated publication failure")
    return real_rename(self, target)
try:
    with unittest.mock.patch.object(pathlib.Path, "rename", fail_staging):
        module._publish_package(source, store, "driver", item)
except OSError:
    pass
else:
    raise AssertionError("publication failure not raised")
assert (destination / "libvulkan_freedreno.so").read_text() == "old"
`, [join(temp, "source"), join(temp, "store")]);
    assert.equal(result, "");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
