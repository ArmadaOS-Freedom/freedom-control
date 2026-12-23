import assert from "node:assert/strict";
import test from "node:test";
import * as settings from "../src/lib/steamSettings.ts";
import { elements } from "./helpers/elements.ts";
import { loadModule } from "./helpers/loadModule.ts";

function editor(initial: string, onChange: (value: string) => Promise<boolean> = async () => true) {
  let cursor = 0, tree: any;
  const slots: any[] = [], effects: Array<() => void> = [];
  const props = { value: initial, onChange, disabled: false };
  const { GameResolutionEdit } = loadModule("components/GameResolutionEdit.tsx", {
    "@decky/ui": { Focusable: "Focusable", TextField: "TextField" },
    "./widgets": { SelectEdit: "SelectEdit", ControlRow: "ControlRow", ButtonRow: "ButtonRow" },
    "../i18n": { t: (key: string) => key, translateLabel: (label: string) => label },
    "../lib/steamSettings": settings,
    react: {
      useState: (initial: any) => {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
        return [slots[i], (next: any) => { slots[i] = next; }];
      },
      useRef: (initial: any) => { const i = cursor++; return slots[i] ||= { current: initial }; },
      useEffect: (effect: () => void, dependencies: any[]) => {
        const i = cursor++, old = slots[i];
        if (!old || dependencies.some((value, index) => !Object.is(value, old[index]))) {
          slots[i] = dependencies;
          effects.push(effect);
        }
      },
    },
  });
  function render() {
    cursor = 0;
    tree = GameResolutionEdit(props);
    if (effects.length) { effects.splice(0).forEach(effect => effect()); cursor = 0; tree = GameResolutionEdit(props); }
  }
  const nodes = (type: string) => elements(tree).filter(node => node.type === type);
  render();
  return {
    props, render, nodes,
    select(value: string) { nodes("SelectEdit")[0].props.onChange(value); render(); },
    type(index: number, value: string) { nodes("TextField")[index].props.onChange({ target: { value } }); render(); },
    async settle() { await new Promise(resolve => setImmediate(resolve)); render(); },
  };
}

test("custom dimensions accept portrait and landscape sizes and normalize whitespace/zeros", () => {
  assert.equal(settings.customGameResolution(" 0960 ", "0432"), "960x432");
  assert.equal(settings.customGameResolution("1116", "2480"), "1116x2480");
  assert.equal(settings.customGameResolution("1", "16384"), "1x16384");
  assert.deepEqual(settings.gameResolutionDimensions("960x432"), ["960", "432"]);
  assert.deepEqual(settings.gameResolutionDimensions("Native"), ["", ""]);
});

test("invalid dimensions never produce a Steam override", () => {
  for (const value of ["", " ", "0", "-1", "16385", "1.5", "1e3", "+640", "640px", "１２８０", "9007199254740993"]) {
    assert.equal(settings.customGameResolution(value, "720"), null, value);
    assert.equal(settings.customGameResolution("1280", value), null, value);
  }
});

test("presets stay available; drafts and invalid saves do not write settings", async () => {
  const writes: string[] = [];
  const app = editor("Default", async value => { writes.push(value); return true; });
  assert.equal(app.nodes("SelectEdit")[0].props.options.length, settings.resolutionOptions.length + 1);
  app.select("custom");
  assert.equal(app.nodes("TextField").length, 2);
  assert.ok(app.nodes("ButtonRow")[0].props.disabled);
  app.nodes("ButtonRow")[0].props.onClick();
  app.type(0, "960"); app.type(1, "432");
  assert.deepEqual(writes, []);
  app.nodes("ButtonRow")[0].props.onClick();
  await app.settle();
  assert.deepEqual(writes, ["960x432"]);
  app.props.value = "960x432"; app.render();
  assert.ok(app.nodes("ButtonRow")[0].props.disabled);
  app.select("Native"); await app.settle();
  assert.deepEqual(writes, ["960x432", "Native"]);
  assert.equal(app.nodes("TextField").length, 0);
});

test("saved custom values reopen; reset and profile changes discard drafts", () => {
  const app = editor("960x432");
  assert.deepEqual(app.nodes("TextField").map(node => node.props.value), ["960", "432"]);
  app.type(0, "1000");
  app.props.value = "1234x678"; app.render();
  assert.deepEqual(app.nodes("TextField").map(node => node.props.value), ["1234", "678"]);
  app.props.value = "Default"; app.render();
  assert.equal(app.nodes("TextField").length, 0);
  app.select("custom");
  assert.deepEqual(app.nodes("TextField").map(node => node.props.value), ["", ""]);
});

test("failed saves preserve custom draft and permit retry; duplicate saves are ignored", async () => {
  let calls = 0, resolve!: (value: boolean) => void;
  const app = editor("960x432", () => { calls++; return new Promise<boolean>(done => { resolve = done; }); });
  app.type(0, "1000");
  const click = app.nodes("ButtonRow")[0].props.onClick;
  click(); click(); app.render();
  assert.equal(calls, 1);
  assert.ok(app.nodes("TextField").every(node => !node.props.disabled));
  assert.ok(!app.nodes("SelectEdit")[0].props.disabled);
  resolve(false); await app.settle();
  assert.equal(app.nodes("TextField")[0].props.value, "1000");
  assert.equal(app.nodes("ButtonRow")[0].props.disabled, false);
  app.select("Native"); resolve(false); await app.settle();
  assert.equal(app.nodes("TextField").length, 2);
  app.props.disabled = true; app.render();
  app.nodes("ButtonRow")[0].props.onClick();
  assert.equal(calls, 2);
});

test("a later custom edit stays usable and an earlier completion cannot replace it", async () => {
  const requests: Array<{ value: string; resolve: (ok: boolean) => void }> = [];
  const app = editor("960x432", value => new Promise(resolve => { requests.push({ value, resolve }); }));
  app.type(0, "1000");
  app.nodes("ButtonRow")[0].props.onClick();
  app.render();
  app.type(0, "1100");
  app.nodes("ButtonRow")[0].props.onClick();
  app.render();
  assert.deepEqual(requests.map(({ value }) => value), ["1000x432", "1100x432"]);
  requests[0].resolve(true); await app.settle();
  assert.equal(app.nodes("TextField")[0].props.value, "1100");
  assert.ok(app.nodes("ButtonRow")[0].props.disabled);
  app.props.value = "1100x432";
  requests[1].resolve(true); await app.settle();
  assert.equal(app.nodes("TextField")[0].props.value, "1100");
});