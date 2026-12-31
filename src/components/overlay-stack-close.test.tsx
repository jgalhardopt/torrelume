import { render } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it } from "vitest";

import { hasOpenOverlay, useEscapeOverlay } from "./overlay-stack";

function Overlay() {
  useEscapeOverlay(() => {});
  return <div role="dialog" />;
}

/** Looks at the stack in the same commit that takes the overlay off the page. */
function Page({ open, seen }: { readonly open: boolean; readonly seen: boolean[] }) {
  useLayoutEffect(() => {
    seen.push(hasOpenOverlay());
  }, [open, seen]);
  return open ? <Overlay /> : null;
}

describe("useEscapeOverlay on close", () => {
  it("gives the keyboard back in the commit that removes the overlay, not a paint later", () => {
    const seen: boolean[] = [];
    const { rerender } = render(<Page open seen={seen} />);
    expect(hasOpenOverlay()).toBe(true);
    rerender(<Page open={false} seen={seen} />);
    expect(seen).toEqual([true, false]);
  });
});
