// Signed-out callers against SERVER ACTIONS.
//
// Server actions have no plain URL, so they cannot be called from the real-HTTP
// tests in tests/api/. Route handlers (signed-out 401s, tampered payloads) are
// covered there, over real HTTP, and are not repeated here.
//
// Scope: only actions that touch publishing, pricing, deletion or customer data.
//
// The database is a tripwire: any query at all is recorded, so "refused" means
// "refused before touching data", not just "returned an error".
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock(), signOut: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const dbCalls: string[] = [];
function tripwire(path: string[] = []): unknown {
  return new Proxy(function () {}, {
    get: (_t, prop) => (prop === "then" ? undefined : tripwire([...path, String(prop)])),
    apply: () => {
      dbCalls.push(path.join("."));
      return Promise.resolve(null);
    },
  });
}
vi.mock("@/lib/prisma", () => ({ getPrisma: () => tripwire() }));

import { deleteCatalogue, setCatalogueStatus } from "@/app/admin/actions";
import { createCatalogueWithProducts } from "@/app/admin/catalogues/actions";
import { saveLeadNotes, updateLeadStatus } from "@/app/admin/leads/actions";
import * as productActions from "@/app/admin/products/actions";

const ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  dbCalls.length = 0;
  authMock.mockResolvedValue(null); // signed out
});

describe("control: the tripwire really records queries", () => {
  it("a signed-in action reaches the database (so 'no queries' below is meaningful)", async () => {
    authMock.mockResolvedValue({ user: { id: "u", email: "a@b.c", role: "admin" } });
    await productActions.deleteProducts([ID]);
    expect(dbCalls.length).toBeGreaterThan(0);
  });
});

describe("signed-out callers are refused by every critical server action", () => {
  const actions: [string, () => Promise<unknown>][] = [
    ["setCatalogueStatus", () => setCatalogueStatus(ID, "published")],
    ["deleteCatalogue", () => deleteCatalogue(ID)],
    ["createCatalogueWithProducts", () =>
      createCatalogueWithProducts({ name: "Cat", slug: "cat", description: "", category: "", validUntil: null, banners: [], publish: false, productIds: [] })],
    ["updateLeadStatus", () => updateLeadStatus("ENQ-1", "won")],
    ["saveLeadNotes", () => saveLeadNotes("ENQ-1", "note")],
    ["updateProductPrices", () => productActions.updateProductPrices([{ id: ID, mrp: 10, offerPrice: 5 }])],
    ["deleteProducts", () => productActions.deleteProducts([ID])],
  ];

  it.each(actions)("%s returns an error and runs no query", async (_name, call) => {
    const result = (await call()) as { error?: string; ok?: boolean };
    expect(result).toHaveProperty("error");
    expect(result.ok).toBeUndefined();
    expect(dbCalls).toEqual([]);
  });
});

describe("tampered input to a server action", () => {
  it("updateLeadStatus refuses a status outside the pipeline, before any query", async () => {
    authMock.mockResolvedValue({ user: { id: "u", email: "a@b.c", role: "admin" } });
    const result = await updateLeadStatus("ENQ-1", "hacked" as never);
    expect(result).toHaveProperty("error");
    expect(dbCalls).toEqual([]);
  });
});
