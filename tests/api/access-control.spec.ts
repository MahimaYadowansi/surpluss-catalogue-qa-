// Who may do what, on the REAL server with REAL sign-in cookies.
//
// Test-data rule (same for every API spec):
//  - read-only checks use REAL catalogues, found through the GET API;
//  - anything that can WRITE (and will, if a bug lets it through) uses
//    throwaway catalogues ("qa-api-*"), which are read back through the GET API
//    and deleted afterwards. Real data is never written to.
// Listing ids have no GET endpoint, so they come from the database.
import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  anonymous,
  apiCatalogueDetail,
  apiCatalogues,
  cleanupTestData,
  createTempCatalogue,
  sellableProduct,
  signedIn,
  sql,
  type ApiCatalogue,
  type TempCatalogue,
} from "../support/helpers";

let admin: APIRequestContext;
let staff: APIRequestContext;
let real: ApiCatalogue; // a real catalogue, for read-only / refused requests
let realListingId: string;
let tempA: TempCatalogue; // acted on: edits, tampered payloads, ID swap URL
let tempB: TempCatalogue; // owns the listing used in the DELETE ID swap
let tempC: TempCatalogue; // owns the listing used in the PATCH ID swap (the DELETE may remove B's)
let tempDraft: TempCatalogue; // staff tries to publish this one
let catA: Awaited<ReturnType<typeof apiCatalogueDetail>>;

const statusOf = async (id: string) =>
  (await sql<{ status: string; updated_at: Date }>(`SELECT status, updated_at FROM catalogues WHERE id = $1`, [id]))[0];
const listing = async (id: string) =>
  (await sql<{ is_visible: boolean }>(`SELECT is_visible FROM catalogue_listings WHERE id = $1`, [id]))[0];

/** The body PATCH expects, built from what GET returned, with optional overrides. */
const editBody = (over: object = {}) => ({
  name: catA.name,
  slug: catA.slug,
  description: catA.description,
  category: catA.category,
  notifyNumber: catA.notifyNumber,
  status: "draft",
  validUntil: catA.validUntil,
  banners: catA.banners,
  ...over,
});

test.beforeAll(async ({ playwright, baseURL }) => {
  admin = await signedIn(playwright, baseURL, "admin");
  staff = await signedIn(playwright, baseURL, "staff");

  [real] = await apiCatalogues(admin);
  expect(real, "the API should list the real catalogues").toBeDefined();
  [{ id: realListingId }] = await sql<{ id: string }>(`SELECT id FROM catalogue_listings LIMIT 1`);

  const product = await sellableProduct();
  tempA = await createTempCatalogue("a", product.id);
  tempB = await createTempCatalogue("b", product.id);
  tempC = await createTempCatalogue("c", product.id);
  tempDraft = await createTempCatalogue("draft", product.id);
  catA = await apiCatalogueDetail(admin, tempA.id); // read back through the API
});

test.afterAll(() => cleanupTestData([tempA, tempB, tempC, tempDraft].filter(Boolean).map((c) => c.id)));

test.describe("signed-out visitors", () => {
  // Titles are static (built at load time); the real ids are only known once beforeAll has run.
  const protectedRoutes: [string, string, () => string][] = [
    ["GET", "/api/admin/search", () => "/api/admin/search?q=a"], // returns buyer names and companies
    ["GET", "/api/admin/catalogues/:id", () => `/api/admin/catalogues/${real.id}`],
    ["PATCH", "/api/admin/catalogues/:id", () => `/api/admin/catalogues/${real.id}`],
    ["POST", "/api/admin/catalogues/:id/listings", () => `/api/admin/catalogues/${real.id}/listings`],
    ["DELETE", "/api/admin/catalogues/:id/listings/:listingId", () => `/api/admin/catalogues/${real.id}/listings/${realListingId}`],
    ["POST", "/api/uploads/presign", () => "/api/uploads/presign"],
  ];
  for (const [method, label, url] of protectedRoutes) {
    test(`${method} ${label} -> 401`, async ({ playwright, baseURL }) => {
      const api = await anonymous(playwright, baseURL);
      const response = await api.fetch(url(), { method, data: method === "GET" ? undefined : {} });
      expect(response.status()).toBe(401);
    });
  }

  test("the /admin page redirects to the login page", async ({ playwright, baseURL }) => {
    const api = await anonymous(playwright, baseURL);
    const response = await api.get("/admin", { maxRedirects: 0 });
    expect([301, 302, 303, 307, 308]).toContain(response.status());
    expect(response.headers()["location"]).toContain("/login");
  });
});

