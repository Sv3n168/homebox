// Fork only: end-to-end checks for the features this fork adds on top of
// Homebox (lending, box check, bulk move, places with sub-locations, offline
// edits, logo). They run with the upstream suite on every PR, including the
// "Update vom Original" PRs, so an upstream change that breaks one shows up
// before it reaches the server. Each test creates its own data via the API.
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

const EMAIL = "demo@example.com";
const PASSWORD = "demodemo";

type Entity = { quantity: number; lentTo?: string; tags?: unknown[]; parent?: { id: string; name: string } | null };
type Api = {
  create: (body: Record<string, unknown>) => Promise<{ id: string; name: string }>;
  get: (id: string) => Promise<Entity>;
  inbox: () => Promise<{ id: string } | undefined>;
  exists: (id: string) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  update: (id: string, patch: Record<string, unknown>) => Promise<void>;
  itemType: string;
  locationType: string;
};

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function api(request: APIRequestContext): Promise<Api> {
  const login = await request.post("/api/v1/users/login", { data: { username: EMAIL, password: PASSWORD } });
  expect(login.ok()).toBeTruthy();
  const { token } = await login.json();
  const headers = { Authorization: token };

  const types: { id: string; isLocation: boolean }[] = await (
    await request.get("/api/v1/entity-types", { headers })
  ).json();
  const itemType = types.find(t => !t.isLocation)!.id;
  const locationType = types.find(t => t.isLocation)!.id;

  return {
    itemType,
    locationType,
    async create(body) {
      const res = await request.post("/api/v1/entities", {
        headers,
        data: { description: "", quantity: 1, tagIds: [], ...body },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return res.json();
    },
    async get(id) {
      const res = await request.get(`/api/v1/entities/${id}`, { headers });
      expect(res.ok()).toBeTruthy();
      return res.json();
    },
    async inbox() {
      const res = await request.get("/api/v1/entities?isLocation=true&filterChildren=false", { headers });
      expect(res.ok()).toBeTruthy();
      const body = await res.json();
      const locations: { id: string; name: string }[] = body.items ?? body;
      return locations.find(l => l.name === "Unsortiert");
    },
    async exists(id) {
      return (await request.get(`/api/v1/entities/${id}`, { headers })).ok();
    },
    async update(id, patch) {
      const res = await request.patch(`/api/v1/entities/${id}`, { headers, data: { id, ...patch } });
      expect(res.ok(), await res.text()).toBeTruthy();
    },
    async remove(id) {
      expect((await request.delete(`/api/v1/entities/${id}`, { headers })).ok()).toBeTruthy();
    },
  };
}

/**
 * Logs in through the API and hands the session to the browser as host-only
 * cookies. The login page sets them with Domain=localhost, which WebKit does
 * not keep, so the session would be gone after the next page load. (Real
 * installations use a real host name; the login form itself is covered by the
 * upstream login tests.)
 */
async function login(page: Page, request: APIRequestContext) {
  const res = await request.post("/api/v1/users/login", { data: { username: EMAIL, password: PASSWORD } });
  expect(res.ok()).toBeTruthy();
  const { token, attachmentToken } = await res.json();
  const url = test.info().project.use.baseURL ?? "http://localhost:3000";
  await page.context().addCookies([
    { name: "hb.auth.token", value: String(token).replace(/^Bearer /, ""), url, httpOnly: true, sameSite: "Lax" },
    { name: "hb.auth.remember", value: "false", url, httpOnly: true, sameSite: "Lax" },
    { name: "hb.auth.session", value: "true", url, sameSite: "Lax" },
    { name: "hb.auth.attachment_token", value: attachmentToken ?? "", url, sameSite: "Lax" },
  ]);
  await page.goto("/home");
  await expect(page).toHaveURL("/home");
  // The app finishes starting (router, first requests) after the load event.
  // Firefox and WebKit abort a page.goto issued while that is still going on.
  await page.waitForLoadState("networkidle");
}

test.describe("Fork features", () => {
  // Several tests hold back or drop API requests with context.route. In Firefox
  // and WebKit that does not see the requests of a page a service worker
  // controls (Playwright's documented limit), so the "dead" connection let
  // writes through. None of these tests is about the service worker.
  test.use({ serviceWorkers: "block" });

  // On failure, print what the page showed: CI keeps traces only as artifacts.
  const consoleLines: string[] = [];
  test.beforeEach(({ page }) => {
    consoleLines.length = 0;
    page.on("console", m => consoleLines.push(`${m.type()}: ${m.text()}`));
    page.on("pageerror", e => consoleLines.push(`pageerror: ${e.message}`));
    page.on("requestfailed", r =>
      consoleLines.push(`requestfailed: ${r.method()} ${r.url()} ${r.failure()?.errorText}`)
    );
    page.on("response", r => {
      if (r.status() >= 400) consoleLines.push(`http ${r.status()}: ${r.request().method()} ${r.url()}`);
    });
  });
  test.afterEach(async ({ page }, info) => {
    if (info.status === info.expectedStatus) return;
    const body = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    console.log(`--- [${info.project.name}] ${info.title} @ ${page.url()}\n${body.slice(0, 1500)}`);
    console.log(consoleLines.slice(-40).join("\n"));
  });

  test("shows the custom logo", async ({ page }) => {
    await page.goto("/");
    const logo = page.locator("img[src$='/logo.png']").first();
    // First test of a shard: a cold WebKit can take longer than 5 s to render.
    await expect(logo).toBeVisible({ timeout: 15_000 });
    expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test("lends an item and marks it returned", async ({ page, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Lend ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${item.id}`);
    await page.getByRole("button", { name: "Lend", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("input").first().fill("Anna");
    await dialog.getByRole("button", { name: "Lend", exact: true }).click();

    await expect(page.getByTestId("lent-banner")).toContainText("Lent to Anna");
    expect((await a.get(item.id)).lentTo).toBe("Anna");

    await page.getByTestId("lent-return").click();
    await expect(page.getByTestId("lent-banner")).toHaveCount(0);
    await expect.poll(async () => (await a.get(item.id)).lentTo ?? "").toBe("");
  });

  test("checks a box and flags a missing item", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const box = await a.create({ name: `Check ${id}`, entityTypeId: a.locationType });
    await a.create({ name: `Here ${id}`, entityTypeId: a.itemType, parentId: box.id });
    const gone = await a.create({ name: `Gone ${id}`, entityTypeId: a.itemType, parentId: box.id });

    await login(page, request);
    await page.goto(`/location/${box.id}/check`);
    const rows = page.getByTestId("box-check-row");
    await expect(rows).toHaveCount(2);
    await rows
      .filter({ hasText: `Here ${id}` })
      .getByTestId("box-check-present")
      .click();
    await expect(page.getByTestId("box-check-progress")).toContainText("1 of 2");

    // Leaving the page keeps the answers given so far.
    await page.reload();
    await expect(page.getByTestId("box-check-restored")).toBeVisible();
    await expect(page.getByTestId("box-check-progress")).toContainText("1 of 2");

    await rows
      .filter({ hasText: `Gone ${id}` })
      .getByTestId("box-check-missing")
      .click();
    await page.getByTestId("box-check-finish").click();

    const done = page.getByTestId("box-check-done");
    await expect(done).toContainText("1 missing");
    await expect(page.getByTestId("box-check-summary-missing")).toContainText(`Gone ${id}`);
    await expect.poll(async () => ((await a.get(gone.id)).tags ?? []).length).toBe(1);

    // Finished: the next check starts fresh.
    await page.goto(`/location/${box.id}/check`);
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId("box-check-restored")).toHaveCount(0);
  });

  test("a box check does not ask about lent items", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const box = await a.create({ name: `Lent box ${id}`, entityTypeId: a.locationType });
    await a.create({ name: `Here ${id}`, entityTypeId: a.itemType, parentId: box.id });
    const away = await a.create({ name: `Away ${id}`, entityTypeId: a.itemType, parentId: box.id });
    await a.update(away.id, { lending: { lentTo: "Ben", lentDate: "2026-01-01" } });

    await login(page, request);
    await page.goto(`/location/${box.id}/check`);
    await expect(page.getByTestId("box-check-row")).toHaveCount(1);
    await expect(page.getByTestId("box-check-lent-row")).toContainText(`Away ${id}`);
    await page.getByTestId("box-check-row").getByTestId("box-check-present").click();
    await page.getByTestId("box-check-finish").click();
    await expect(page.getByTestId("box-check-done")).toContainText("0 missing");
    expect((await a.get(away.id)).tags ?? []).toHaveLength(0);
  });

  test("marks a missing item as found again", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const box = await a.create({ name: `Lost ${id}`, entityTypeId: a.locationType });
    const other = await a.create({ name: `Found box ${id}`, entityTypeId: a.locationType });
    const one = await a.create({ name: `Key ${id}`, entityTypeId: a.itemType, parentId: box.id });
    const two = await a.create({ name: `Torch ${id}`, entityTypeId: a.itemType, parentId: box.id });

    await login(page, request);
    await page.goto(`/location/${box.id}/check`);
    const rows = page.getByTestId("box-check-row");
    await expect(rows).toHaveCount(2);
    for (let i = 0; i < 2; i++) await rows.nth(i).getByTestId("box-check-missing").click();
    await page.getByTestId("box-check-finish").click();
    await expect(page.getByTestId("box-check-done")).toContainText("2 missing");

    // From the list of missing items: found where it belongs.
    await page.goto("/missing");
    const row = page.getByTestId("missing-row").filter({ hasText: `Key ${id}` });
    await row.getByTestId("found").click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => ((await a.get(one.id)).tags ?? []).length).toBe(0);

    // From the item page: found in another box.
    await page.goto(`/item/${two.id}`);
    await expect(page.getByTestId("missing-banner")).toBeVisible();
    await page.getByTestId("missing-banner").getByTestId("found-in").click();
    await page.getByTestId("box-picker-search").fill(`Found box ${id}`);
    await page
      .getByTestId("box-picker-option")
      .filter({ hasText: `Found box ${id}` })
      .click();
    await expect(page.getByTestId("missing-banner")).toHaveCount(0);
    await expect.poll(async () => (await a.get(two.id)).parent?.id).toBe(other.id);
    expect((await a.get(two.id)).tags ?? []).toHaveLength(0);
  });

  test("moves several items into another box at once", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const from = await a.create({ name: `From ${id}`, entityTypeId: a.locationType });
    const to = await a.create({ name: `Target ${id}`, entityTypeId: a.locationType });
    const one = await a.create({ name: `One ${id}`, entityTypeId: a.itemType, parentId: from.id });
    const two = await a.create({ name: `Two ${id}`, entityTypeId: a.itemType, parentId: from.id });

    await login(page, request);
    await page.goto(`/location/${from.id}`);
    await page.getByRole("checkbox", { name: "Select All" }).click();
    await expect(page.getByTestId("selection-bar")).toContainText("2");
    await page.getByTestId("selection-move").click();
    await page.getByTestId("box-picker-search").fill(`Target ${id}`);
    await page
      .getByTestId("box-picker-option")
      .filter({ hasText: `Target ${id}` })
      .click();

    await expect.poll(async () => (await a.get(one.id)).parent?.id).toBe(to.id);
    await expect.poll(async () => (await a.get(two.id)).parent?.id).toBe(to.id);
  });

  test("undoing a move puts an item without a box back", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const box = await a.create({ name: `Shelf box ${id}`, entityTypeId: a.locationType });
    const lamp = await a.create({ name: `Lamp ${id}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${lamp.id}`);
    await page.getByTestId("item-move").click();
    await page.getByTestId("box-picker-search").fill(`Shelf box ${id}`);
    await page
      .getByTestId("box-picker-option")
      .filter({ hasText: `Shelf box ${id}` })
      .click();
    await expect.poll(async () => (await a.get(lamp.id)).parent?.id).toBe(box.id);

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await a.get(lamp.id)).parent?.id ?? null).toBeNull();
  });

  test("sub-locations can be sorted and the choice is remembered", async ({ page, request }) => {
    const a = await api(request);
    const cellar = await a.create({ name: `Cellar ${uid()}`, entityTypeId: a.locationType });
    for (const name of ["🎁 Box 10 / Gifts", "🧺 Box 1 / Household", "🛢️Box 2 / Paint"]) {
      await a.create({ name, entityTypeId: a.locationType, parentId: cellar.id });
    }

    await login(page, request);
    await page.goto(`/location/${cellar.id}`);
    const cards = page.locator('a[href^="/location/"]').filter({ hasText: /Box \d+/ });
    // By default by name: the emoji does not count, 2 comes before 10.
    await expect(cards).toHaveText([/Box 1 /, /Box 2 /, /Box 10 /]);

    await page.getByTestId("location-sort").click();
    await page.getByRole("option", { name: "Newest first" }).click();
    await expect(cards).toHaveText([/Box 2 /, /Box 1 /, /Box 10 /]);
    await page.getByTestId("location-sort").click();
    await page.getByRole("option", { name: "Name Z–A" }).click();
    await expect(cards).toHaveText([/Box 10 /, /Box 2 /, /Box 1 /]);

    await page.reload();
    await expect(cards).toHaveText([/Box 10 /, /Box 2 /, /Box 1 /]);
  });

  test("boxes in the picker of the sort page can be sorted", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    // The page uses the first "Unsortiert"; another browser may have made one at the same time.
    if (!(await a.inbox())) await a.create({ name: "Unsortiert", entityTypeId: a.locationType });
    const lamp = await a.create({ name: `Lamp ${id}`, entityTypeId: a.itemType, parentId: (await a.inbox())!.id });
    const room = await a.create({ name: `Room ${id}`, entityTypeId: a.locationType });
    for (const name of [`🎁 Box 10 ${id}`, `🧺 Box 1 ${id}`, `🛢️Box 2 ${id}`]) {
      await a.create({ name, entityTypeId: a.locationType, parentId: room.id });
    }

    await login(page, request);
    await page.goto("/sort");
    await page.getByTestId("sort-row").filter({ hasText: lamp.name }).getByTestId("sort-into").click();
    const picker = page.getByRole("dialog");
    const boxes = picker.getByTestId("box-picker-option").filter({ hasText: new RegExp(`Box \\d+ ${id}`) });
    await expect(boxes).toHaveText([/Box 1 /, /Box 2 /, /Box 10 /]);

    await picker.getByTestId("location-sort").click();
    await page.getByRole("option", { name: "Newest first" }).click();
    await expect(boxes).toHaveText([/Box 2 /, /Box 1 /, /Box 10 /]);
    await picker.getByTestId("location-sort").click();
    await page.getByRole("option", { name: "Name Z–A" }).click();
    await expect(boxes).toHaveText([/Box 10 /, /Box 2 /, /Box 1 /]);

    // The picker stayed open and still picks.
    await boxes.first().click();
    await expect.poll(async () => (await a.get(lamp.id)).parent?.name ?? "").toBe(`🎁 Box 10 ${id}`);
  });

  test("places with sub-locations list them first and fold their own items", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const place = await a.create({ name: `Cellar ${id}`, entityTypeId: a.locationType });
    await a.create({ name: `Shelf ${id}`, entityTypeId: a.locationType, parentId: place.id });
    await a.create({ name: `Ladder ${id}`, entityTypeId: a.itemType, parentId: place.id });
    const flat = await a.create({ name: `Flat ${id}`, entityTypeId: a.locationType });
    await a.create({ name: `Room ${id}`, entityTypeId: a.locationType, parentId: flat.id });

    await login(page, request);
    await page.goto(`/location/${place.id}`);
    await expect(page.getByText(`Shelf ${id}`)).toBeVisible();
    await expect(page.getByText(`Ladder ${id}`)).toHaveCount(0);
    await page.getByTestId("jump-direct-items").click();
    await expect(page.getByText(`Ladder ${id}`)).toBeVisible();

    // No direct items: neither the hint nor an empty item list.
    await page.goto(`/location/${flat.id}`);
    await expect(page.getByText(`Room ${id}`)).toBeVisible();
    await expect(page.getByTestId("jump-direct-items")).toHaveCount(0);
    await expect(page.getByTestId("toggle-direct-items")).toHaveCount(0);
  });

  test("changes a quantity offline and syncs it later", async ({ page, context, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Offline ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${item.id}`);
    const stepper = page.getByTestId("quantity-stepper");
    await expect(stepper).toContainText("1");
    await page.waitForLoadState("networkidle");

    await context.setOffline(true);
    await stepper.getByRole("button", { name: "+1" }).click();
    await expect(stepper).toContainText("2");
    await expect(page.getByTestId("offline-pending-count").filter({ visible: true })).toHaveText("1");
    expect((await a.get(item.id)).quantity).toBe(1);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(async () => (await a.get(item.id)).quantity, { timeout: 20_000 }).toBe(2);
    await expect(page.getByTestId("offline-pending-count")).toHaveCount(0, { timeout: 20_000 });
  });

  test("opens quickly from the device copy when the server does not answer", async ({ page, context, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Cellar jar ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${item.id}`);
    await expect(page.getByRole("heading", { name: item.name })).toBeVisible();
    await page.waitForLoadState("networkidle");

    // Weak signal: the phone thinks it is online, but API requests do not
    // answer (they are dropped after 20 s so the browser can close cleanly).
    await context.route("**/api/v1/**", route => {
      setTimeout(() => route.abort().catch(() => {}), 20_000);
    });
    try {
      const started = Date.now();
      await page.reload();
      await expect(page.getByRole("heading", { name: item.name })).toBeVisible({ timeout: 15_000 });
      // Before: every request waited 10 s for its timeout, one after the other.
      expect(Date.now() - started).toBeLessThan(9_000);
    } finally {
      await context.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("saving with a dead connection is queued quickly and sent once back", async ({ page, context, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Dead zone ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${item.id}`);
    const stepper = page.getByTestId("quantity-stepper");
    await expect(stepper).toContainText("1");
    await page.waitForLoadState("networkidle");

    // Signal gone, the app has not noticed yet: requests neither answer nor fail.
    let dead = true;
    await context.route("**/api/v1/**", route => {
      const wait = () => (dead ? setTimeout(wait, 250) : route.continue().catch(() => {}));
      wait();
    });
    try {
      const started = Date.now();
      await stepper.getByRole("button", { name: "+1" }).click();
      await expect(stepper).toContainText("2", { timeout: 10_000 });
      // Before: the save waited until the browser gave up (minutes).
      expect(Date.now() - started).toBeLessThan(6_000);
      expect((await a.get(item.id)).quantity).toBe(1);

      dead = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect.poll(async () => (await a.get(item.id)).quantity, { timeout: 20_000 }).toBe(2);
    } finally {
      dead = false;
      await context.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("waits for a slow server instead of showing the old copy", async ({ page, context, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Slow jar ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto(`/item/${item.id}`);
    const stepper = page.getByTestId("quantity-stepper");
    await expect(stepper).toContainText("1");
    await page.waitForLoadState("networkidle");

    // Changed elsewhere; the server now takes 4 s per item request but is reachable.
    await a.update(item.id, { quantity: 7 });
    await context.route(`**/api/v1/entities/${item.id}*`, async route => {
      await new Promise(resolve => setTimeout(resolve, 4_000));
      await route.continue().catch(() => {});
    });
    try {
      await page.reload();
      await expect(stepper).toContainText("7", { timeout: 15_000 });
      await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    } finally {
      await context.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("deleting a location moves it with its contents to the trash, and restores it", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const shelf = await a.create({ name: `Shelf ${id}`, entityTypeId: a.locationType });
    const box = await a.create({ name: `Box ${id}`, entityTypeId: a.locationType, parentId: shelf.id });
    const saw = await a.create({ name: `Saw ${id}`, entityTypeId: a.itemType, parentId: box.id });
    await a.remove(shelf.id);
    expect(await a.exists(saw.id)).toBe(false);

    await login(page, request);
    await page.goto("/trash");
    const entry = page.getByTestId("trash-entry").filter({ hasText: `Shelf ${id}` });
    await expect(entry).toContainText("2 entries inside");
    await entry.getByTestId("trash-restore").click();
    await expect(entry).toHaveCount(0);

    await expect.poll(() => a.exists(saw.id)).toBe(true);
    expect((await a.get(saw.id)).parent?.id).toBe(box.id);
    expect((await a.get(box.id)).parent?.id).toBe(shelf.id);
  });

  test("deletes a trash entry for good", async ({ page, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Old ${uid()}`, entityTypeId: a.itemType });
    await a.remove(item.id);

    await login(page, request);
    await page.goto("/trash");
    const entry = page.getByTestId("trash-entry").filter({ hasText: item.name });
    await entry.getByTestId("trash-purge").click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(entry).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("trash-entry").filter({ hasText: item.name })).toHaveCount(0);
    expect(await a.exists(item.id)).toBe(false);
  });

  test("a failed load is shown as an error, not as an empty list", async ({ page, request }) => {
    await login(page, request);
    let fail = true;
    await page.route(
      u => u.pathname === "/api/v1/entities" && u.searchParams.get("onlyLent") === "true",
      route => (fail ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue())
    );
    await page.goto("/lending");
    await expect(page.getByTestId("load-error")).toBeVisible();
    await expect(page.getByTestId("lending-none")).toHaveCount(0);

    fail = false;
    await page.getByTestId("load-error").getByRole("button").click();
    await expect(page.getByTestId("load-error")).toHaveCount(0);
  });

  test("lends from the lending page and takes it back", async ({ page, request }) => {
    const a = await api(request);
    const item = await a.create({ name: `Drill ${uid()}`, entityTypeId: a.itemType });

    await login(page, request);
    await page.goto("/lending");
    await page.getByTestId("lend-search").fill(item.name);
    await page.getByTestId("lend-search-result").filter({ hasText: item.name }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("input").first().fill("Ben");
    await dialog.getByRole("button", { name: "Lend", exact: true }).click();

    const row = page.getByTestId("lending-row").filter({ hasText: item.name });
    await expect(row).toContainText("Lent to Ben");
    await row.getByTestId("lending-return").click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => (await a.get(item.id)).lentTo ?? "").toBe("");
  });

  test("puts a used-up consumable on the shopping list and ticks it off", async ({ page, request }) => {
    const a = await api(request);
    const id = uid();
    const shelf = await a.create({ name: `Shelf ${id}`, entityTypeId: a.locationType });
    const oil = await a.create({ name: `Wood oil ${id}`, entityTypeId: a.itemType, parentId: shelf.id });

    await login(page, request);
    await page.goto(`/item/${oil.id}`);
    // Using the last one offers the list.
    await page.getByTestId("quantity-stepper").getByRole("button", { name: "-1" }).click();
    await page.getByRole("button", { name: "Restock" }).last().click();
    await expect(page.getByTestId("restock-banner")).toBeVisible();
    await expect.poll(async () => ((await a.get(oil.id)).tags ?? []).length).toBe(1);

    await page.goto("/home");
    await expect(page.getByTestId("restock-hint")).toBeVisible();
    await page.getByTestId("restock-hint").click();
    await expect(page).toHaveURL(/\/shopping$/);
    const row = page.getByTestId("restock-row").filter({ hasText: oil.name });
    await expect(row).toContainText(`Shelf ${id}`);
    await row.getByTestId("restock-bought").click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => ((await a.get(oil.id)).tags ?? []).length).toBe(0);
    expect((await a.get(oil.id)).quantity).toBe(1);
  });
});
