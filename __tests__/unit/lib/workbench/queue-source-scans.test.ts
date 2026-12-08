/**
 * @jest-environment node
 *
 * Facelift F3 S1 — the SOURCE pins on the To pack queue, read by
 * TypeScript's own parser (syntax only: no type-check, no module load), so no
 * mock and no import graph can talk them out of their answer, and a comment
 * that names a forbidden call is not a call.
 *
 *   1. READ-ONLY (spec I4, plan M1-6): `lib/workbench/queue.ts` and
 *      `app/api/workbench/queue/route.ts` (and the pure modules they stand on)
 *      contain no Prisma write call, in any spelling the parser can see:
 *      `x.model.update(`, `x["model"]["deleteMany"](`, `x.model?.upsert(`,
 *      `(x.model as any).create(`, `x.$executeRaw\`…\``,
 *      `x.$executeRawUnsafe(`, `x.$queryRawUnsafe(`.
 *   2. THE INJECTED CLIENT (plan REV 3, R2-1): `lib/workbench/queue.ts` has
 *      no VALUE import of `@/lib/prisma` (a default, named, namespace or bare
 *      import, a `require`, a dynamic `import()`, a re-export, or a relative
 *      path that lands on `lib/prisma`). A type-only import is not a value
 *      import. So every database read the core makes rides the client it was
 *      handed.
 *   3. OWED HAS ONE OWNER (F3 S1R-a, plan Invariants, F11 as REV 2.1 FV-5):
 *      across `lib/`, `components/`, `hooks/`, `app/` and `types/`, outside
 *      `lib/reconciliation/order-deduction-state.ts`, every `owedUnits:`
 *      value is a plain property access ending in `.owedUnits` (carried, never
 *      computed), or the literal `null` inside `UNKNOWN_DEDUCTION`; and
 *      nothing assigns to an `owedUnits` member. Tests and fixtures are not
 *      scanned.
 *
 * F3 S1R-b (plan R2-14(a), REV 2.1 FV-7): the explain read
 * (`lib/workbench/explain.ts`), its route, the shared read budget
 * (`lib/workbench/read-budget.ts`) and `types/workbench-explain.ts` join scan
 * 1, and the explain core joins scan 2 with its route as the positive control.
 *
 * Each scan is proved by inline INVERSION fixtures (lessons 23 and 28): a
 * string that SHOULD trip it, and does. They are strings nobody can delete by
 * accident, unlike a file in the tree.
 *
 * RESIDUALS, stated: an ALIAS (`const d = tx.externalOrder; d.update(…)`) is
 * caught only because the method name is the token; a method name assembled at
 * runtime (`tx.externalOrder[op](…)`) is not seen, and neither is a write made
 * by a module these files import (the reconciliation readers carry their own
 * textual write gate, `__tests__/unit/lib/reconciliation/read-path-isolation.test.ts`).
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = process.cwd();

function parse(rel: string, text: string): ts.SourceFile {
  const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
}

function source(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

/** Strip the wrappers that change nothing at runtime: parens, `as`, `satisfies`, `!`, `<T>x`. */
function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeAssertionExpression(e)
    ) {
      e = e.expression;
      continue;
    }
    if (ts.isExpressionWithTypeArguments(e)) {
      e = e.expression;
      continue;
    }
    return e;
  }
}

/** The member name a callee or tag ends in, read through `.x` and `["x"]`; null when not a literal. */
function memberName(expr: ts.Expression): string | null {
  const e = unwrap(expr);
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  if (ts.isElementAccessExpression(e)) {
    const arg = unwrap(e.argumentExpression);
    if (ts.isStringLiteralLike(arg)) return arg.text;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. No Prisma write call
// ---------------------------------------------------------------------------

/** Every Prisma method that can write, the toolsuite gate's set plus Prisma 6's `…AndReturn` forms. */
const WRITE_METHODS: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
  "$executeRaw",
  "$executeRawUnsafe",
  "$queryRawUnsafe",
  "$runCommandRaw",
]);

