// What an anonymous visitor can reach and submit. Real server, real database.
//
// Test-data rule (same for every API spec):
//  - read-only checks (search, pages) use the SEEDED catalogues;
//  - anything that can WRITE uses throwaway catalogues ("qa-api-*"), deleted
//    afterwards. Enquiries always write a lead when the bug lets them through,
//    so every enquiry test uses throwaway catalogues.
import { expect, test } from "@playwright/test";
import {
  anonymous,
  cleanupTestData,
  createTempCatalogue,
  SEED,
  seedListing,
  sellableProduct,
  sql,
  TEST_PREFIX,
  type SellableProduct,
  type TempCatalogue,
} from "../support/helpers";

const DAY = 24 * 60 * 60 * 1000;
let product: SellableProduct;
let live: TempCatalogue;
let draft: TempCatalogue;
let expired: TempCatalogue;
let hidden: TempCatalogue; // a live catalogue whose only listing gets hidden

test.beforeAll(async () => {
  product = await sellableProduct();
  live = await createTempCatalogue("live", product.id, { status: "published" });
  draft = await createTempCatalogue("draft", product.id, { status: "draft" });
  expired = await createTempCatalogue("expired", product.id, {
    status: "published",
    expiresAt: new Date(Date.now() - DAY),
  });
  hidden = await createTempCatalogue("hidden", product.id, { status: "published" });
});

test.afterAll(() => cleanupTestData([live.id, draft.id, expired.id, hidden.id]));

/** Search a seeded catalogue for its own first product, so a hit is guaranteed if it is searchable. */
async function searchSeed(api: Awaited<ReturnType<typeof anonymous>>, slug: string) {
  const l = await seedListing(slug);
  const response = await api.get(`/api/catalogues/${slug}/search?q=${encodeURIComponent(l.name.slice(0, 4))}`);
  return { response, body: await response.text(), listing: l };
}

test.describe("public search only serves LIVE catalogues", () => {
  test("a live catalogue is searchable and returns its product (control)", async ({ playwright, baseURL }) => {
    const { response, body, listing } = await searchSeed(await anonymous(playwright, baseURL), SEED.live);
    expect(response.status()).toBe(200);
    expect(body).toContain(listing.sku);
  });

  test("[BUG-1] a DRAFT catalogue is not searchable and leaks no product data", async ({ playwright, baseURL }) => {
    test.fail(true, "BUG-1 in FINDINGS.md: search ignores status and expiry");
    const { response, body, listing } = await searchSeed(await anonymous(playwright, baseURL), SEED.draft);
    expect(response.status()).toBe(404);
    expect(body).not.toContain(listing.sku);
  });

  test("[BUG-1] an EXPIRED catalogue is not searchable and leaks no product data", async ({ playwright, baseURL }) => {
    test.fail(true, "BUG-1 in FINDINGS.md: search ignores status and expiry");
    const { response, body, listing } = await searchSeed(await anonymous(playwright, baseURL), SEED.expired);
    expect(response.status()).toBe(404);
    expect(body).not.toContain(listing.sku);
  });
});

