import assert from "node:assert/strict";
import test from "node:test";
import * as scrollRegion from "../src/lib/scrollRegion.ts";

class TestElement {
  parentElement: TestElement | null;
  children: TestElement[] = [];
  ownerDocument: any;
  classes: Set<string>;
  overflowY: string;
  top: number;
  scale: number;
  clientHeight: number;
  clientTop = 0;
  tabIndex = -1;
  offsetHeight: number;
  scrollHeight = 1600;
  scrollTop = 0;
  pendingAnimation: number | undefined;
  calls: ScrollToOptions[] = [];

  constructor(document: any, options: { parent?: TestElement; className?: string; top?: number; height?: number; overflow?: string; scale?: number } = {}) {
    this.ownerDocument = document;
    this.parentElement = options.parent || null;
    this.parentElement?.children.push(this);
    this.classes = new Set((options.className || "").split(" "));
    this.overflowY = options.overflow || "visible";
    this.top = options.top || 0;
    this.scale = options.scale || this.parentElement?.scale || 1;
    this.clientHeight = options.height || 80;
    this.offsetHeight = this.clientHeight;
  }

  getClientRects() { return [this.getBoundingClientRect()]; }

  matches(selector: string) {
    return selector.split(",").some((value) => value.trim() === "*" || (value.trim() === "[tabindex]" && this.tabIndex >= 0) || this.classes.has(value.trim().slice(1)));
  }

  closest(selector: string): TestElement | null {
    for (let element: TestElement | null = this; element; element = element.parentElement) {
      if (element.matches(selector)) return element;
    }
    return null;
  }

  contains(target: TestElement) {
    for (let element: TestElement | null = target; element; element = element.parentElement) {
      if (element === this) return true;
    }
    return false;
  }

  querySelectorAll(selector: string): TestElement[] {
    return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }

  getBoundingClientRect() {
    let offset = 0;
    for (let element = this.parentElement; element; element = element.parentElement) offset += element.scrollTop;
    const top = 20 + (this.top - offset) * this.scale;
    return { top, bottom: top + this.clientHeight * this.scale, height: this.clientHeight * this.scale };
  }

  scrollTo(options: ScrollToOptions) {
    this.calls.push({ ...options });
    this.scrollTop = Math.max(0, options.top || 0);
    if (options.behavior === "instant") this.pendingAnimation = undefined;
  }
}

function setup(scale = 1) {
  const document: any = {
    body: {}, documentElement: {},
    defaultView: { getComputedStyle: (element: TestElement) => ({ overflowY: element.overflowY }) },
  };
  const outside = new TestElement(document, { height: 800, overflow: "auto", scale });
  const modal = new TestElement(document, { parent: outside, className: "armada-control-dialog", height: 400, overflow: "auto" });
  const boundary = new TestElement(document, { parent: modal });
  const add = (options: ConstructorParameters<typeof TestElement>[1] = {}) => new TestElement(document, { parent: boundary, ...options });
  return { document, outside, modal, boundary, add };
}

test("panel scrolling reveals trailing space without hiding an oversized field's label", () => {
  const { modal, add } = setup(1.5);
  modal.scrollHeight = 738;
  const last = add({ top: 600 });
  scrollRegion.revealScrollRegion(modal as any, last as any, 140, "end");
  assert.equal(modal.scrollTop, modal.scrollHeight - modal.clientHeight);
  assert.ok(last.getBoundingClientRect().top >= 140);
  const oversized = add({ top: 500, height: 500 });
  scrollRegion.revealScrollRegion(modal as any, oversized as any, 140, "end");
  assert.equal(oversized.getBoundingClientRect().top, 140);
});

test("native scroll ownership and responsive padding survive updates and cleanup", () => {
  const { document, modal, boundary } = setup();
  assert.equal(scrollRegion.findScrollParent(boundary as any), modal);
  assert.equal(scrollRegion.findScrollParent({ ownerDocument: document, parentElement: document.body } as any), null);
  const values = new Map<string, string>();
  const element: any = {
    ownerDocument: { defaultView: { getComputedStyle: () => ({ scrollPaddingTop: "calc(10% + 2px)", scrollPaddingBottom: "16px" }) } },
    style: { getPropertyValue: (key: string) => values.get(key) || "", getPropertyPriority: () => "",
      setProperty: (key: string, value: string) => values.set(key, value), removeProperty: (key: string) => values.delete(key) },
  };
  const padding = scrollRegion.bindScrollPadding(element);
  padding.set("top", 48);
  padding.set("top", 60);
  assert.equal(values.get("scroll-padding-top"), "max(calc(10% + 2px), 60px)");
  padding.restore();
  assert.equal(values.size, 0);
  const next = scrollRegion.bindScrollPadding(element);
  next.set("top", 48);
  element.style.setProperty("scroll-padding-top", "72px");
  next.restore();
  assert.equal(values.get("scroll-padding-top"), "72px");
});
