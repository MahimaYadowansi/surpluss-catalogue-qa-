# Findings

These are listed worst-first. For every bug below, there's an automated test
that **fails today, specifically because of that bug.**

**How the bug tests are marked.** Each test is tagged with the bug number it
proves — `[BUG-3]` means "this is bug 3" — and it's deliberately marked as a
test that's *expected* to fail (`it.fails` in Vitest, `test.fail()` in
Playwright). That means the whole test suite can show green today even though
these bugs are real: the moment someone actually fixes a bug, its test flips
and says "expected to fail but passed instead," which is Playwright and
Vitest's way of forcing a human to notice. At that point, whoever fixed the
bug removes the marker, and the test becomes a normal, permanent check against
that bug ever coming back. The test names quoted below leave out the
`[BUG-n]` prefix for readability.

- To run just one bug's tests: `npx vitest run -t BUG-3` or `npm run test:api -- -g BUG-3`
- To run every bug test at once: `npx vitest run -t BUG-` and `npm run test:api -- -g BUG-`

One more thing worth knowing: the tests in `tests/unit/` use a fake database
and a fake login, so they never touch anything real. `tests/integration/` and
`tests/api/` use the actual database.

---
# Task 1

## 1. Draft and expired catalogues leak through the public search API

**What's going wrong**

The route `GET /api/catalogues/[slug]/search` looks up the catalogue, but
never checks whether it's actually published, or whether it's past its expiry
date. That means anyone — with no login at all — can search a draft or
expired catalogue and get back real product names, SKUs and offer prices.

**How to see it for yourself**

1. Without signing in, open
   `http://localhost:3001/api/catalogues/festive-overstock-2026/search?q=a`
   — this is the confidential draft catalogue from the seed data.
2. You'll get a `200` response back, listing product IDs, names, SKUs and
   prices — data that's supposed to be private.
3. Try it again with `monsoon-clearance-2026` (published, but past its expiry
   date). Same result.

**What should happen instead**

Only a catalogue that is both published and not expired should be searchable
this way. A draft or expired one should answer with a `404`, exactly the way
the public catalogue page already does, and give back no product data at all.

**How bad is this, and why?**

High. This is the security bug the README warns about: a confidential draft
catalogue is reachable by the public. It needs no login and no inside
knowledge beyond the catalogue's slug, which isn't exactly secret. Expired
catalogues leak too, and their pricing is stale — it shouldn't be shown as if
it's still on offer. What makes this one easy to miss is that the public
catalogue *page* is correctly protected — it's only this search API, a path
nobody thought to check, that leaks.

**Proof — the failing test**

