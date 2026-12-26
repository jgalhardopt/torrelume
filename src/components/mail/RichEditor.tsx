"use client";

/**
 * ADR-0028 D1 — the formatted editor of the Correio composer and the account
 * signature: Tiptap with bold, italic, underline, strikethrough, lists, quote, link, an email-safe
 * font and one of three sizes. No headings, code, images or colours.
 *
 * The HTML it emits is a suggestion: the server sanitises it with the outgoing allowlist
 * (`src/lib/mail/compose-html.ts`) and writes the plain-text twin. The font and size values here
 * are that file's, so what the owner picks is exactly what survives.
 */
import { tr } from "@/i18n/mail";
import { FontFamily, FontSize, TextStyle } from "@tiptap/extension-text-style";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useId } from "react";

import { cx, FIELD, FOCUS_RING } from "@/components/ui";
import { MAIL_FONTS, MAIL_SIZES } from "@/lib/mail/compose-options";

export interface RichEditorProps {
  /** HTML the editor starts with (read once). */
  readonly initialHtml?: string;
  readonly onChange: (html: string) => void;
  /** The editor's accessible name ("Mensagem", "Assinatura"). */
  readonly label: string;
  readonly minHeightClass?: string;
  readonly disabled?: boolean;
  /** For tests: the editor once it exists. */
  readonly onReady?: (editor: Editor) => void;
}

const TOOL = cx(
  "control-sm inline-flex min-w-8 items-center justify-center rounded-control border border-transparent px-2 text-sm text-text-muted hover:bg-surface hover:text-text aria-pressed:border-teal/60 aria-pressed:bg-teal/10 aria-pressed:text-teal",
  FOCUS_RING,
);

/** http(s) and mailto only, the same schemes the server keeps. */
export function safeLinkHref(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return null;
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(value)) return value;
  if (/^[^\s@:/]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function RichEditor({
  initialHtml = "",
  onChange,
  label,
  minHeightClass = "min-h-[14rem]",
  disabled = false,
  onReady,
}: RichEditorProps) {
  const id = useId();
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      TextStyle,
      FontFamily,
      FontSize,
    ],
    content: initialHtml,
    editable: !disabled,
    // Server-rendered first: let the client create the editor after hydration.
    immediatelyRender: false,
    editorProps: {
      // Pasted mail or Word text keeps its words and structure, not its fonts and colours: the
      // server would drop any style outside the menus anyway, so the editor never shows one.
      transformPastedHTML: (html) => html.replace(/\sstyle=("[^"]*"|'[^']*')/gi, ""),
      attributes: {
        "aria-label": label,
        "aria-multiline": "true",
        role: "textbox",
        class: cx("mail-editor px-3 py-2 outline-none", minHeightClass),
      },
    },
    onCreate: ({ editor: created }) => onReady?.(created),
    onUpdate: ({ editor: updated }) => onChange(updated.getHTML()),
  });

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive("bold") ?? false,
      italic: e?.isActive("italic") ?? false,
      underline: e?.isActive("underline") ?? false,
      strike: e?.isActive("strike") ?? false,
      bullet: e?.isActive("bulletList") ?? false,
      ordered: e?.isActive("orderedList") ?? false,
      quote: e?.isActive("blockquote") ?? false,
      link: e?.isActive("link") ?? false,
      font: (e?.getAttributes("textStyle").fontFamily as string | undefined) ?? "",
      size: (e?.getAttributes("textStyle").fontSize as string | undefined) ?? "",
    }),
  });

  const chain = () => editor?.chain().focus();

  const button = (
    key: string,
    text: string,
    title: string,
    active: boolean,
    run: () => void,
    look = "",
  ) => (
    <button
      key={key}
      type="button"
      className={cx(TOOL, look)}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled || editor === null}
      onMouseDown={(event) => event.preventDefault()}
      onClick={run}
    >
      {text}
    </button>
  );

  const editLink = () => {
    if (editor === null) return;
    if (state?.link) {
      chain()?.extendMarkRange("link").unsetLink().run();
      return;
    }
    const raw = window.prompt(tr("Link address (https://… or email)"));
    if (raw === null) return;
    const href = safeLinkHref(raw);
    if (href === null) {
      window.alert(tr("Only https:// or http:// links, or an email address."));
      return;
    }
    chain()?.extendMarkRange("link").setLink({ href }).run();
  };

  return (
    <div className={cx(FIELD, "h-auto p-0")} data-testid="rich-editor">
      <div
        role="toolbar"
        aria-label={tr("Formatting: {label}", { label })}
        className="border-border flex flex-wrap items-center gap-1 border-b p-1"
      >
        <label htmlFor={`${id}-font`} className="sr-only">
          {tr("Font")}
        </label>
        <select
          id={`${id}-font`}
          className="control-sm rounded-control bg-bg text-text border-border border px-1 text-sm"
          value={MAIL_FONTS.find((f) => f.value === state?.font)?.value ?? ""}
          disabled={disabled || editor === null}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "") chain()?.unsetFontFamily().run();
            else chain()?.setFontFamily(value).run();
          }}
        >
          <option value="">{tr("Default font")}</option>
          {MAIL_FONTS.map((font) => (
            <option key={font.value} value={font.value}>
              {font.label}
            </option>
          ))}
        </select>
        <label htmlFor={`${id}-size`} className="sr-only">
          {tr("Size")}
        </label>
        <select
          id={`${id}-size`}
          className="control-sm rounded-control bg-bg text-text border-border border px-1 text-sm"
          value={MAIL_SIZES.find((s) => s.value === state?.size)?.value ?? "15px"}
          disabled={disabled || editor === null}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "15px") chain()?.unsetFontSize().run();
            else chain()?.setFontSize(value).run();
          }}
        >
          {MAIL_SIZES.map((size) => (
            <option key={size.value} value={size.value}>
              {size.label}
            </option>
          ))}
        </select>
        <span className="bg-border mx-1 h-5 w-px" aria-hidden="true" />
        {button(
          "b",
          "B",
          tr("Bold"),
          state?.bold ?? false,
          () => chain()?.toggleBold().run(),
          "font-bold",
        )}
        {button(
          "i",
          "I",
          tr("Italic"),
          state?.italic ?? false,
          () => chain()?.toggleItalic().run(),
          "italic",
        )}
        {button("u", "U", tr("Underline"), state?.underline ?? false, () =>
          chain()?.toggleUnderline().run(),
        )}
        {button(
          "s",
          "S",
          tr("Strikethrough"),
          state?.strike ?? false,
          () => chain()?.toggleStrike().run(),
          "line-through",
        )}
        <span className="bg-border mx-1 h-5 w-px" aria-hidden="true" />
        {button("ul", "•", tr("List"), state?.bullet ?? false, () =>
          chain()?.toggleBulletList().run(),
        )}
        {button("ol", "1.", tr("Numbered list"), state?.ordered ?? false, () =>
          chain()?.toggleOrderedList().run(),
        )}
        {button("q", "❝", tr("Quote"), state?.quote ?? false, () =>
          chain()?.toggleBlockquote().run(),
        )}
        {button(
          "a",
          "🔗",
          state?.link ? tr("Remove link") : tr("Link", undefined, "noun"),
          state?.link ?? false,
          editLink,
        )}
        {button("x", "⌫", tr("Clear formatting"), false, () =>
          chain()?.unsetAllMarks().clearNodes().run(),
        )}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
