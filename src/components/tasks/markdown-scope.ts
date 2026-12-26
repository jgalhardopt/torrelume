import "./markdown-scope.css";

/**
 * Put on any container that renders `@/lib/markdown` in the admin or on the guest page
 * (the slide-over root, the guest page, a notes list): headings and table heads inside it read
 * in sentence case, in the sans face, never in tracked or mono capitals. Importing this constant
 * is what loads the stylesheet, so use it rather than the bare class name.
 */
export const MARKDOWN_SCOPE = "torrelume-md";
