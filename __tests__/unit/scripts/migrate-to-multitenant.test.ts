// @jest-environment node
/**
 * `scripts/migrate-to-multitenant.js` — the multi-tenant BOOTSTRAP the compose
 * `migrate` step runs on EVERY deploy (prod fixes 2026-12-07, F-1′ / F-5(a);
 * Kris K-1 "create only, never add users").
 *
 * The old script upserted EVERY user (soft-deleted ones included) into the
 * "default" company, creating it when missing, so a deleted Default Company and
 * every removed membership came back on the next deploy. Pinned here:
 *   - an empty companies table gets the Default Company, exactly once;
 *   - any company present (with or without slug "default") -> nothing created;
 *   - the script never touches a user or a membership (any model but `company`,
 *     any company method but count/create, any raw/transaction call is recorded);
 *   - ONE stable marker line, counts only;
 *   - a second run converges;
 *   - importing runs nothing; direct execution runs it, and a failure exits 1.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Importing the script must never construct a client (only direct execution does).
const mockPrismaClientCtor = jest.fn();
jest.mock("@prisma/client", () => ({
  PrismaClient: function PrismaClient() {
    mockPrismaClientCtor();
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const script = require("../../../scripts/migrate-to-multitenant.js");
const { bootstrap, DEFAULT_COMPANY_NAME, DEFAULT_COMPANY_SLUG } = script;

const SCRIPT_PATH = path.resolve(__dirname, "../../../scripts/migrate-to-multitenant.js");
const MARKER = /^\[multitenant-bootstrap\] v2 companies=(\d+) created=([01]) memberships_written=0$/;

type Company = { name: string; slug: string };

/**
 * An in-memory client whose every property access is recorded. `company.count`
 * and `company.create` work against `rows`; anything else the script reaches
 * for (a `user` / `userCompany` method, `$transaction`, `$executeRaw`, another
 * company method) is a recorded jest.fn, so the tests can assert it was never
 * touched — let alone called.
 */
function fakeClient(rows: Company[]) {
  const touched: string[] = [];
  const company = {
    count: jest.fn(async () => rows.length),
    create: jest.fn(async ({ data }: { data: Company }) => {
      rows.push({ ...data });
      return { id: `co-${rows.length}`, ...data };
    }),
  };
  const companyProxy = new Proxy(company as Record<string, unknown>, {
    get(target, prop) {
      if (typeof prop === "string") touched.push(`company.${prop}`);
      if (typeof prop === "string" && !(prop in target)) target[prop] = jest.fn();
      return target[prop as string];
    },
  });
  const others: Record<string, unknown> = {};
  const client = new Proxy(others, {
    get(target, prop) {
      if (prop === "then") return undefined; // not a thenable
      if (typeof prop === "string") touched.push(prop);
      if (prop === "company") return companyProxy;
      if (typeof prop === "string" && !(prop in target)) {
        // A model or a $-method: every method on it is a recorded jest.fn.
        target[prop] = new Proxy(jest.fn(), {
          get(fn, method) {
            if (typeof method === "string") touched.push(`${String(prop)}.${method}`);
            return (fn as unknown as Record<string, unknown>)[method as string] ?? jest.fn();
          },
        });
      }
      return target[prop as string];
    },
  });
  return { client, company, touched };
}

let logSpy: jest.SpyInstance;

beforeEach(() => {
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
});

const markerLines = () =>
  logSpy.mock.calls.map((c) => c.map(String).join(" ")).filter((l) => l.startsWith("[multitenant-bootstrap]"));

