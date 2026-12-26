/**
 * @vitest-environment node
 *
 * A Server Action rejects when the request never completes (a deploy, a dropped network), and a
 * bare `void action().then(…)` then leaves the screen lying: a dragged cloud that was never saved,
 * a button that stays busy for ever. This reads the source and refuses an unguarded call.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOTS = ["src/components", "src/hooks"];

/**
 * Local helpers that wrap the thunk they are given in `safeAction` or a try/catch themselves, so
 * `run(() => action())` is guarded.
 */
const GUARDED_RUNNERS = new Set(["safeAction", "run", "write"]);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.") ? [full] : [];
  });

/** The Server Actions a file imports as values (types and components aside). */
function importedActions(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = (statement.moduleSpecifier as ts.StringLiteral).text;
    const bindings = statement.importClause?.namedBindings;
    if (!from.startsWith("@/actions/") || bindings === undefined) continue;
    if (statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    if (!ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (!element.isTypeOnly && /^[a-z]/.test(element.name.text)) names.add(element.name.text);
    }
  }
  return names;
}

function isGuarded(call: ts.Node): boolean {
  let child: ts.Node = call;
  for (let node = call.parent; node !== undefined; child = node, node = node.parent) {
    if (ts.isTryStatement(node) && node.tryBlock === child && node.catchClause) return true;
    if (
      ts.isCallExpression(node) &&
      node.arguments.includes(child as ts.Expression) &&
      ts.isIdentifier(node.expression) &&
      GUARDED_RUNNERS.has(node.expression.text)
    ) {
      return true;
    }
  }
  return false;
}

describe("Server Action calls in the browser", () => {
  it("are all inside safeAction or a try/catch", () => {
    const bare: string[] = [];
    for (const file of ROOTS.flatMap(files)) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const actions = importedActions(source);
      if (actions.size === 0) continue;
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          actions.has(node.expression.text) &&
          !isGuarded(node)
        ) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          bare.push(`${file}:${line + 1} ${node.expression.text}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(bare).toEqual([]);
  });
});
