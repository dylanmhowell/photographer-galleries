import assert from "node:assert/strict";
import test from "node:test";
import {
  createFavoriteSync,
  type FavoriteList,
  type FavoriteSaveFailure,
  type FavoriteSaveRequest,
  type FavoriteSaveResult,
} from "../src/lib/favorite-sync";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const calls: Array<{
    request: FavoriteSaveRequest;
    resolve: (result: FavoriteSaveResult) => void;
    reject: (error: Error) => void;
  }> = [];
  const failures: FavoriteSaveFailure[] = [];
  const created: Array<[string, string]> = [];
  const discarded: FavoriteList[] = [];

  const sync = createFavoriteSync({
    save: (request) =>
      new Promise((resolve, reject) => calls.push({ request, resolve, reject })),
    onChange: () => {},
    onListCreated: (list, provisionalId) => created.push([provisionalId, list.id]),
    onListDiscarded: (list) => discarded.push(list),
    onFailure: (failure) => failures.push(failure),
  });

  async function succeed(index: number, id = "list_1") {
    const call = calls[index]!;
    call.resolve({
      status: "saved",
      list: { id: call.request.listId ?? id, name: "Favorites" },
      favorited: call.request.favorited,
    });
    await tick();
  }

  return { sync, calls, failures, created, discarded, succeed };
}

const makeList = (photoIds: string[] = []): FavoriteList => ({
  id: "list_1",
  name: "Favorites",
  photoIds,
});

test("favorites apply immediately and save different photos in parallel", async () => {
  const { sync, calls, succeed } = setup();
  const list = makeList();

  sync.set(list, "a", true);
  sync.set(list, "b", true);
  assert.deepEqual(list.photoIds, ["a", "b"]);
  assert.equal(sync.hasPending(), true);

  await tick();
  assert.deepEqual(
    calls.map((c) => c.request),
    [
      { photoId: "a", listId: "list_1", favorited: true },
      { photoId: "b", listId: "list_1", favorited: true },
    ],
  );

  await succeed(0);
  await succeed(1);
  await sync.settled();
  assert.equal(sync.hasPending(), false);
});

test("rapid toggles on one photo are serialized and coalesced", async () => {
  const { sync, calls, succeed } = setup();
  const list = makeList();

  sync.set(list, "a", true);
  await tick();
  sync.set(list, "a", false);
  sync.set(list, "a", true);
  sync.set(list, "a", false);
  assert.equal(calls.length, 1);
  assert.deepEqual(list.photoIds, []);

  await succeed(0);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.request.favorited, false);
  assert.deepEqual(list.photoIds, []);

  sync.set(list, "a", true);
  sync.set(list, "a", false);
  await succeed(1);
  assert.equal(calls.length, 2);
  assert.equal(sync.hasPending(), false);
});

test("failed saves roll back to the last confirmed state", async () => {
  const { sync, calls, failures, succeed } = setup();
  const list = makeList(["a"]);

  sync.set(list, "a", false);
  await tick();
  await succeed(0);

  sync.set(list, "a", true);
  await tick();
  calls[1]!.reject(new Error("offline"));
  await sync.settled();

  assert.deepEqual(list.photoIds, []);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]!.reason, "error");
  assert.equal(failures[0]!.favorited, true);
});

test("the default list is created once and shared by concurrent favorites", async () => {
  const { sync, calls, created, succeed } = setup();
  const list = sync.createProvisionalList();
  const provisionalId = list.id;

  sync.set(list, "a", true);
  sync.set(list, "b", true);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.request.listId, undefined);

  await succeed(0, "real_list");
  assert.deepEqual(created, [[provisionalId, "real_list"]]);
  assert.equal(sync.resolveListId(provisionalId), "real_list");
  assert.equal(calls[1]!.request.listId, "real_list");

  await succeed(1);
  await sync.settled();
  assert.deepEqual(list.photoIds, ["a", "b"]);
});

test("a default list that fails to save is discarded", async () => {
  const { sync, calls, failures, discarded } = setup();
  const list = sync.createProvisionalList();

  sync.set(list, "a", true);
  sync.set(list, "b", true);
  await tick();
  calls[0]!.resolve({ status: "unauthorized" });
  await sync.settled();

  assert.equal(calls.length, 1);
  assert.deepEqual(list.photoIds, []);
  assert.deepEqual(discarded, [list]);
  assert.deepEqual(
    failures.map((f) => f.reason),
    ["unauthorized", "unauthorized"],
  );
});