describe("bootstrap(prisma)", () => {
  test("importing the script constructs no client and runs nothing", () => {
    expect(typeof bootstrap).toBe("function");
    expect(mockPrismaClientCtor).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  test("an empty companies table -> creates the Default Company once", async () => {
    const rows: Company[] = [];
    const { client, company } = fakeClient(rows);

    const result = await bootstrap(client);

    expect(company.create).toHaveBeenCalledTimes(1);
    expect(company.create).toHaveBeenCalledWith({
      data: { name: "Default Company", slug: "default" },
    });
    expect(DEFAULT_COMPANY_NAME).toBe("Default Company");
    expect(DEFAULT_COMPANY_SLUG).toBe("default");
    expect(rows).toEqual([{ name: "Default Company", slug: "default" }]);
    expect(result).toEqual({ companies: 1, created: 1, membershipsWritten: 0 });
    expect(markerLines()).toEqual([
      "[multitenant-bootstrap] v2 companies=1 created=1 memberships_written=0",
    ]);
  });

  test.each([
    ["the default company only", [{ name: "Default Company", slug: "default" }]],
    ["companies WITHOUT a default (an admin deleted it)", [
      { name: "Advanced Research", slug: "advanced-research" },
      { name: "Awake", slug: "awake" },
    ]],
    ["companies including the default", [
      { name: "Advanced Research", slug: "advanced-research" },
      { name: "Default Company", slug: "default" },
    ]],
  ])("%s -> creates nothing", async (_label, existing) => {
    const rows: Company[] = existing.map((c) => ({ ...c }));
    const { client, company } = fakeClient(rows);

    const result = await bootstrap(client);

    expect(company.create).not.toHaveBeenCalled();
    expect(rows).toEqual(existing);
    expect(result).toEqual({ companies: existing.length, created: 0, membershipsWritten: 0 });
    expect(markerLines()).toEqual([
      `[multitenant-bootstrap] v2 companies=${existing.length} created=0 memberships_written=0`,
    ]);
  });

  test.each([
    ["an empty database", [] as Company[]],
    ["a database with companies", [{ name: "Awake", slug: "awake" }]],
  ])("%s: never touches users, memberships, raw SQL or a transaction", async (_label, existing) => {
    const { client, touched } = fakeClient(existing.map((c) => ({ ...c })));

    await bootstrap(client);

    // The ONLY surface the script may reach is company.count / company.create.
    expect(touched.every((t) => ["company", "company.count", "company.create"].includes(t))).toBe(true);
    expect(touched.filter((t) => /^user/i.test(t))).toEqual([]);
    expect(touched.filter((t) => t.startsWith("$"))).toEqual([]);
  });

  test("a second run converges: one create in total, the second run writes nothing", async () => {
    const rows: Company[] = [];
    const { client, company } = fakeClient(rows);

    const first = await bootstrap(client);
    const second = await bootstrap(client);

    expect(first).toEqual({ companies: 1, created: 1, membershipsWritten: 0 });
    expect(second).toEqual({ companies: 1, created: 0, membershipsWritten: 0 });
    expect(company.create).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    expect(markerLines()).toEqual([
      "[multitenant-bootstrap] v2 companies=1 created=1 memberships_written=0",
      "[multitenant-bootstrap] v2 companies=1 created=0 memberships_written=0",
    ]);
  });

  test("a failing count rejects and creates nothing (the caller sets the exit code)", async () => {
    const { client, company } = fakeClient([]);
    company.count.mockRejectedValueOnce(new Error("db down"));

    await expect(bootstrap(client)).rejects.toThrow("db down");
    expect(company.create).not.toHaveBeenCalled();
    expect(markerLines()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Direct execution (the compose `migrate` step: `node scripts/migrate-to-multitenant.js`).
// A preload stubs `@prisma/client` in the child process, so no database is reached.
// ---------------------------------------------------------------------------
describe("direct execution", () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multitenant-bootstrap-"));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Run the script as main with a stub client; `mode` picks the stub's behaviour. */
  function runAsMain(mode: "empty" | "has-companies" | "fail") {
    const preload = path.join(dir, `stub-prisma-${mode}.js`);
    fs.writeFileSync(
      preload,
      `
const Module = require("module");
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@prisma/client") {
    class PrismaClient {
      constructor() {
        this.company = {
          count: async () => {
            if (${JSON.stringify(mode)} === "fail") throw new Error("stub: db unreachable");
            return ${JSON.stringify(mode)} === "empty" ? 0 : 2;
          },
          create: async ({ data }) => { process.stdout.write("STUB create " + JSON.stringify(data) + "\\n"); return data; },
        };
      }
      async $disconnect() { process.stdout.write("STUB disconnect\\n"); }
    }
    return { PrismaClient };
  }
  return original.apply(this, arguments);
};
`
    );
    // The child's DATABASE_URL is an UNROUTABLE one, set rather than deleted: an
    // unset variable lets a client loader fall back to the repo `.env`, so if the
    // script ever builds its client some other way than through the stub, it
    // fails to connect instead of reaching a real database (FR1, PF-CR-3).
    const env = { ...process.env, DATABASE_URL: "mysql://x:x@127.0.0.1:1/none" };
    return spawnSync(process.execPath, ["--require", preload, SCRIPT_PATH], {
      encoding: "utf8",
      env,
      timeout: 30_000,
    });
  }

  test("empty -> creates, prints the marker, disconnects, exits 0", () => {
    const res = runAsMain("empty");
    expect(res.status).toBe(0);
    const lines = res.stdout.trim().split("\n");
    expect(lines).toEqual([
      'STUB create {"name":"Default Company","slug":"default"}',
      "[multitenant-bootstrap] v2 companies=1 created=1 memberships_written=0",
      "STUB disconnect",
    ]);
    expect(lines.filter((l) => MARKER.test(l))).toHaveLength(1);
  });

  test("companies present -> no create, the marker, exits 0", () => {
    const res = runAsMain("has-companies");
    expect(res.status).toBe(0);
    expect(res.stdout.trim().split("\n")).toEqual([
      "[multitenant-bootstrap] v2 companies=2 created=0 memberships_written=0",
      "STUB disconnect",
    ]);
  });

  test("a failed run exits 1 (blocks the app), prints no marker, still disconnects", () => {
    const res = runAsMain("fail");
    expect(res.status).toBe(1);
    expect(res.stdout).not.toMatch(/\[multitenant-bootstrap\]/);
    expect(res.stdout).toMatch(/STUB disconnect/);
    expect(res.stderr).toMatch(/Multi-tenant bootstrap failed/);
  });
});