function writeCalls(rel: string, text: string): string[] {
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = memberName(node.expression);
      if (name !== null && WRITE_METHODS.has(name)) hits.push(`${name}(`);
    } else if (ts.isTaggedTemplateExpression(node)) {
      const name = memberName(node.tag);
      if (name !== null && WRITE_METHODS.has(name)) hits.push(`${name}\``);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(rel, text));
  return hits;
}

const READ_ONLY_FILES = [
  "lib/workbench/queue.ts",
  "app/api/workbench/queue/route.ts",
  "lib/workbench/order-status.ts",
  "lib/workbench/to-pack-copy.ts",
  "lib/reconciliation/order-deduction-state.ts",
  "types/workbench-queue.ts",
  // F3 S1R-b (plan R2-14(a), REV 2.1 FV-7): the explain read, its route, the
  // shared read budget and the explain wire types.
  "lib/workbench/explain.ts",
  "lib/workbench/read-budget.ts",
  "app/api/workbench/explain/route.ts",
  "types/workbench-explain.ts",
  // Undo fulfilment M1a (plan 2026-12-07 REV 1.4, U-1): the undo read, its
  // route and its wire types.
  "lib/orders/undo-fulfilment.ts",
  "app/api/orders/[orderId]/undo-fulfilment/route.ts",
  "types/undo-fulfilment.ts",
];

