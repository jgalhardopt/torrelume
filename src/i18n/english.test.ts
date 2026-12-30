/**
 * @vitest-environment node
 *
 * The source language is English; Portuguese lives in `./messages/<area>.pt.json`. These checks read
 * the source as a syntax tree and fail when
 *
 *   - a string or JSX text looks Portuguese (it would show as it is in an English instance);
 *   - "pt-PT" or "Europe/Lisbon" is written in code instead of `langTag()` / `timeZone()`;
 *   - a `tr("…")` has no Portuguese message, or a message has no `tr("…")`.
 *
 * Run them alone with `npm run i18n:check`. A name that has to stay Portuguese (a route, a stored
 * value) goes into `CODE_VALUES`, or into `ALLOWED` for one file, with the reason.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/* -------------------------------------------------------------------------- */
/* What is checked                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Areas whose clean-up is still in progress: their files are read (their `tr` calls count as uses)
 * but not judged. Empty this list when they are done; it must end empty.
 */
const PENDING: readonly string[] = [];

/**
 * Tests and sample data are written for the Portuguese instance; `*.pt.ts`, `lang/pt.ts` and
 * `numbers-pt.ts` are its long texts and its spoken language. The demo's invented content is written
 * in both languages side by side.
 */
const EXEMPT =
  /\.(test|spec|pt)\.tsx?$|(^|\/)([\w-]*fixtures|[\w-]*memory-(repository|store)|numbers-pt|lang\/pt)\.tsx?$|\/__fixtures__\/|^src\/(i18n|test)\/|^src\/lib\/db\/types\.ts$|^src\/lib\/demo\/(atlas\.ts$|seed\/)/;

