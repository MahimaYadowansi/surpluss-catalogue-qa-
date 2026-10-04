// Task 2: money and data-entry logic. A wrong number here reaches buyers or
// silently corrupts the catalogue, so these are pure-function tests: fast,
// no mocks, and each one names the business rule it protects.
import { describe, expect, it } from "vitest";
import { effectiveStatus } from "@/lib/catalogue-status";
import { autoMap, validateRows, type FieldKey, type ParsedFile } from "@/lib/import-mapping";
import { discountPercent, needsPricesForSale, priceLabel } from "@/lib/pricing";

describe("discountPercent: the badge buyers see", () => {
  it("rounds to a whole percent", () => {
    expect(discountPercent({ priceOnRequest: false, mrp: 3, offerPrice: 2 })).toBe(33);
  });

  it("is 0 when offer equals MRP", () => {
    expect(discountPercent({ priceOnRequest: false, mrp: 100, offerPrice: 100 })).toBe(0);
  });

  it("is 0 when either price is missing, never NaN", () => {
    expect(discountPercent({ priceOnRequest: false, mrp: null, offerPrice: 50 })).toBe(0);
    expect(discountPercent({ priceOnRequest: false, mrp: 100, offerPrice: null })).toBe(0);
  });

  it("is 0 for price-on-request even if stale prices are stored", () => {
    expect(discountPercent({ priceOnRequest: true, mrp: 100, offerPrice: 10 })).toBe(0);
  });

  it.fails("[BUG-8] never shows a NEGATIVE discount when offer > MRP (bad data must not reach buyers)", () => {
    expect(discountPercent({ priceOnRequest: false, mrp: 500, offerPrice: 900 })).toBeGreaterThanOrEqual(0);
  });
});

describe("priceLabel / needsPricesForSale: what is shown and what blocks selling", () => {
  const fmt = (n: number) => `Rs ${n}`;

  it("shows the formatted offer price", () => {
    expect(priceLabel({ priceOnRequest: false, offerPrice: 2499 }, fmt)).toBe("Rs 2499");
  });

  it("price-on-request wins over a stored offer price (do not leak the price)", () => {
    expect(priceLabel({ priceOnRequest: true, offerPrice: 2499 }, fmt)).toBe("Price on Request");
  });

  it("a price of 0 is shown as 0, not treated as 'no price'", () => {
    expect(priceLabel({ priceOnRequest: false, offerPrice: 0 }, fmt)).toBe("Rs 0");
  });

  it("falls back to 'Price on enquiry' when there is no price", () => {
    expect(priceLabel({ priceOnRequest: false, offerPrice: null }, fmt)).toBe("Price on enquiry");
  });

  it("a product needs prices unless it is price-on-request", () => {
    expect(needsPricesForSale({ priceOnRequest: false, mrp: null, offerPrice: 10 })).toBe(true);
    expect(needsPricesForSale({ priceOnRequest: false, mrp: 20, offerPrice: null })).toBe(true);
    expect(needsPricesForSale({ priceOnRequest: false, mrp: 20, offerPrice: 10 })).toBe(false);
    expect(needsPricesForSale({ priceOnRequest: true, mrp: null, offerPrice: null })).toBe(false);
  });
});

describe("effectiveStatus: legacy states and the expiry boundary", () => {
  const past = new Date(Date.now() - 60_000);

  it("legacy 'inactive' and 'expired' rows read as draft", () => {
    expect(effectiveStatus("inactive", null)).toBe("draft");
    expect(effectiveStatus("expired", past)).toBe("draft");
  });

  it("a draft never reads as expired, whatever its date", () => {
    expect(effectiveStatus("draft", past)).toBe("draft");
  });
  // The future/past expiry rule itself (Bug 6) is tested in pure-logic.test.ts.
});

describe("autoMap: guessing spreadsheet columns", () => {
  it("maps the sample-sheet headers to the right fields", () => {
    const mapping = autoMap([
      "SKU", "Product Name", "Brand", "Category", "MRP", "Offer Price", "Available Quantity", "MOQ", "Description",
    ]);
    expect(mapping).toMatchObject({
      SKU: "sku",
      "Product Name": "name",
      Brand: "brand",
      Category: "category",
      MRP: "mrp",
      "Offer Price": "offerPrice",
      "Available Quantity": "quantity",
      MOQ: "moq",
      Description: "description",
    });
  });

  it("maps an unknown column to a custom attribute instead of dropping it", () => {
    expect(autoMap(["Colour"])).toEqual({ Colour: "attribute" });
  });

  it("does not map two columns to the same field", () => {
    const mapping = autoMap(["Price", "Selling Price"]);
    const fields = Object.values(mapping).filter((f) => f !== "attribute");
    expect(new Set(fields).size).toBe(fields.length);
  });

  it.fails("[BUG-10] maps 'List Price' to MRP, not to the offer price", () => {
    expect(autoMap(["List Price"])["List Price"]).toBe("mrp");
  });

  it.fails("[BUG-11] maps 'Minimum Order Qty' to MOQ, not to available quantity", () => {
    expect(autoMap(["Minimum Order Qty"])["Minimum Order Qty"]).toBe("moq");
  });
});