describe("I4 — the queue core and its route make no Prisma write call (parser scan)", () => {
  it.each(READ_ONLY_FILES)("%s has none", (rel) => {
    const text = source(rel);
    expect(text.length).toBeGreaterThan(500); // the scan read the real file, not nothing
    expect(writeCalls(rel, text)).toEqual([]);
  });

  describe("inversion fixtures: each spelling trips the scan", () => {
    it.each([
      ["a delegate update", "await tx.externalOrder.update({ where: { id }, data: {} });", ["update("]],
      ["a createMany on the injected client", "await client.inventory_logs.createMany({ data: [] });", ["createMany("]],
      ["element access, both levels", 'await tx["externalOrder"]["deleteMany"]();', ["deleteMany("]],
      ["an optional chain", "await tx.product?.upsert({});", ["upsert("]],
      ["through a cast", "await (client.externalOrder as any).delete({ where: { id } });", ["delete("]],
      ["a raw tagged template", "await client.$executeRaw`UPDATE external_orders SET x = 1`;", ["$executeRaw`"]],
      ["a raw unsafe call", "await tx.$executeRawUnsafe('DELETE FROM x');", ["$executeRawUnsafe("]],
      ["an unsafe query (it can write)", "await tx.$queryRawUnsafe('UPDATE x SET y = 1');", ["$queryRawUnsafe("]],
      ["the AndReturn form", "await tx.externalOrder.updateManyAndReturn({ data: {} });", ["updateManyAndReturn("]],
      ["with type arguments", "await tx.externalOrder.update<Prisma.X>({});", ["update("]],
    ])("%s", (_label, fixture, expected) => {
      expect(writeCalls("fixture.ts", fixture)).toEqual(expected);
    });
  });

  describe("and reads stay quiet", () => {
    it.each([
      ["a findMany", "await client.externalOrder.findMany({ where: {} });"],
      ["a $queryRaw object form", "await tx.$queryRaw(deductedSideSql(ids));"],
      ["a $transaction", "await client.$transaction(async (tx) => tx.externalOrder.findUnique({}));"],
      ["a comment", "// tx.externalOrder.update({}) would be a write\nconst x = 1;"],
      ["a string", 'const s = "client.$executeRaw and .delete(";'],
    ])("%s", (_label, fixture) => {
      expect(writeCalls("fixture.ts", fixture)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// 2. No value import of the singleton
// ---------------------------------------------------------------------------

const SINGLETON = "lib/prisma";

/** Where a module specifier lands, repo-relative and extension-free; null for packages. */
function resolveSpecifier(fromRel: string, specifier: string): string | null {
  let target: string;
  if (specifier.startsWith("@/")) target = specifier.slice(2);
  else if (specifier.startsWith(".")) target = path.posix.join(path.posix.dirname(fromRel), specifier);
  else return null;
  return path.posix.normalize(target).replace(/\.(ts|tsx|js|mjs|cjs)$/, "").replace(/\/index$/, "");
}

function isSingleton(fromRel: string, node: ts.Expression | undefined): boolean {
  return node !== undefined && ts.isStringLiteralLike(node) && resolveSpecifier(fromRel, node.text) === SINGLETON;
}

function singletonValueImports(rel: string, text: string): string[] {
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isSingleton(rel, node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)));
      if (!typeOnly) hits.push("import");
    } else if (ts.isExportDeclaration(node) && isSingleton(rel, node.moduleSpecifier)) {
      if (!node.isTypeOnly) hits.push("export from");
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference;
      if (!node.isTypeOnly && ts.isExternalModuleReference(ref) && isSingleton(rel, ref.expression)) {
        hits.push("import = require");
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      if ((isRequire || isDynamicImport) && isSingleton(rel, node.arguments[0])) {
        hits.push(isRequire ? "require" : "import()");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(rel, text));
  return hits;
}

describe("R2-1 — the queue core never value-imports the Prisma singleton (parser scan)", () => {
  const CORE = "lib/workbench/queue.ts";

  it("lib/workbench/queue.ts has no value import of @/lib/prisma", () => {
    const text = source(CORE);
    expect(text.length).toBeGreaterThan(500);
    expect(singletonValueImports(CORE, text)).toEqual([]);
  });

  it("the route DOES import it, which proves the scan reads real imports in real files", () => {
    const rel = "app/api/workbench/queue/route.ts";
    expect(singletonValueImports(rel, source(rel))).toEqual(["import"]);
  });

  // F3 S1R-b (plan R2-14(a)): the explain core rides its injected client too.
  it("lib/workbench/explain.ts has no value import of @/lib/prisma", () => {
    const rel = "lib/workbench/explain.ts";
    const text = source(rel);
    expect(text.length).toBeGreaterThan(500);
    expect(singletonValueImports(rel, text)).toEqual([]);
  });

  it("the explain route DOES import it (the explain core's positive control)", () => {
    const rel = "app/api/workbench/explain/route.ts";
    expect(singletonValueImports(rel, source(rel))).toEqual(["import"]);
  });

  // Undo fulfilment M1a (plan 2026-12-07 REV 1.4, U-1): the undo read and its
  // shared helper ride their injected client; the wire types import nothing.
  it.each(["lib/orders/undo-fulfilment.ts", "types/undo-fulfilment.ts"])(
    "%s has no value import of @/lib/prisma",
    (rel) => {
      const text = source(rel);
      expect(text.length).toBeGreaterThan(500);
      expect(singletonValueImports(rel, text)).toEqual([]);
    },
  );

  it("the undo-fulfilment route DOES import it (the undo core's positive control)", () => {
    const rel = "app/api/orders/[orderId]/undo-fulfilment/route.ts";
    expect(singletonValueImports(rel, source(rel))).toEqual(["import"]);
  });

  describe("inversion fixtures: each spelling trips the scan (as if written in the core)", () => {
    it.each([
      ["a default import", 'import prisma from "@/lib/prisma";', ["import"]],
      ["a renamed default", "import { default as db } from '@/lib/prisma';", ["import"]],
      ["a namespace import", 'import * as p from "@/lib/prisma";', ["import"]],
      ["a bare import", 'import "@/lib/prisma";', ["import"]],
      ["a mixed type and value import", 'import prisma, { type X } from "@/lib/prisma";', ["import"]],
      ["a relative path", 'import prisma from "../prisma";', ["import"]],
      ["a relative path with an extension", 'import prisma from "../prisma.ts";', ["import"]],
      ["a require", 'const p = require("@/lib/prisma");', ["require"]],
      ["a dynamic import", 'const p = await import("@/lib/prisma");', ["import()"]],
      ["a re-export", 'export { default } from "@/lib/prisma";', ["export from"]],
      ["import = require", 'import p = require("@/lib/prisma");', ["import = require"]],
    ])("%s", (_label, fixture, expected) => {
      expect(singletonValueImports(CORE, fixture)).toEqual(expected);
    });
  });

  describe("and what is not a value import stays quiet", () => {
    it.each([
      ["a type-only import", 'import type prisma from "@/lib/prisma";'],
      ["inline type-only names", 'import { type PrismaSingleton } from "@/lib/prisma";'],
      ["a type-only re-export", 'export type { X } from "@/lib/prisma";'],
      ["a comment", '// import prisma from "@/lib/prisma";\nconst x = 1;'],
      ["a string", 'const s = "@/lib/prisma";'],
      ["the generated client package", 'import { Prisma } from "@prisma/client";'],
      ["a different lib module", 'import { x } from "@/lib/prisma-helpers";'],
    ])("%s", (_label, fixture) => {
      expect(singletonValueImports(CORE, fixture)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Owed has one owner (F3 S1R-a; F11 as REV 2.1 FV-5)
// ---------------------------------------------------------------------------

const OWED = "owedUnits";
const OWNER = "lib/reconciliation/order-deduction-state.ts";
const OWED_SCAN_ROOTS = ["lib", "components", "hooks", "app", "types"];

/** Every .ts/.tsx file under the scan roots, repo-relative, the owner excluded. */
function owedScanFiles(): string[] {
  const files: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(REPO_ROOT, rel), { withFileTypes: true })) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(child);
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") && child !== OWNER) {
        files.push(child);
      }
    }
  };
  for (const root of OWED_SCAN_ROOTS) walk(root);
  return files.sort();
}

/** A property name's text: `owedUnits`, `"owedUnits"`, `["owedUnits"]`; null when computed from a non-literal. */
function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const expr = unwrap(name.expression);
    if (ts.isStringLiteralLike(expr)) return expr.text;
  }
  return null;
}

/** `a.owedUnits`, `a.b?.owedUnits`, `this.x.owedUnits`: a plain dotted chain of names ending in `.owedUnits`. */
function isPlainOwedRead(expr: ts.Expression): boolean {
  const e = unwrap(expr);
  if (!ts.isPropertyAccessExpression(e) || e.name.text !== OWED) return false;
  let base: ts.Expression = unwrap(e.expression);
  while (ts.isPropertyAccessExpression(base)) base = unwrap(base.expression);
  return ts.isIdentifier(base) || base.kind === ts.SyntaxKind.ThisKeyword;
}

/** True when `node` sits inside `const UNKNOWN_DEDUCTION = ...` (or a function of that name). */
function insideUnknownDeduction(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p !== undefined; p = p.parent) {
    if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p)) && p.name && ts.isIdentifier(p.name)) {
      if (p.name.text === "UNKNOWN_DEDUCTION") return true;
    }
  }
  return false;
}

const ASSIGNMENT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/** Every place in `text` that gives `owedUnits` a value it did not carry from the owner. */
function owedWrites(rel: string, text: string): string[] {
  const sf = parse(rel, text);
  const hits: string[] = [];
  const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && propertyNameText(node.name) === OWED) {
      const value = unwrap(node.initializer);
      const isNullInOwner = value.kind === ts.SyntaxKind.NullKeyword && insideUnknownDeduction(node);
      if (!isPlainOwedRead(value) && !isNullInOwner) hits.push(`${where(node)} owedUnits: ${value.getText(sf)}`);
    } else if (ts.isShorthandPropertyAssignment(node) && node.name.text === OWED) {
      hits.push(`${where(node)} { owedUnits } (a local, not the owner's figure)`);
    } else if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)) {
      if (memberName(node.left) === OWED) hits.push(`${where(node)} assigns .owedUnits`);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
      memberName(node.operand) === OWED
    ) {
      hits.push(`${where(node)} steps .owedUnits`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe("[F3 S1R-a] owed has one owner: nothing outside order-deduction-state.ts computes owedUnits (FV-5)", () => {
  it("the scan reads the real tree: every root, the queue among them, the owner left out", () => {
    const files = owedScanFiles();
    expect(files.length).toBeGreaterThan(300);
    for (const root of OWED_SCAN_ROOTS) expect(files.some((f) => f.startsWith(`${root}/`))).toBe(true);
    expect(files).toContain("lib/workbench/queue.ts");
    expect(files).not.toContain(OWNER);
    // The queue really does carry the figure, so the scan has a real case to pass.
    expect(source("lib/workbench/queue.ts")).toContain("owedUnits: deduction.owedUnits");
  });

  it("no file in scope gives owedUnits a value of its own", () => {
    const hits = owedScanFiles().flatMap((rel) => owedWrites(rel, source(rel)));
    expect(hits).toEqual([]);
  });

  describe("inversion fixtures: each spelling trips the scan", () => {
    it.each([
      ["arithmetic", "const row = { owedUnits: d.orderedUnits - d.takenUnits };"],
      ["a literal count", "const row = { owedUnits: 0 };"],
      ["a null outside UNKNOWN_DEDUCTION", "const fallback = { owedUnits: null };"],
      ["a conditional", "const row = { owedUnits: d === null ? null : d.owedUnits };"],
      ["a fallback", "const row = { owedUnits: d.owedUnits ?? 0 };"],
      ["a local, by shorthand", "const owedUnits = a - b; const row = { owedUnits };"],
      ["a quoted key", 'const row = { "owedUnits": a - b };'],
      ["a computed literal key", 'const row = { ["owedUnits"]: a - b };'],
      ["a call", "const row = { owedUnits: owedOf(d) };"],
      ["an element read", 'const row = { owedUnits: d["owedUnits"] };'],
      ["a member assignment", "row.deduction.owedUnits = 2;"],
      ["a compound assignment", "row.owedUnits += 1;"],
      ["an element assignment", 'row["owedUnits"] = 2;'],
      ["an increment", "row.owedUnits++;"],
      ["a property read off a call", "const row = { owedUnits: read().owedUnits };"],
    ])("%s", (_label, fixture) => {
      expect(owedWrites("fixture.ts", fixture)).toHaveLength(1);
    });
  });

  describe("and carrying or reading it stays quiet", () => {
    it.each([
      ["the queue's carry", "const row = { owedUnits: deduction.owedUnits };"],
      ["an optional chain", "const row = { owedUnits: reply.order?.deduction.owedUnits };"],
      ["through a cast", "const row = { owedUnits: (d as any).owedUnits };"],
      ["the owner's null, inside UNKNOWN_DEDUCTION", "export const UNKNOWN_DEDUCTION = (r: string) => ({ owedUnits: null });"],
      ["a read", "const n = d.owedUnits;"],
      ["a comparison", "if (d.owedUnits === null) return;"],
      ["destructuring", "const { owedUnits } = d;"],
      ["a renaming destructure", "const { owedUnits: owed } = d;"],
      ["a type", "type T = { owedUnits: number | null };"],
      ["an interface", "interface I { owedUnits?: number | null }"],
      ["a comment", "// const row = { owedUnits: a - b };\nconst x = 1;"],
      ["a string", 'const s = "owedUnits: a - b";'],
      ["a spread", "const row = { ...deduction };"],
    ])("%s", (_label, fixture) => {
      expect(owedWrites("fixture.ts", fixture)).toEqual([]);
    });
  });
});
