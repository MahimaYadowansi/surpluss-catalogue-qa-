import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const prismaMock = {
  product: { create: vi.fn(), update: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  productStock: { count: vi.fn() },
  catalogue: { findMany: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prismaMock }));

import { createProduct, updateProductPrices } from "@/app/admin/products/actions";

const PRODUCT_ID = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockResolvedValue({ user: { id: "u", email: "staff@catalogue.test", role: "staff" } });
  prismaMock.product.create.mockResolvedValue({});
  prismaMock.product.findMany.mockResolvedValue([]);
  prismaMock.catalogue.findMany.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (ops: unknown) => ops);
});

describe("product pricing rules", () => {
  it("createProduct accepts a normal product (control)", async () => {
    const result = await createProduct({ sku: "A-1", name: "Good product", mrp: 1000, offerPrice: 800 });
    expect(result).toHaveProperty("ok", true);
  });

  it.fails("[BUG-8] createProduct rejects an offer price HIGHER than MRP", async () => {
    const result = await createProduct({ sku: "A-2", name: "Bad prices", mrp: 500, offerPrice: 900 });
    expect(result).toHaveProperty("error");
    expect(prismaMock.product.create).not.toHaveBeenCalled();
  });

  it.fails("[BUG-8] updateProductPrices (bulk 'fix prices') rejects offer price HIGHER than MRP", async () => {
    const result = await updateProductPrices([{ id: PRODUCT_ID, mrp: 500, offerPrice: 900 }]);
    expect(result).toHaveProperty("error");
    expect(prismaMock.product.update).not.toHaveBeenCalled();
  });
});
