// The revenue path, end to end, in a real browser:
//   open the live catalogue -> browse -> open a product -> send an enquiry
//   -> sign in as admin -> find that exact lead in the inbox -> check its details.
//
// Stability choices (details in WRITEUP.md):
//  - Own data: the test creates a throwaway live catalogue with two products and
//    a uniquely named buyer, so it never depends on seed data or other runs.
//  - No fixed waits: only web-first assertions (they retry until the UI is ready).
//  - The lead is found by the reference the buyer was shown, not by position.
//  - Cleanup removes the catalogue and the lead even when the test fails.
import { expect, test } from "@playwright/test";
import {
  addListing,
  cleanupTestData,
  createTempCatalogue,
  sellableProducts,
  sql,
  type TempCatalogue,
} from "../tests/support/helpers";

const ADMIN = { email: "admin@catalogue.test", password: "Admin#2026" };

let catalogue: TempCatalogue;
let target: Awaited<ReturnType<typeof sellableProducts>>[number];
let other: typeof target;
let unitPrice: string;

test.beforeAll(async () => {
  [target, other] = await sellableProducts(2);
  catalogue = await createTempCatalogue("e2e", target.id, { status: "published" });
  await addListing(catalogue.id, other.id);
  [{ offer_price: unitPrice }] = await sql<{ offer_price: string }>(
    `SELECT offer_price::text FROM products WHERE id = $1`,
    [target.id],
  );
});

test.afterAll(() => cleanupTestData(catalogue ? [catalogue.id] : []));

test("a buyer's enquiry reaches the admin leads inbox with the right details", async ({ page }) => {
  const buyer = `E2E Buyer ${Date.now()}`;
  const phone = "9876543210";
  const quantity = Math.min(target.moq * 2, target.quantity);

  await test.step("open the published catalogue and see its products", async () => {
    await page.goto(`/catalogue/${catalogue.slug}`);
    await expect(page.getByRole("heading", { name: target.name })).toBeVisible();
    await expect(page.getByRole("heading", { name: other.name })).toBeVisible();
  });

  await test.step("open the product page", async () => {
    // By href, not by text: a card can hold several links with the same name.
    await page.locator(`a[href="/catalogue/${catalogue.slug}/product/${target.id}"]`).first().click();
    // Client-side navigation: the URL changes only once the product page has rendered,
    // and under `next dev` its first render includes compiling it.
    await expect(page).toHaveURL(new RegExp(`/catalogue/${catalogue.slug}/product/${target.id}`), { timeout: 60_000 });
    await expect(page.getByRole("heading", { name: target.name }).first()).toBeVisible();
  });

  let reference = "";
  await test.step("send the enquiry", async () => {
    await page.getByRole("button", { name: "Contact Us" }).first().click();
    await page.getByLabel("Your name").fill(buyer);
    await page.getByLabel("WhatsApp number").fill(phone);
    await page.getByLabel("Quantity in units").fill(String(quantity));
    await page.getByLabel("Quantity in units").blur();
    // Wait for the real request, not just the UI: a failure then says whether the
    // click never submitted (no request) or the API refused it (wrong status).
    const submitted = page.waitForResponse(
      (r) => r.url().endsWith("/api/enquiries") && r.request().method() === "POST",
      { timeout: 60_000 },
    );
    await page.getByRole("button", { name: "Send enquiry" }).click();
    expect((await submitted).status()).toBe(201);

    await expect(page.getByRole("heading", { name: "Enquiry sent" })).toBeVisible();
    const shown = await page.getByText(/^ENQ-\d+$/).textContent();
    reference = shown?.trim() ?? "";
    expect(reference).toMatch(/^ENQ-\d+$/);
  });

  await test.step("sign in as admin", async () => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(ADMIN.email);
    await page.getByLabel("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    // The login action plus the first compile of /admin is the slowest step under `next dev`.
    await expect(page).toHaveURL(/\/admin/, { timeout: 60_000 });
  });

  await test.step("find the lead in the inbox by its reference", async () => {
    await page.goto("/admin/leads");
    await page.getByPlaceholder("Search buyer, reference or contact").fill(reference);
    const row = page.getByRole("row").filter({ hasText: reference });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(buyer);
    await expect(row).toContainText("1 product");
    await expect(row).toContainText(`${quantity.toLocaleString("en-IN")} units`);
    await expect(row).toContainText("New");
  });

  await test.step("the lead detail shows the product, quantity, price snapshot and contact", async () => {
    await page.getByRole("link", { name: `View ${reference}` }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/leads/${reference}`), { timeout: 60_000 }); // client-side navigation, see above
    await expect(page.getByText(`Enquiry from ${buyer}`)).toBeVisible();
    await expect(page.getByText(target.name)).toBeVisible();
    await expect(page.getByText(`${quantity.toLocaleString("en-IN")} units`).first()).toBeVisible();
    await expect(page.getByText(Number(unitPrice).toLocaleString("en-IN"))).toBeVisible();
    await expect(page.getByText(phone)).toBeVisible();
  });
});
