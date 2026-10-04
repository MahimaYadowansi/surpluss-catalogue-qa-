// Task 2: enquiry validation. The enquiry is the product's revenue event: it
// becomes a lead the sales team calls. These tests cover what the schema and
// the route accept or refuse, beyond the phone/status cases already in
// public-exposure.test.ts. The database and notifications are mocked.
import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = {
  catalogue: { findUnique: vi.fn() },
  catalogueListing: { findMany: vi.fn() },
  enquiry: { create: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prismaMock }));
vi.mock("@/lib/notifications", () => ({ notifyTeam: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));

import { POST } from "@/app/api/enquiries/route";

const CAT = "11111111-1111-4111-8111-111111111111";
const PROD = "33333333-3333-4333-8333-333333333333";
const PROD2 = "55555555-5555-4555-8555-555555555555";

const listing = (productId: string, over: object = {}) => ({
  id: "44444444-4444-4444-8444-444444444444",
  productId,
  product: {
    name: "Widget",
    sku: "W-1",
    brand: "Acme",
    offerPrice: "100.00",
    priceOnRequest: false,
    moq: 5,
    quantity: 100,
    ...over,
  },
});

function send(over: object = {}) {
  return POST(
    new Request("http://localhost/api/enquiries", {
      method: "POST",
      body: JSON.stringify({
        catalogueId: CAT,
        name: "Test Buyer",
        countryCode: "+91",
        phone: "9876543210",
        items: [{ productId: PROD, quantity: 10 }],
        ...over,
      }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.catalogue.findUnique.mockResolvedValue({ notifyNumber: null, status: "published", expiresAt: null });
  prismaMock.catalogueListing.findMany.mockResolvedValue([listing(PROD)]);
  prismaMock.enquiry.create.mockResolvedValue({});
});

/** A refused enquiry must be a 4xx AND must not create a lead. */
async function expectRefused(response: Response, status = 400) {
  expect(response.status).toBe(status);
  expect(prismaMock.enquiry.create).not.toHaveBeenCalled();
}

describe("buyer contact details", () => {
  it("accepts an email-only enquiry (no phone)", async () => {
    const response = await send({ phone: "", email: "buyer@example.com" });
    expect(response.status).toBe(201);
  });

  it("refuses an enquiry with neither phone nor email: sales could not reach the buyer", async () => {
    await expectRefused(await send({ phone: "", email: "" }));
  });

  it("refuses a malformed email", async () => {
    await expectRefused(await send({ email: "not-an-email" }));
  });

  it("refuses a one-character name", async () => {
    await expectRefused(await send({ name: "A" }));
  });

  it("refuses a phone number containing letters or symbols", async () => {
    await expectRefused(await send({ phone: "98765abcde" }));
    await expectRefused(await send({ phone: "+919876543" }));
  });

  it("refuses a country code that is not '+' and digits", async () => {
    await expectRefused(await send({ countryCode: "91" }));
  });
});

describe("items and quantities (the part a buyer can tamper with)", () => {
  it("refuses an empty basket", async () => {
    await expectRefused(await send({ items: [] }));
  });

  it("refuses more than 100 line items", async () => {
    const items = Array.from({ length: 101 }, () => ({ productId: PROD, quantity: 10 }));
    await expectRefused(await send({ items }));
  });

  it.each([0, -5, 2.5, "10"])("refuses quantity %j", async (quantity) => {
    await expectRefused(await send({ items: [{ productId: PROD, quantity }] }));
  });

  it("refuses a quantity above the available stock", async () => {
    await expectRefused(await send({ items: [{ productId: PROD, quantity: 101 }] }));
  });

  it("accepts exactly the MOQ and exactly the available stock (boundaries)", async () => {
    expect((await send({ items: [{ productId: PROD, quantity: 5 }] })).status).toBe(201);
    expect((await send({ items: [{ productId: PROD, quantity: 100 }] })).status).toBe(201);
  });

  it("refuses a product that is not listed in this catalogue (409)", async () => {
    prismaMock.catalogueListing.findMany.mockResolvedValue([]);
    await expectRefused(await send(), 409);
  });

  it("refuses the same product sent twice: it cannot be used to dodge the stock limit", async () => {
    const items = [
      { productId: PROD, quantity: 60 },
      { productId: PROD, quantity: 60 },
    ];
    const response = await send({ items });
    expect(response.status).not.toBe(201);
    expect(prismaMock.enquiry.create).not.toHaveBeenCalled();
  });

  it("refuses a non-UUID catalogue or product id before touching the database", async () => {
    await expectRefused(await send({ catalogueId: "1 OR 1=1" }));
    await expectRefused(await send({ items: [{ productId: "abc", quantity: 10 }] }));
    expect(prismaMock.catalogueListing.findMany).not.toHaveBeenCalled();
  });

  it("refuses a request body that is not JSON", async () => {
    const response = await POST(new Request("http://localhost/api/enquiries", { method: "POST", body: "{nope" }));
    await expectRefused(response);
  });
});

describe("what gets stored on the lead", () => {
  it("snapshots the unit price from the SERVER, ignoring any price the client sends", async () => {
    await send({ items: [{ productId: PROD, quantity: 10, unitPrice: 1 }] });
    const data = prismaMock.enquiry.create.mock.calls[0][0].data;
    expect(data.items.create[0]).toMatchObject({ unitPrice: "100.00", productSku: "W-1", requestedQuantity: 10 });
  });

  it("stores no price for a price-on-request product, so a stale price is not quoted", async () => {
    prismaMock.catalogueListing.findMany.mockResolvedValue([listing(PROD, { priceOnRequest: true })]);
    await send();
    const data = prismaMock.enquiry.create.mock.calls[0][0].data;
    expect(data.items.create[0].unitPrice).toBeNull();
  });

  it("stores one line per product for a multi-product enquiry", async () => {
    prismaMock.catalogueListing.findMany.mockResolvedValue([listing(PROD), listing(PROD2, { sku: "W-2" })]);
    const response = await send({
      items: [
        { productId: PROD, quantity: 10 },
        { productId: PROD2, quantity: 20 },
      ],
    });
    expect(response.status).toBe(201);
    const data = prismaMock.enquiry.create.mock.calls[0][0].data;
    expect(data.items.create).toHaveLength(2);
  });

  it("returns an ENQ- reference the buyer can quote", async () => {
    const body = await (await send()).json();
    expect(body.reference).toMatch(/^ENQ-\d{7}$/);
  });
});
