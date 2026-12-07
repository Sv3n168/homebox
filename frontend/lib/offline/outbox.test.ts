// Fork: queued offline writes belong to the account that made them.
import { IDBFactory, IDBDatabase as FakeIDBDatabase } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

vi.mock("../requests/access", () => ({
  AccessRedirectError: class AccessRedirectError extends Error {},
  accessFetch: (url: string, init?: RequestInit) => fetchMock(url, init),
}));

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

const patch = (entityId: string) => ({
  kind: "patch" as const,
  entityId,
  url: `/api/v1/entities/${entityId}`,
  body: { id: entityId, quantity: 2 },
  tenant: "default",
  headers: {},
  queuedAt: new Date().toISOString(),
  entityName: entityId,
});

const ctx = { tenant: "default", headers: {}, attachmentToken: null };

/** Fresh database and fresh module state, as after an app start. */
async function load() {
  vi.resetModules();
  const store = await import("./store");
  const sync = await import("./sync");
  return { store, sync };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  fetchMock.mockReset();
});

describe("outbox owner", () => {
  test("only the signed-in account sees its entries; entries without owner count for everyone", async () => {
    const { store } = await load();
    await store.addOutbox(patch("legacy")); // queued before owners existed
    await store.setOutboxUser("anna");
    await store.addOutbox(patch("a1"));
    await store.setOutboxUser("ben");
    await store.addOutbox(patch("b1"));

    expect((await store.listOutbox()).map(e => (e as { entityId: string }).entityId)).toEqual(["legacy", "b1"]);
    expect(await store.countOutbox()).toBe(3);

    await store.setOutboxUser("anna");
    expect((await store.listOutbox()).map(e => (e as { entityId: string }).entityId)).toEqual(["legacy", "a1"]);
  });

  test("the owner is remembered across app starts", async () => {
    let { store } = await load();
    await store.setOutboxUser("anna");
    ({ store } = await load()); // same database, new app start
    await store.loadOutboxUser();
    await store.addOutbox(patch("a1"));
    await store.setOutboxUser("ben");
    expect(await store.listOutbox()).toEqual([]);
  });

  test("a name from the server during the start-up read is not overwritten by the stored one", async () => {
    let { store } = await load();
    await store.setOutboxUser("anna");
    ({ store } = await load());
    const loading = store.loadOutboxUser();
    await store.setOutboxUser("ben"); // /users/self answered first
    await loading;
    await store.addOutbox(patch("b1"));
    expect((await store.listOutbox()).map(e => e.user)).toEqual(["ben"]);
  });
});

describe("flushOutbox asks who is signed in first", () => {
  test.each([
    ["the server fails", () => json(502, { error: "bad gateway" })],
    ["the answer names nobody", () => json(200, { item: {} })],
  ])("nothing goes up when %s", async (_, answer) => {
    const { store, sync } = await load();
    await store.setOutboxUser("anna");
    await store.addOutbox(patch("a1"));
    fetchMock.mockImplementation(() => Promise.resolve(answer()));

    const result = await sync.flushOutbox(ctx);

    expect(result).toEqual({ synced: 0, stoppedBy: "server" });
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual(["/api/v1/users/self"]);
    expect(await store.countOutbox()).toBe(1);
  });

  test("another account signed in: its own entries go up, the others stay", async () => {
    const { store, sync } = await load();
    await store.setOutboxUser("anna");
    await store.addOutbox(patch("a1"));
    fetchMock.mockImplementation((url, init) =>
      Promise.resolve(
        url.endsWith("/users/self") ? json(200, { item: { id: "ben" } }) : json(200, { id: init?.method })
      )
    );

    const result = await sync.flushOutbox(ctx);

    expect(result).toEqual({ synced: 0 });
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual(["/api/v1/users/self"]);
    expect(await store.countOutbox()).toBe(1);

    // Anna signs in again: now they go up.
    fetchMock.mockImplementation((url, init) =>
      Promise.resolve(
        url.endsWith("/users/self") ? json(200, { item: { id: "anna" } }) : json(200, { id: init?.method })
      )
    );
    expect(await sync.flushOutbox(ctx)).toEqual({ synced: 1 });
    expect(await store.countOutbox()).toBe(0);
  });
});

describe("database connection", () => {
  test("a connection closed by the system (iOS after suspension) is opened again", async () => {
    const { store } = await load();
    await store.setMeta("x", 1);
    const spy = vi.spyOn(FakeIDBDatabase.prototype, "transaction").mockImplementationOnce(() => {
      throw new DOMException("The database connection is closing.", "InvalidStateError");
    });
    await store.addOutbox(patch("after-suspend"));
    expect(spy).toHaveBeenCalledTimes(2); // failed once, then on a fresh connection
    spy.mockRestore();
    expect((await store.listOutbox()).map(e => (e as { entityId: string }).entityId)).toEqual(["after-suspend"]);
  });

  test("other errors are not retried", async () => {
    const { store } = await load();
    await store.setMeta("x", 1); // opened; fake-indexeddb itself uses transaction() while opening
    const spy = vi.spyOn(FakeIDBDatabase.prototype, "transaction").mockImplementation(() => {
      throw new DOMException("no such store", "NotFoundError");
    });
    await expect(store.getMeta("x")).rejects.toThrow("no such store");
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe("a tag made offline that the server refuses", () => {
  test("the edit using it goes up without it instead of waiting forever", async () => {
    const { store, sync } = await load();
    const tempId = "offline-11111111-1111-4111-8111-111111111111";
    await store.addOutbox({
      kind: "tag",
      tempId,
      url: "/api/v1/tags",
      body: { name: "Keller" },
      tenant: "default",
      headers: {},
      queuedAt: new Date().toISOString(),
    });
    await store.addOutbox({ ...patch("item1"), body: { id: "item1", quantity: 3, tagIds: ["t-existing", tempId] } });
    fetchMock.mockImplementation((url, init) => {
      if (url.endsWith("/users/self")) return Promise.resolve(json(200, { item: { id: "anna" } }));
      if (url.endsWith("/tags") && !init?.method) return Promise.resolve(json(200, []));
      if (url.endsWith("/tags")) return Promise.resolve(json(422, { error: "invalid name" }));
      return Promise.resolve(json(200, {}));
    });

    await sync.flushOutbox(ctx);

    // The tag stays visible as failed; the edit went up with the rest.
    const left = await store.listOutbox();
    expect(left.map(e => [e.kind, e.error])).toEqual([["tag", expect.stringContaining("422")]]);
    const sent = fetchMock.mock.calls.find(c => c[1]?.method === "PATCH");
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ id: "item1", quantity: 3, tagIds: ["t-existing"] });
  });
});

describe("answers about the account", () => {
  test("stored before a collection was picked, found when asked with one (cold start offline)", async () => {
    vi.resetModules();
    const store = await import("./store");
    const { offlineHooks } = await import("./adapter");
    await store.putResponse("default", "/api/v1/users/self", { item: { id: "anna" } });
    await store.putResponse("default", "/api/v1/groups/statistics", { totalItems: 3 });
    const ask = (url: string) => offlineHooks.fallback({ method: "GET", url, headers: { "X-Tenant": "g1" } });

    expect(await ask("/api/v1/users/self")).toEqual({ status: 200, data: { item: { id: "anna" } } });
    // Collection data stays with its collection.
    expect(await ask("/api/v1/groups/statistics")).not.toEqual({ status: 200, data: { totalItems: 3 } });
  });
});