/** Routes, ids and stored values that are Portuguese words. They are never shown. */
const CODE_VALUES: readonly RegExp[] = [
  /^\/?(sala|lista|sentinela|correio|calendario|contactos|chamadas)([/?#].*)?$/,
  /^\/(contactos\/organizacoes|atlas\/chamadas)([/?#].*)?$/,
  /^\/atlas\?ligar=1$/,
  /^owner$/,
  // Test ids, channels and storage keys.
  /^(torrelume:)?(sala|sentinela)([-_][\w-]*)?$/,
  /^torrelume:conversas:$/,
  // Query values and parameters: `?vista=semana`, `?ver=pessoas`, `?ligar=1`.
  /^(semana|vista|pessoas|ligar)$/,
];

/** The voice tools: names, arguments and choices are stored with each call and confirmation. */
const TOOL_WORD = /^[a-z]+$/;

/** A file or a directory, with the reason. */
const ALLOWED: readonly (readonly [prefix: string, patterns: readonly RegExp[]])[] = [
  // What people write after a figure, in both languages: a table of words to find, never shown.
  ["src/lib/money/amounts.ts", [/eur\(\?:os\?\)\?\|usd/, /mil\(\?:h/]],
  // `?dias=30` is in bookmarks and in the manual.
  ["src/lib/analytics/window.ts", [/^dias$/]],
  // Portuguese words an agent may send as an approval option.
  ["src/components/approvals/options.ts", [/^(aprovar|sim|rejeitar|não|responder)$/]],
  // Every table of month and day names holds both languages.
  ["src/lib/calendar/view.ts", [/^janeiro fevereiro /, /^dom seg /, /^Domingo Segunda-feira /]],
  // A role is free text, stored as it was typed: both languages count as the client.
  ["src/lib/crm/seguimentos.ts", [/^cliente$/]],
  // The same value as a column default, which the demo's store copies.
  ["src/lib/demo/store/schema.ts", [/^cliente$/]],
  // The model's JSON keys for a transcript summary.
  ["src/lib/crm/transcript.ts", [/^\{"assunto":/]],
  ["src/components/crm/TranscriptCallForm.tsx", [/^(assunto|falou)$/]],
  // The HTML element.
  ["src/lib/mail/", [/^em$/]],
  ["src/lib/voice/", [TOOL_WORD, /^<<<FILTROS$/, /^FILTROS>>>$/]],
  // English sentences that name an argument or a choice of a tool.
  [
    "src/lib/voice/tools/registry.ts",
    [/^Changes fields of a task \(null removes projeto\/responsavel\)/, /only with permitir$/],
  ],
  ["src/lib/voice/instruction.ts", [/^Rules: - Reading \(resumo_do_dia, /]],
  ["src/lib/voice/summary-llm.ts", [/^summary without resumo$/]],
  ["src/lib/voice/summary.ts", [/^Reply only with JSON: \{"resumo"/, /'texto não guardado'$/]],
  // The marker a call leaves in place of mail text: a database function checks this very form.
  ["src/lib/voice/redact.ts", [/texto não guardado/, /^\[Atlas leu$/, /^\^\\\[Atlas leu /]],
];

/* -------------------------------------------------------------------------- */
/* Reading the source                                                          */
/* -------------------------------------------------------------------------- */

const SRC = "src";
const MESSAGES = "src/i18n/messages";

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });

const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

const sources = walk(SRC)
  .filter((file) => !/\.(test|spec)\.tsx?$/.test(file))
  .map((file) => ({ file, tree: parse(file) }));

const startsWithAny = (file: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => file.startsWith(prefix));

const isJudged = (file: string): boolean => !EXEMPT.test(file) && !startsWithAny(file, PENDING);

const at = (tree: ts.SourceFile, node: ts.Node): string =>
  `${tree.fileName}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`;

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

type Table = Readonly<Record<string, string>>;

const tables: Readonly<Record<string, Table>> = Object.fromEntries(
  readdirSync(MESSAGES)
    .filter((name) => name.endsWith(".pt.json"))
    .map((name) => [
      name.replace(".pt.json", ""),
      JSON.parse(readFileSync(path.join(MESSAGES, name), "utf8")) as Table,
    ]),
);

/** The words of a text, without placeholders, paths, `snake_case` names and tokens with digits. */
const words = (text: string): string[] =>
  text
    .replace(/\{\w+\}/g, " ")
    .replace(/(^|[\s"'(])\/[\w/?=&#-]+/g, " ")
    .toLowerCase()
    .match(/[a-z0-9_à-öø-ÿ]+/g)
    ?.filter((word) => !/[\d_]/.test(word)) ?? [];

/* -------------------------------------------------------------------------- */
/* Portuguese in the code                                                      */
/* -------------------------------------------------------------------------- */

/** Common Portuguese words: always Portuguese, even if one slips into an English key. */
const COMMON =
  "ainda ao aos após assunto até cada comando como contacto corpo correio da das de decidir dia dos ela ele em entre esta este está foi guardado hoje há isto já ler mais mas mensagem minutos nada nas nem nenhum nenhuma nos não onde ontem ou para pela pelo pendentes perguntar permitir por porque procurar projeto quando que quem resumo sem ser seu sua só também tarefas tem teu texto todas todos tua tudo uma";

/** Words of the Portuguese messages that are also English, a file format or a CSS value. */
const ALSO_ENGLISH = "ai base com docs executor local logo nota site sites total um";

/**
 * Portuguese vocabulary: the common words plus every word of the messages that no English key uses.
 * It grows with the translations, so a new label is recognised as soon as its neighbours are.
 */
const vocabulary: ReadonlySet<string> = (() => {
  const english = new Set(ALSO_ENGLISH.split(" "));
  const portuguese = new Set<string>();
  for (const table of Object.values(tables)) {
    for (const key of Object.keys(table)) for (const word of words(key)) english.add(word);
  }
  for (const table of Object.values(tables)) {
    for (const [key, text] of Object.entries(table)) {
      if (key === text) continue;
      for (const word of words(text)) {
        if (word.length > 2 && !english.has(word)) portuguese.add(word);
      }
    }
  }
  for (const word of COMMON.split(" ")) portuguese.add(word);
  return portuguese;
})();

const ACCENTED = /[à-öø-ÿ]/i;
/** A connector on its own (" e ", " ou "), glued between two values. */
const CONNECTOR = /^\s+(e|ou|a|à|às|ao)\s+$|(^|[\s,])e (o|a|os|as)\s/;

const looksPortuguese = (text: string): boolean =>
  CONNECTOR.test(text) || words(text).some((word) => ACCENTED.test(word) || vocabulary.has(word));

/** Attributes that hold code, never text. */
const CODE_ATTRIBUTE = /^(className|id|href|key|htmlFor|data-.+)$/;

const literalText = (node: ts.Node): string | null =>
  ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)
    ? node.text
    : null;

/** Every string and JSX text of a file, without import paths and code attributes. */
function eachText(tree: ts.SourceFile, visit: (text: string, node: ts.Node) => void): void {
  const step = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isJsxAttribute(node) && CODE_ATTRIBUTE.test(node.name.getText(tree))) return;
    const text = literalText(node);
    if (text !== null) visit(text, node);
    ts.forEachChild(node, step);
  };
  step(tree);
}

function portugueseIn(tree: ts.SourceFile): string[] {
  const allowed = [
    ...CODE_VALUES,
    ...ALLOWED.flatMap(([prefix, patterns]) => (tree.fileName.startsWith(prefix) ? patterns : [])),
  ];
  const found: string[] = [];
  eachText(tree, (text, node) => {
    const flat = text.replace(/\s+/g, " ");
    if (!looksPortuguese(text) || allowed.some((pattern) => pattern.test(flat.trim()))) return;
    found.push(`${at(tree, node)} ${JSON.stringify(flat.slice(0, 80))}`);
  });
  return found;
}

const snippet = (code: string): string[] =>
  portugueseIn(
    ts.createSourceFile("snippet.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
  );

describe("the source is English", () => {
  it("has no Portuguese strings outside the message files", () => {
    const found = sources
      .filter(({ file }) => isJudged(file))
      .flatMap(({ tree }) => portugueseIn(tree));
    expect(found).toEqual([]);
  });

  it("takes the language and the time zone from the instance", () => {
    const found: string[] = [];
    for (const { file, tree } of sources) {
      // The calendar file ships Lisbon's own VTIMEZONE block, by name.
      if (!isJudged(file) || file === "src/lib/calendar/ics.ts") continue;
      eachText(tree, (text, node) => {
        if (/^(pt-PT|Europe\/Lisbon)$/.test(text)) found.push(`${at(tree, node)} ${text}`);
      });
    }
    expect(found).toEqual([]);
  });

  // What the first pass missed: lone lower-case words, word tables, glued connectors.
  it.each([
    'const PHASE = { idea: "ideia", paused: "pausado" };',
    'const FIELD = { deadline_at: "prazo", status: "estado", result_md: "resultado" };',
    'const verb = { deleted: "eliminou", archived: "arquivou" };',
    'parts.join(" e ")',
    "<p>, e o kit novo</p>",
    "`há ${span}`",
    '`${n} tarefa${n === 1 ? "" : "s"}`',
    "<p>Ainda nada aqui</p>",
    '<input placeholder="Pesquisar" />',
  ])("would catch %s", (code) => {
    expect(snippet(code)).not.toEqual([]);
  });

  it.each([
    '<div className="text-base" data-testid="sala-grid" />',
    'redirect("/sala"); const id = "sentinela";',
    '`https://example.com/${id}`; "admin@example.com";',
    "<p>Save the task and add a note to the base project</p>",
  ])("lets %s through", (code) => {
    expect(snippet(code)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Keys and messages                                                           */
/* -------------------------------------------------------------------------- */

interface Use {
  readonly where: string;
  readonly area: string;
  readonly key: string;
  readonly context: string | undefined;
}

/** The values an argument can take: literals and conditionals of literals; `null` if not known. */
function possibleValues(node: ts.Expression | undefined): (string | undefined)[] | null {
  if (node === undefined) return [undefined];
  if (ts.isParenthesizedExpression(node)) return possibleValues(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isIdentifier(node) && node.text === "undefined") return [undefined];
  if (ts.isConditionalExpression(node)) {
    const yes = possibleValues(node.whenTrue);
    const no = possibleValues(node.whenFalse);
    return yes === null || no === null ? null : [...yes, ...no];
  }
  return null;
}

/** The local names of `tr` in a file, each with its area. */
function translators(tree: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const area = /^@\/i18n\/([\w-]+)$/.exec(
      (statement.moduleSpecifier as ts.StringLiteral).text,
    )?.[1];
    const bindings = statement.importClause?.namedBindings;
    if (area === undefined || !(area in tables) || bindings === undefined) continue;
    if (!ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if ((element.propertyName ?? element.name).text === "tr") names.set(element.name.text, area);
    }
  }
  return names;
}

const uses: Use[] = [];
const dynamic: string[] = [];
for (const { file, tree } of sources) {
  const names = translators(tree);
  if (names.size === 0) continue;
  const step = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const area = names.get(node.expression.text);
      if (area !== undefined) {
        const keys = possibleValues(node.arguments[0]);
        const contexts = possibleValues(node.arguments[2]);
        if (keys === null || contexts === null || keys.includes(undefined)) {
          if (isJudged(file)) dynamic.push(at(tree, node));
        } else {
          for (const key of keys) {
            for (const context of contexts) {
              uses.push({ where: at(tree, node), area, key: key as string, context });
            }
          }
        }
      }
    }
    ts.forEachChild(node, step);
  };
  step(tree);
}

/** The message a use reads, by the rule of `createTranslator`; `null` when there is none. */
function messageKey({ area, key, context }: Use): string | null {
  const table = tables[area] ?? {};
  if (context !== undefined && Object.hasOwn(table, `${key}|${context}`))
    return `${key}|${context}`;
  return Object.hasOwn(table, key) ? key : null;
}

const placeholders = (text: string): string =>
  [...new Set(text.match(/\{\w+\}/g) ?? [])]
    .filter((name) => !/^\{(owner|Owner|app)\}$/.test(name))
    .sort()
    .join(" ");

/** The Portuguese form is built from other values (numbers instead of a month's name). */
const OTHER_PLACEHOLDERS: ReadonlySet<string> = new Set([
  "[calendar] {day} {month}",
  "[mail] {date}, {time}",
]);

describe("messages", () => {
  it("are looked up by literal keys, so this check can see them", () => {
    expect(dynamic).toEqual([]);
  });

  it("exist for every tr() call", () => {
    const missing = uses
      .filter((use) => isJudged(use.where.replace(/:\d+$/, "")) && messageKey(use) === null)
      .map(({ where, area, key }) => `${where} [${area}] ${JSON.stringify(key)}`);
    expect(missing).toEqual([]);
  });

  it("are all used", () => {
    const used = new Set(uses.map((use) => `${use.area}:${messageKey(use) ?? ""}`));
    const unused = Object.entries(tables).flatMap(([area, table]) =>
      Object.keys(table)
        .filter((key) => !used.has(`${area}:${key}`))
        .map((key) => `[${area}] ${JSON.stringify(key)}`),
    );
    // Areas in progress share the message files, so leftovers are only judged once none is.
    if (PENDING.length === 0) expect(unused).toEqual([]);
    else if (unused.length > 0) console.info(`i18n: ${unused.length} unused\n${unused.join("\n")}`);
  });

  it("keep the placeholders of their key, and appear once per file", () => {
    const wrong: string[] = [];
    for (const [area, table] of Object.entries(tables)) {
      for (const [key, text] of Object.entries(table)) {
        const id = `[${area}] ${key}`;
        if (placeholders(key) !== placeholders(text) && !OTHER_PLACEHOLDERS.has(id)) wrong.push(id);
      }
      const raw = readFileSync(path.join(MESSAGES, `${area}.pt.json`), "utf8");
      const lines = raw.match(/^ {2}"(?:[^"\\]|\\.)*":/gm) ?? [];
      if (lines.length !== Object.keys(table).length) wrong.push(`[${area}] a key is there twice`);
    }
    expect(wrong).toEqual([]);
  });
});