test.describe("staff vs admin on publishing", () => {
  test("admin can save a catalogue (control)", async () => {
    const response = await admin.patch(`/api/admin/catalogues/${tempA.id}`, { data: editBody() });
    expect(response.status()).toBe(200);
  });

  test("[BUG-3] staff must not be able to publish a draft catalogue (PATCH status=published)", async () => {
    test.fail(true, "BUG-3 in FINDINGS.md: staff can publish");
    const draft = await apiCatalogueDetail(admin, tempDraft.id);
    const response = await staff.patch(`/api/admin/catalogues/${draft.id}`, {
      data: {
        name: draft.name, slug: draft.slug, description: draft.description, category: draft.category,
        notifyNumber: draft.notifyNumber, validUntil: draft.validUntil, banners: draft.banners,
        status: "published",
      },
    });
    expect(response.status()).toBe(403);
    expect((await statusOf(draft.id)).status).toBe("draft");
  });
});

test.describe("an id from another catalogue in the URL", () => {
  test("[BUG-4] DELETE a listing of another catalogue through catalogue A's URL is refused and the listing stays", async () => {
    test.fail(true, "BUG-4 in FINDINGS.md: listing routes ignore the catalogue in the URL");
    const response = await admin.delete(`/api/admin/catalogues/${tempA.id}/listings/${tempB.listingId}`);
    expect(response.headers()["content-type"]).toContain("application/json"); // the handler answered, not a missing-page 404
    expect(response.status()).toBe(404);
    expect(await listing(tempB.listingId)).toBeDefined();
  });

  test("[BUG-4] PATCH a listing of another catalogue through catalogue A's URL is refused and it is unchanged", async () => {
    test.fail(true, "BUG-4 in FINDINGS.md: listing routes ignore the catalogue in the URL");
    const before = await listing(tempC.listingId);
    const response = await admin.patch(`/api/admin/catalogues/${tempA.id}/listings/${tempC.listingId}`, {
      data: { isVisible: !before.is_visible },
    });
    const after = await listing(tempC.listingId);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.status()).toBe(404);
    expect(after.is_visible).toBe(before.is_visible);
  });
});

test.describe("tampered payloads", () => {
  const bad: [string, () => object][] = [
    ["a slug with spaces and SQL", () => ({ slug: "Bad Slug'; DROP TABLE" })],
    ["an unknown status", () => ({ status: "archived" })],
    ["a malformed validity date", () => ({ validUntil: "31/12/2026" })],
    ["an http (non-https) banner image", () => ({ banners: [{ imageUrl: "http://x.com/a.png", filter: null }] })],
  ];
  for (const [label, override] of bad) {
    test(`PATCH catalogue with ${label} -> 400 and nothing is saved`, async () => {
      const before = await statusOf(tempA.id);
      const response = await admin.patch(`/api/admin/catalogues/${tempA.id}`, { data: editBody(override()) });
      const after = await statusOf(tempA.id);
      expect(response.status()).toBe(400);
      expect(after.updated_at).toEqual(before.updated_at);
    });
  }

  test("a non-UUID catalogue id -> 400", async () => {
    const response = await admin.patch("/api/admin/catalogues/1-OR-1=1", { data: editBody() });
    expect(response.status()).toBe(400);
  });

  test("an executable upload type is refused", async () => {
    const response = await admin.post("/api/uploads/presign", { data: { fileName: "a.html", contentType: "text/html" } });
    expect(response.status()).toBe(400);
  });
});