describe("validateRows: what gets imported and what is blocked", () => {
  const mapping: Record<string, FieldKey> = {
    SKU: "sku",
    Name: "name",
    MRP: "mrp",
    Price: "offerPrice",
    Qty: "quantity",
    MOQ: "moq",
    Image: "imageUrl",
    Colour: "attribute",
  };
  const file = (rows: Record<string, string>[]): ParsedFile => ({
    name: "t.csv",
    sizeKB: 1,
    headers: Object.keys(mapping),
    rows,
  });
  const good = { SKU: "A-1", Name: "Widget", MRP: "200", Price: "100", Qty: "50", MOQ: "5", Image: "", Colour: "" };

  it("imports a clean row with parsed numbers and no issues", () => {
    const result = validateRows(file([good]), mapping);
    expect(result.issues).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ sku: "A-1", offerPrice: 100, mrp: 200, quantity: 50, moq: 5 });
  });

  it("blocks a row with no SKU, and reports the spreadsheet row number (header is row 1)", () => {
    const result = validateRows(file([{ ...good, SKU: "  " }]), mapping);
    expect(result.rows).toHaveLength(0);
    expect(result.issues).toEqual([expect.objectContaining({ row: 2, blocking: true })]);
  });

  it("blocks a duplicate SKU but keeps the first one", () => {
    const result = validateRows(file([good, { ...good, Name: "Other" }]), mapping);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].name).toBe("Widget");
    expect(result.issues[0]).toMatchObject({ row: 3, blocking: true });
  });

  it.each(["", "abc", "-5", "2.5"])("blocks quantity %j (must be a whole number >= 0)", (qty) => {
    const result = validateRows(file([{ ...good, Qty: qty }]), mapping);
    expect(result.rows).toHaveLength(0);
    expect(result.issues[0]).toMatchObject({ blocking: true });
  });

  it("accepts a quantity of 0 (out of stock is still a valid row)", () => {
    expect(validateRows(file([{ ...good, Qty: "0" }]), mapping).rows).toHaveLength(1);
  });

  it("skips a non-https image with a NON-blocking warning but still imports the row", () => {
    const result = validateRows(file([{ ...good, Image: "http://x.com/a.jpg" }]), mapping);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].imageUrl).toBeUndefined();
    expect(result.issues[0]).toMatchObject({ blocking: false });
    expect(result.warnings).toBe(1);
  });

  it("counts rows with a missing price so the operator is warned", () => {
    const result = validateRows(file([{ ...good, Price: "" }, { ...good, SKU: "A-2" }]), mapping);
    expect(result.missingPrices).toBe(1);
    expect(result.rows).toHaveLength(2);
  });

  it("drops a MOQ that is zero or fractional rather than importing it", () => {
    expect(validateRows(file([{ ...good, MOQ: "0" }]), mapping).rows[0].moq).toBeUndefined();
    expect(validateRows(file([{ ...good, MOQ: "2.5" }]), mapping).rows[0].moq).toBeUndefined();
  });

  it("truncates an over-long product name instead of failing the whole file", () => {
    const result = validateRows(file([{ ...good, Name: "x".repeat(200) }]), mapping);
    expect(result.rows[0].name.length).toBeLessThanOrEqual(70);
  });

  it("keeps non-empty custom attributes and skips empty ones", () => {
    const withColour = validateRows(file([{ ...good, Colour: "Red" }]), mapping);
    expect(withColour.rows[0].attributes).toEqual({ Colour: "Red" });
    expect(validateRows(file([good]), mapping).rows[0].attributes).toBeUndefined();
  });

  it.fails("[BUG-8] flags a row whose offer price is higher than MRP (price typo)", () => {
    const result = validateRows(file([{ ...good, MRP: "100", Price: "900" }]), mapping);
    expect(result.issues.length + result.warnings).toBeGreaterThan(0);
  });
});