// "Is a draft catalogue, or anything inside it, reachable by someone not signed in?"
// The pages are fetched as raw HTTP, so this checks what the server sends,
// not what a browser happens to render.
test.describe("public pages: draft, expired and hidden products", () => {
  test("a live product page is served (control)", async ({ playwright, baseURL }) => {
    const l = await seedListing(SEED.live);
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${SEED.live}/product/${l.productId}`);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain(l.name);
  });

  test("a DRAFT catalogue page is 404 and names none of its products", async ({ playwright, baseURL }) => {
    const l = await seedListing(SEED.draft);
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${SEED.draft}`);
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain(l.name);
  });

  test("a product page inside a DRAFT catalogue is 404 and leaks nothing", async ({ playwright, baseURL }) => {
    const l = await seedListing(SEED.draft);
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${SEED.draft}/product/${l.productId}`);
    const body = await response.text();
    expect(response.status()).toBe(404);
    expect(body).not.toContain(l.name);
    expect(body).not.toContain(l.sku);
  });

  test("a product page inside an EXPIRED catalogue shows the expired notice, not the product", async ({ playwright, baseURL }) => {
    const l = await seedListing(SEED.expired);
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${SEED.expired}/product/${l.productId}`);
    const body = await response.text();
    expect(body).toContain("This catalogue has expired");
    expect(body).not.toContain(l.sku);
  });

  test("a HIDDEN listing's product page is 404 even in a live catalogue", async ({ playwright, baseURL }) => {
    await sql(`UPDATE catalogue_listings SET is_visible = false WHERE id = $1`, [hidden.listingId]);
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${hidden.slug}/product/${product.id}`);
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain(product.sku);
  });

  test("a product NOT listed in this catalogue cannot be opened through its URL (ID swap)", async ({ playwright, baseURL }) => {
    const [other] = await sql<{ id: string; sku: string }>(`SELECT id, sku FROM products WHERE id <> $1 LIMIT 1`, [product.id]);
    // `live` lists only `product`, so `other` does not belong to it.
    const response = await (await anonymous(playwright, baseURL)).get(`/catalogue/${live.slug}/product/${other.id}`);
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain(other.sku);
  });
});

test.describe("POST /api/enquiries", () => {
  const enquiry = (catalogueId: string, productId: string, quantity: number, over: object = {}) => ({
    catalogueId,
    name: `${TEST_PREFIX} Buyer`,
    countryCode: "+91",
    phone: "9876543210",
    items: [{ productId, quantity }],
    ...over,
  });
  const leadsNamed = async (name: string) =>
    Number((await sql<{ count: string }>(`SELECT count(*) FROM enquiries WHERE buyer_name = $1`, [name]))[0].count);

  test("a valid enquiry on a live catalogue becomes a lead with a product snapshot (control)", async ({ playwright, baseURL }) => {
    const api = await anonymous(playwright, baseURL);
    const response = await api.post("/api/enquiries", { data: enquiry(live.id, product.id, product.moq) });
    expect(response.status()).toBe(201);
    const { reference } = await response.json();
    const items = await sql<{ product_sku: string; requested_quantity: number }>(
      `SELECT i.product_sku, i.requested_quantity FROM enquiry_items i
       JOIN enquiries e ON e.id = i.enquiry_id WHERE e.reference = $1`,
      [reference],
    );
    expect(items).toEqual([{ product_sku: product.sku, requested_quantity: product.moq }]);
  });

  for (const [label, catalogue] of [["DRAFT", () => draft], ["EXPIRED", () => expired]] as const) {
    test(`[BUG-5] an enquiry on a ${label} catalogue is refused and no lead is stored`, async ({ playwright, baseURL }) => {
      test.fail(true, "BUG-5 in FINDINGS.md: enquiries ignore catalogue status and expiry");
      const api = await anonymous(playwright, baseURL);
      const buyer = `${TEST_PREFIX} ${label}`;
      const response = await api.post("/api/enquiries", {
        data: enquiry(catalogue().id, product.id, product.moq, { name: buyer }),
      });
      expect(response.status()).toBeGreaterThanOrEqual(400);
      expect(await leadsNamed(buyer)).toBe(0);
    });
  }

  test("a product that is not listed in this catalogue is refused (409)", async ({ playwright, baseURL }) => {
    const api = await anonymous(playwright, baseURL);
    const [other] = await sql<{ id: string }>(`SELECT id FROM products WHERE id <> $1 LIMIT 1`, [product.id]);
    test.skip(!other, "the database has only one product");
    const response = await api.post("/api/enquiries", { data: enquiry(live.id, other.id, 1) });
    expect(response.status()).toBe(409);
  });

  // Stock limits and "phone or email required" work today and are tested in
  // detail in tests/unit/enquiry-validation.test.ts, so they are not repeated here.

  const badPhones = [
    ["all zeros", "+91", "0000000000"],
    ["Indian but not starting 6-9", "+91", "1234567890"],
    ["a 6-digit Indian number (India needs 10)", "+91", "987654"],
    ["a 10-digit UAE number (UAE has 9)", "+971", "5012345678"],
  ];
  for (const [label, countryCode, phone] of badPhones) {
    test(`[BUG-7] a phone number that is ${label} is refused`, async ({ playwright, baseURL }) => {
      test.fail(true, "BUG-7 in FINDINGS.md: phone numbers are not validated per country");
      const api = await anonymous(playwright, baseURL);
      const response = await api.post("/api/enquiries", {
        data: enquiry(live.id, product.id, product.moq, { countryCode, phone, name: `${TEST_PREFIX} phone` }),
      });
      expect(response.status()).toBe(400);
    });
  }
});
