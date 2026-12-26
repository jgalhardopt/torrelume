import { describe, expect, it } from "vitest";

import { keydownCameFromNodeControl } from "./keyboard";

/**
 * The capture listener that promotes Enter/Space on a node to a click must
 * not steal the same keys from a native control inside the node (region/board edit buttons).
 */
describe("keydownCameFromNodeControl", () => {
  function html(inner: string): HTMLElement {
    const host = document.createElement("div");
    host.innerHTML = inner;
    return host.firstElementChild as HTMLElement;
  }

  it("is false on the node wrapper itself, even with role=button", () => {
    const wrapper = html('<div class="react-flow__node" data-id="n1" role="button">x</div>');

    expect(keydownCameFromNodeControl(wrapper)).toBe(false);
  });

  it("is false on a plain span of text inside a node", () => {
    const wrapper = html(
      '<div class="react-flow__node" data-id="n1"><span class="cloud-node__title">título</span></div>',
    );
    const span = wrapper.querySelector("span");

    expect(keydownCameFromNodeControl(span)).toBe(false);
  });

  it("is true on a button inside a node", () => {
    const wrapper = html(
      '<div class="react-flow__node" data-id="n1"><button type="button">Editar</button></div>',
    );
    const button = wrapper.querySelector("button");

    expect(keydownCameFromNodeControl(button)).toBe(true);
  });

  it("is true on a link inside a node", () => {
    const wrapper = html('<div class="react-flow__node" data-id="n1"><a href="/x">abrir</a></div>');

    expect(keydownCameFromNodeControl(wrapper.querySelector("a"))).toBe(true);
  });

  it("is true on a control nested inside another wrapper inside the node", () => {
    const wrapper = html(
      '<div class="react-flow__node" data-id="n1"><div><div><input type="checkbox" /></div></div></div>',
    );

    expect(keydownCameFromNodeControl(wrapper.querySelector("input"))).toBe(true);
  });

  it("is false outside any node", () => {
    const button = html("<button type='button'>fora</button>");

    expect(keydownCameFromNodeControl(button)).toBe(false);
  });
});
