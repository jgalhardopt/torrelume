/**
 * What the canvas lets a hand do, by screen class.
 *
 * Under 40rem (a phone) the canvas is for reading: pan, pinch-zoom and tap-to-open work, and
 * everything that changes data is off — dragging nodes, drawing or deleting wires, resizing,
 * renaming, and the board / region / line editors. Pure, so the flags are tested without a
 * browser; `CanvasView` reads them and passes the editing callbacks only when `editable`.
 */
export type CanvasInteraction = {
  readonly editable: boolean;
  readonly nodesDraggable: boolean;
  readonly nodesConnectable: boolean;
  /** `null` turns React Flow's delete key off. */
  readonly deleteKeyCode: readonly string[] | null;
};

const DELETE_KEYS: readonly string[] = ["Delete", "Backspace"];

export function canvasInteraction(phone: boolean): CanvasInteraction {
  return phone
    ? { editable: false, nodesDraggable: false, nodesConnectable: false, deleteKeyCode: null }
    : { editable: true, nodesDraggable: true, nodesConnectable: true, deleteKeyCode: DELETE_KEYS };
}