`tests/api/public-exposure.spec.ts` (real HTTP) — under "public search only
serves LIVE catalogues": `a DRAFT catalogue is not searchable and leaks no
product data` and `an EXPIRED catalogue is not searchable and leaks no
product data`.

---

## 2. Staff can delete a catalogue, even though the delete button is hidden from them

**What's going wrong**

The `deleteCatalogue` function (`src/app/admin/actions.ts`) only checks that
*someone* is signed in — it never checks whether they're an admin. The
delete button is hidden from staff in the interface, but that's only a
cosmetic fix: the underlying server function will happily accept the call
from any signed-in user, staff included. Its sibling function,
`setCatalogueStatus`, does check for the admin role correctly — so the
pattern clearly exists in the codebase, it just wasn't applied here.

**How to see it for yourself**

1. Run `npx vitest run tests/integration/staff-delete-real-db.test.ts`.
2. This test creates a throwaway catalogue in the real local database, calls
   `deleteCatalogue` while signed in as a **staff** user, and then checks
   whether that row still exists.
3. It doesn't. The row is gone.

**What should happen instead**

A staff user should get an error back (something like "admin only"), and the
catalogue should not be deleted. Per the README, only an admin is meant to be
able to delete a catalogue.

**How bad is this, and why?**

High. The README explicitly names delete as one of the two things staff must
never be able to do, because it permanently destroys the sales team's lead
history. Any staff account — or anyone who gets hold of a staff session — can
call this server action directly and bypass the UI entirely, which is proof
that hiding a button is not the same as blocking an action. Deletion here is
permanent; the database only refuses it in the one case where enquiries are
already attached to that catalogue.

**Proof — the failing test**

`tests/integration/staff-delete-real-db.test.ts` — "a STAFF user must not be
able to delete a catalogue" (against the real database), and
`tests/unit/access-control.test.ts` — "delete catalogue is admin-only" ›
"refuses STAFF and does not touch the database" (with a fake login).

---

## 3. Staff can publish a catalogue

**What's going wrong**

Publishing is supposed to be an admin-only action, but there are two other
code paths that will happily publish a catalogue without checking the user's
role at all:

- `createCatalogueWithProducts` accepts `publish: true` from any signed-in
  user, not just admins.
- `PATCH /api/admin/catalogues/[id]` accepts `"status": "published"` from
  any signed-in user too.

Only `setCatalogueStatus` actually checks the role correctly — the other two
entry points into "publishing" were simply missed.

**How to see it for yourself**

1. Sign in as `staff@catalogue.test`.
2. Either create a new catalogue with "publish" ticked, or send a `PATCH`
   request to `/api/admin/catalogues/<id>` with `"status": "published"` in
   the body.
3. The catalogue goes live on the public internet, even though staff did it.

**What should happen instead**

Staff should only be able to create and edit drafts. Any attempt by a staff
account to publish should return an error (a `403` for the API routes), and
nothing should actually be saved.

**How bad is this, and why?**

High. The README is clear that publishing exposes pricing to the public
internet, which is exactly why it's meant to require an admin's sign-off. A
staff member can quietly skip that approval step entirely. What makes this
dangerous is that the one correctly-guarded path (`setCatalogueStatus`) makes
the *rule* look properly enforced across the whole app, which is exactly why
the other two gaps are easy to overlook.

**Proof — the failing test**

`tests/api/access-control.spec.ts` (real HTTP) — "staff must not be able to
publish a draft catalogue (PATCH status=published)", and
`tests/unit/access-control.test.ts` (server action, fake login) —
"createCatalogueWithProducts must not let STAFF create a PUBLISHED
catalogue".

---

## 4. You can swap a catalogue's listing ID in the URL and affect a different catalogue (an "ID swap" bug)

**What's going wrong**

The `PATCH` and `DELETE` routes at
`/api/admin/catalogues/[id]/listings/[listingId]` check that the catalogue
ID in the URL (`[id]`) exists — but then they go ahead and update or delete
the listing using `listingId` alone, without ever checking that this
particular listing actually belongs to that catalogue. In plain terms: the
URL says "catalogue A, listing X," but the server never confirms that listing
X is actually one of catalogue A's listings before acting on it.

**How to see it for yourself**

1. Sign in. Grab a listing ID that belongs to catalogue B.
2. Send `DELETE /api/admin/catalogues/<catalogue A's id>/listings/<that
   listing id from B>`.
3. The listing gets deleted from catalogue B (or changed, if you use `PATCH`
   instead) — even though the URL pointed at catalogue A the whole time. The
   server happily replies `{ ok: true }`.

**What should happen instead**

The database lookup should be scoped to both IDs together —
`{ id: listingId, catalogueId: id }` — so a listing that doesn't belong to
the catalogue named in the URL returns `404`, and nothing gets touched.

**How bad is this, and why?**

Medium. You do need to be signed in for this one, but once you are, you can
change or remove products from a catalogue that isn't even the one you
pointed your request at — potentially a live, public one. It also tells the
server to refresh the cache for the wrong catalogue, which means a real
buyer-facing page could end up showing stale, outdated information. More
broadly, it breaks any assumption that permissions or actions are scoped
per-catalogue.

**Proof — the failing test**

`tests/api/access-control.spec.ts` (real HTTP — the server currently answers
`200` and actually changes the other catalogue's listing) — under "an id
from another catalogue in the URL": "DELETE a listing of another catalogue
through catalogue A's URL is refused and the listing stays" and "PATCH a
listing of another catalogue through catalogue A's URL is refused and it is
unchanged".

---

## 5. Buyers can submit an enquiry on a draft or expired catalogue

**What's going wrong**

`POST /api/enquiries` does check that the products being enquired about
actually exist and are visible — but it never checks the status of the
*catalogue* they're listed in. So if a buyer somehow gets hold of a draft or
expired catalogue's ID (for example, through Bug 1 above), they can submit a
perfectly normal-looking enquiry against it, and it gets saved as a real
sales lead.

**How to see it for yourself**

1. Take the ID of a draft or expired catalogue, and the ID of a product
   listed inside it.
2. Send `POST /api/enquiries` with valid buyer details and a quantity that
   respects the product's MOQ (minimum order quantity).
3. You get back a `201` (created), and a lead now exists in the system.

**What should happen instead**

The API should refuse the request (for example with a `404` or `409`) if the
catalogue isn't published, or if it's past its validity date — and no lead
should be created either way.

**How bad is this, and why?**

Medium-high. The README is explicit that an expired catalogue's pricing is
stale, and shouldn't be treated as a live offer. Leads created this way give
the sales team confusing enquiries to chase, possibly committing them to
outdated prices they never intended to honour. It's made worse by the fact
that every enquiry stores a price snapshot at the moment it's submitted — so
these wrong prices get permanently recorded against the lead.

**Proof — the failing test**

`tests/api/public-exposure.spec.ts` (real HTTP) — under "POST
/api/enquiries": "an enquiry on a DRAFT catalogue is refused and no lead is
stored" and "an enquiry on a EXPIRED catalogue is refused and no lead is
stored".

---

## 6. The "is this catalogue expired?" check in `effectiveStatus` is backwards

**What's going wrong**

The helper function `effectiveStatus` (`src/lib/catalogue-status.ts`) decides
whether a catalogue counts as "expired" using the comparison
`expiresAt > new Date()`. That comparison is pointed the wrong way round: a
catalogue that's still well within its validity window gets labelled
"Expired," while one whose date has already passed gets labelled
"Published." To make it more confusing, the public-facing catalogue page
uses the *correct* comparison elsewhere in the code — so the admin screen and
the actual public page disagree with each other about the same catalogue.

**How to see it for yourself**

1. In the admin area, create a catalogue with a validity date set to today or
   some time in the future, and publish it.
2. The Catalogues list shows it as "Expired" — even though it's well within
   its validity window.
3. Create another one with a date that's already passed. It shows as
   "Published" instead.

**What should happen instead**

A published catalogue with a future (or end-of-today) validity date should
read "Published." One whose date has already passed should read "Expired."

**How bad is this, and why?**

Medium. This tells whoever is managing catalogues in the admin area the
exact opposite of the truth: a catalogue that's genuinely live looks dead,
and one that's actually closed looks like it's still live. That's likely to
cause real confusion — someone might avoid a catalogue that's actually fine,
try to "fix" and re-publish something that's working correctly, or leave
stale pricing up because they believe (wrongly) that it's already closed.
This is almost certainly the explanation behind separate reports that a
brand-new catalogue shows as "Expired," or that clicking "Go live" seems to
expire a catalogue instead. It's a one-character fix in the code, but it's
wrong in every single screen that relies on this helper function.

**Proof — the failing test**

`tests/unit/pure-logic.test.ts` — under "effectiveStatus (catalogue
lifecycle shown in admin)": "shows a published catalogue with a FUTURE
validity date as published" and "shows a published catalogue whose validity
date has PASSED as expired".

---

## 7. Enquiry phone numbers aren't actually validated against the country they're for

**What's going wrong**

The enquiry form, and the API behind it, will accept pretty much any string
of 6 to 10 digits, no matter which country code was selected. In practice
that means `0000000000`, `1234567890`, and even a 6-digit "Indian" number all
sail through. On top of that, a 10-digit number is accepted for the UAE
(+971) even though real UAE mobile numbers are 9 digits long.

**How to see it for yourself**

1. Open a published catalogue, add a product to an enquiry, and open the
   enquiry form.
2. Fill in a valid name, pick country code `+91`, and type the phone number
   `0000000000`. Submit it.
3. It saves successfully. Try again with `1234567890`, then `987654`, then
   with country code `+971` and phone number `5012345678` — all of them go
   through too.

**What should happen instead**

The number should be checked against the rules for whichever country was
selected. For India, that means exactly 10 digits, starting with 6, 7, 8 or
9. For the UAE, it means exactly 9 digits. Anything that doesn't match should
get a clear error message, and the enquiry should not be saved.

**How bad is this, and why?**

Medium. The sales team's main way of following up on a lead is WhatsApp, so
a fake or malformed number means that lead simply can't be reached — a real
potential sale, lost for no good reason. It also lets junk entries pile up in
the leads inbox and triggers pointless notifications for no real buyer. Since
the phone number is often the *only* way to contact a buyer who hasn't given
an email, it's arguably the single most important field in the whole form to
get right.

**Proof — the failing test**

`tests/api/public-exposure.spec.ts` (real HTTP) — under "POST
/api/enquiries": "a phone number that is all zeros is refused", "a phone
number that is Indian but not starting 6-9 is refused", "a phone number that
is a 6-digit Indian number (India needs 10) is refused", and "a phone number
that is a 10-digit UAE number (UAE has 9) is refused".

---

## 8. A product's offer price is allowed to be higher than its MRP

**What's going wrong**

Neither `createProduct` nor the bulk "fix prices" action
(`updateProductPrices`) checks that the offer price doesn't exceed the MRP
(the maximum retail price). So, for example, a product with an MRP of 500
and an offer price of 900 saves without any complaint at all.

**How to see it for yourself**

1. In admin, go to Products, and add a new product with MRP `500` and offer
   price `900`.
2. It saves successfully, with no warning. The same thing happens through
   the bulk "fix prices" dialog too.

**What should happen instead**

Saving should be refused, with a clear error like "Offer price cannot be
higher than MRP."

**How bad is this, and why?**

Medium. The offer price is the number buyers actually see, and it's also
what gets stored as the price snapshot on every enquiry for that product. A
simple mistake — like two price fields getting swapped by accident — ends up
publishing a nonsensical "discount" (the discount calculation goes negative,
or just shows 0%), and could show buyers a price far higher than anyone
intended. Because this rule is missing from two separate places in the code
rather than one, it really needs to live in a single shared validation
function instead.

**Proof — the failing test**

`tests/unit/product-validation.test.ts` — under "product pricing rules":
"createProduct rejects an offer price HIGHER than MRP" and
"updateProductPrices (bulk 'fix prices') rejects offer price HIGHER than
MRP".

---

## 9. Importing a CSV silently turns prices like `₹1,20,000 / piece` into "no price at all"

**What's going wrong**

The `parseNumber` function (`src/lib/import-mapping.ts`) strips out `₹`,
`$`, `€`, spaces and commas when reading a price — but it doesn't strip out
words or other symbols. So a cell containing `₹1,20,000 / piece` ends up as
the text `120000/piece`, which isn't a valid number at all, so the function
just gives up and returns `null`. The row then gets imported with *no price
at all*, and nothing on screen explains why.

**How to see it for yourself**

1. Import a CSV where the offer-price column has a value like
   `₹1,20,000 / piece`.
2. Look at the validation report afterwards. The price is simply counted as
   missing — nothing calls out the unit text as the actual cause.

**What should happen instead**

The value should either be read correctly as `120000`, or the row should get
a clear, specific warning saying that particular cell couldn't be
understood. Either way, it should never just quietly turn into "no price."

**How bad is this, and why?**

Medium. The README is explicit that real seller spreadsheets arrive with
prices written exactly in this style. When prices get dropped silently,
products end up with no price at all, which then either blocks the catalogue
from publishing or shows up to buyers as "price on enquiry" — and the person
doing the import may have no idea *why* that happened. It also wastes their
time re-typing prices by hand that were actually there all along. A silent
data loss like this is arguably worse than a loud error, because nobody even
knows to go looking for the problem.

**Proof — the failing test**

`tests/unit/pure-logic.test.ts` — under "parseNumber (import price
parsing)": "parses a price with a unit suffix, as seller sheets write it".

---

## 10. Column-guessing in the CSV importer maps "List Price" to the offer price, not the MRP

**What's going wrong**

The `autoMap` function (`src/lib/import-mapping.ts`) tries to guess which
spreadsheet column matches which product field, by checking whether a column
header *contains* a known keyword — and it checks for `offerPrice` matches
before it checks for `mrp` matches. The trouble is that the offer-price
keyword list includes the plain word "price," so a column literally called
`List Price` (or `Retail Price`) gets matched to **offer price** first,
instead of being correctly recognised as the MRP.

**How to see it for yourself**

1. Import a sheet with the headers `SKU, Product Name, List Price, Qty`.
2. Open the column-mapping step of the import wizard. `List Price` is
   already pre-selected as "Offer price" by default.
3. If the person doing the import doesn't notice and just continues, the
   retail price ends up becoming the actual selling price shown to buyers.

**What should happen instead**

`List Price` should map to MRP. More specific keywords, like `listprice` and
`retailprice`, need to be checked and matched *before* the generic word
`price` gets a chance to match anything.

**How bad is this, and why?**

Medium. This mapping is only meant to be a helpful suggestion, but it comes
pre-filled in, which makes it very easy to just click through and accept
without a second look. The end result is products published at full retail
price with zero discount, or sometimes with no MRP recorded at all — so
buyers end up seeing the wrong price. Worse, the wrong value still *looks*
perfectly valid on screen, so there's nothing to warn the person doing the
import that anything went wrong.

**Proof — the failing test**

`tests/unit/pricing-and-import.test.ts` — under "autoMap": "maps 'List
Price' to MRP, not to the offer price".

---

## 11. Column-guessing also maps "Minimum Order Qty" to available quantity, not MOQ

**What's going wrong**

The same substring-matching problem as Bug 10 shows up again here, this time
because the `quantity` keyword list gets checked before the `moq` keyword
list. The word "qty" inside `Minimum Order Qty` matches the available-quantity
keywords first, so that column gets mapped to **available quantity** instead
of being recognised as the MOQ column it actually is.

**How to see it for yourself**

1. Import a sheet with the headers `SKU, Product Name, Minimum Order Qty`.
2. In the mapping step, that column is already pre-selected as "Available
   quantity."

**What should happen instead**

`Minimum Order Qty` should map to MOQ, not to available stock.

**How bad is this, and why?**

Medium. This overwrites real stock levels with the much smaller minimum-order
number — for example, a product with 480 units in stock could end up
recorded as having only 10. At the same time, the real MOQ value for that
product is lost entirely. Buyers then find themselves capped at a tiny
maximum quantity, since the system refuses any enquiry above the (now wrong,
tiny) "available stock." If a sheet happens to have both a real quantity
column and this one, the real stock column can lose its own mapping as a
side effect too.

**Proof — the failing test**

`tests/unit/pricing-and-import.test.ts` — under "autoMap": "maps 'Minimum
Order Qty' to MOQ, not to available quantity".

---

## Things I noticed but couldn't confirm with a test (not counted as bugs)

These are things I either saw while clicking around manually, or suspected
from reading the code — but I couldn't turn any of them into a test that
actually fails, so I'm not listing them as confirmed bugs above. I'm still
writing them down, because "I saw something odd but couldn't pin it down" is
more honest than either ignoring it or reporting it as fact.

- **An expired catalogue's link still seems to open (seen while clicking
  around manually).** My automated tests for `getPublishedCatalogue` all
  pass correctly: a draft catalogue returns "not found," and an expired one
  returns the proper "this catalogue has expired" notice. This observation
  might actually be a side effect of Bug 6 above (the admin showing the
  wrong status), or it might be a stale browser/server cache. I was never
  able to reproduce it on demand, so it stays unconfirmed.
- **A handful of smaller UI quirks:** the "Contact Us" button, the catalogue
  grid not refreshing right after you create a new one, form values that
  stick around after an enquiry is submitted, the archive multi-select not
  restoring correctly, and the "No City" count. These would need a manual
  check, or a dedicated Playwright test, to confirm one way or the other.
- **Not actually bugs — just things that are switched off in this
  environment on purpose:** the newsletter sign-up and the image upload both
  fail, but that's because Mailchimp and S3 are intentionally left
  unconfigured here, exactly as the README explains.
- **Probably just normal behaviour, not a bug:** the two login roles sharing
  a session across browser tabs (cookies work per-browser, not per-tab, so
  this is expected), and the fact that staff can still see `/admin` in the
  URL bar even though their view is restricted.
- **A deliberate product decision, not a bug:** archiving a product removes
  it from any catalogue it was listed in. This is documented behaviour,
  called out directly in a code comment — though whether it's the *right*
  behaviour, and what it does to catalogue counts, still feels worth
  questioning as a product decision.
