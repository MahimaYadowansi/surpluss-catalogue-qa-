import { beforeEach, describe, expect, it, vi } from "vitest";

// ---- mocks: no real DB, no real session ------------------------------------
const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock(), signOut: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const prismaMock = {
  catalogue: {
    delete: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  catalogueListing: {
    createMany: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  product: { findMany: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prismaMock }));

import { deleteCatalogue, setCatalogueStatus } from "@/app/admin/actions";
import { createCatalogueWithProducts } from "@/app/admin/catalogues/actions";

const CAT_A = "11111111-1111-4111-8111-111111111111";

const asStaff = () =>
  authMock.mockResolvedValue({ user: { id: "u-staff", email: "staff@catalogue.test", role: "staff" } });
const asAdmin = () =>
  authMock.mockResolvedValue({ user: { id: "u-admin", email: "admin@catalogue.test", role: "admin" } });

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.catalogue.delete.mockResolvedValue({ slug: "x", name: "X" });
  prismaMock.catalogue.update.mockResolvedValue({ slug: "x", name: "X" });
  prismaMock.catalogue.create.mockResolvedValue({ id: CAT_A, slug: "x" });
  prismaMock.catalogue.findUnique.mockResolvedValue({ slug: "x", status: "draft" });
  prismaMock.catalogue.findMany.mockResolvedValue([]);
  prismaMock.catalogueListing.findMany.mockResolvedValue([]);
  prismaMock.catalogueListing.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.catalogueListing.deleteMany.mockResolvedValue({ count: 1 });
  prismaMock.product.findMany.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (fn: unknown) =>
    typeof fn === "function" ? fn(prismaMock) : fn,
  );
});

describe("delete catalogue is admin-only", () => {
  it("refuses a signed-out caller", async () => {
    authMock.mockResolvedValue(null);
    const result = await deleteCatalogue(CAT_A);
    expect(result).toHaveProperty("error");
    expect(prismaMock.catalogue.delete).not.toHaveBeenCalled();
  });

  it.fails("[BUG-2] refuses STAFF and does not touch the database", async () => {
    asStaff();
    const result = await deleteCatalogue(CAT_A);
    expect(result).toHaveProperty("error");
    expect(prismaMock.catalogue.delete).not.toHaveBeenCalled();
  });

  it("allows ADMIN (control: proves the test can pass)", async () => {
    asAdmin();
    const result = await deleteCatalogue(CAT_A);
    expect(result).toHaveProperty("ok", true);
    expect(prismaMock.catalogue.delete).toHaveBeenCalledTimes(1);
  });
});

describe("publish catalogue is admin-only", () => {
  it("setCatalogueStatus refuses STAFF (control: this path is guarded)", async () => {
    asStaff();
    const result = await setCatalogueStatus(CAT_A, "published");
    expect(result).toHaveProperty("error");
    expect(prismaMock.catalogue.update).not.toHaveBeenCalled();
  });

  it.fails("[BUG-3] createCatalogueWithProducts must not let STAFF create a PUBLISHED catalogue", async () => {
    asStaff();
    await createCatalogueWithProducts({
      name: "Staff made this",
      slug: "staff-made-this",
      description: "",
      category: "",
      validUntil: null,
      banners: [],
      publish: true,
      productIds: [],
    });
    const created = prismaMock.catalogue.create.mock.calls[0]?.[0];
    expect(created?.data?.status).not.toBe("published");
  });

});
// The PATCH-publish route and the listing ID swap are proven over real HTTP in
// tests/api/access-control.spec.ts, so they are not repeated here.
