import assert from "node:assert/strict";
import test from "node:test";
import { computeReorderedPhotoIds } from "../src/lib/gallery-order";
import {
  formatFavoriteNotesText,
  formatLightroomAndNotesText,
  MAX_FAVORITE_NOTE_LENGTH,
  normalizeFavoriteNote,
  type FavoriteNoteItem,
} from "../src/lib/favorite-notes";
import {
  createFavoriteSync,
  type FavoriteList,
  type FavoriteSaveFailure,
  type FavoriteSaveRequest,
  type FavoriteSaveResult,
} from "../src/lib/favorite-sync";
import {
  MAX_SELECTED_DOWNLOAD_PHOTOS,
  parseSelectedPhotoIds,
} from "../src/lib/gallery-download";

// ─── helpers ──────────────────────────────────────────────────────────────────

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setupSync() {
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
    onListCreated: (list, provisionalId) =>
      created.push([provisionalId, list.id]),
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

// ─── computeReorderedPhotoIds ─────────────────────────────────────────────────

test("computeReorderedPhotoIds reorders all photos in a gallery", () => {
  const all = ["a", "b", "c", "d", "e"];

  // Reverse order
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["e", "d", "c", "b", "a"]),
    ["e", "d", "c", "b", "a"],
  );

  // Partial reordering leaves unmentioned at end in original order
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["c", "a"]),
    ["c", "a", "b", "d", "e"],
  );

  // Same order returns a copy
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["a", "b", "c", "d", "e"]),
    ["a", "b", "c", "d", "e"],
  );

  // Empty requested returns a copy
  assert.deepEqual(
    computeReorderedPhotoIds(all, []),
    ["a", "b", "c", "d", "e"],
  );
});

test("computeReorderedPhotoIds with subsetMemberIds preserves exact slots of photos outside the subset", () => {
  // Photos a, b, c are in one folder (subset); d, e are outside
  const all = ["a", "b", "c", "d", "e"];
  const subset = new Set(["a", "b", "c"]);

  // Reorder only a, b inside the subset — d and e stay at slots 3, 4
  const result = computeReorderedPhotoIds(all, ["b", "a"], subset);
  assert.deepEqual(result, ["b", "a", "c", "d", "e"]);

  // Move c to front, a to second — d and e stay at exact original slots (3, 4)
  const result2 = computeReorderedPhotoIds(all, ["c", "a"], subset);
  assert.deepEqual(result2, ["c", "a", "b", "d", "e"]);

  // Only reordering one of the subset members
  const result3 = computeReorderedPhotoIds(all, ["b"], subset);
  assert.deepEqual(result3, ["b", "a", "c", "d", "e"]);

  // Reordering with out-of-scope IDs in requestedOrderedIds:
  // d and e are NOT in the subset, so they stay at their exact indices
  const result4 = computeReorderedPhotoIds(all, ["c", "a", "e", "b", "d"], subset);
  assert.deepEqual(result4, ["c", "a", "b", "d", "e"]);
});

test("computeReorderedPhotoIds partial page reordering preserves unmentioned subset members immediately after explicitly ordered IDs", () => {
  // Subset of 6 photos, only first 3 shown on the page
  const all = ["a", "b", "c", "d", "e", "f"];
  const subset = new Set(["a", "b", "c", "d", "e", "f"]);

  // User drags c to front, then a to first — d and e are unmentioned but still in subset
  const result = computeReorderedPhotoIds(all, ["c", "a"], subset);
  assert.deepEqual(result, ["c", "a", "b", "d", "e", "f"]);

  // User reorders subset within a larger gallery (subset != all)
  const larger = ["x", "a", "b", "c", "y"];
  const pageSubset = new Set(["a", "b", "c"]);
  const result2 = computeReorderedPhotoIds(larger, ["c", "a"], pageSubset);
  assert.deepEqual(result2, ["x", "c", "a", "b", "y"]);
});

test("computeReorderedPhotoIds safely ignores unknown and duplicate IDs in requestedOrderedIds", () => {
  const all = ["a", "b", "c"];

  // Unknown IDs are ignored
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["c", "unknown", "b", "fake"]),
    ["c", "b", "a"],
  );

  // Duplicate IDs are ignored (first occurrence wins)
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["a", "b", "a", "c"]),
    ["a", "b", "c"],
  );

  // Mixed: unknown + duplicate + valid
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["b", "missing", "a", "b", "c"]),
    ["b", "a", "c"],
  );
});

test("computeReorderedPhotoIds empty or single-item subset returns unchanged copy", () => {
  const all = ["a", "b", "c"];

  // Empty subset (subsetMemberIds = empty set)
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["a"], new Set()),
    ["a", "b", "c"],
  );

  // Single-item subset
  const singleSubset = new Set(["b"]);
  assert.deepEqual(
    computeReorderedPhotoIds(all, ["b"], singleSubset),
    ["a", "b", "c"],
  );

  // Empty allOrderedIds
  assert.deepEqual(
    computeReorderedPhotoIds([], ["a"]),
    [],
  );

  // Single item in all
  assert.deepEqual(
    computeReorderedPhotoIds(["x"], ["x"]),
    ["x"],
  );
});

// ─── normalizeFavoriteNote ────────────────────────────────────────────────────

test("normalizeFavoriteNote trims whitespace, collapses newlines/tabs/multiple spaces, caps at 300 chars", () => {
  assert.equal(normalizeFavoriteNote("  hello  "), "hello");
  assert.equal(normalizeFavoriteNote("hello\nworld"), "hello world");
  assert.equal(normalizeFavoriteNote("hello\tworld"), "hello world");
  assert.equal(normalizeFavoriteNote("hello\r\nworld"), "hello world");
  assert.equal(normalizeFavoriteNote("hello   world"), "hello world");
  assert.equal(
    normalizeFavoriteNote("  \n\r\t  hello   world  \n  "),
    "hello world",
  );

  // Cap at MAX_FAVORITE_NOTE_LENGTH (300)
  const long = "a".repeat(500);
  assert.equal(normalizeFavoriteNote(long)!.length, MAX_FAVORITE_NOTE_LENGTH);
  assert.equal(MAX_FAVORITE_NOTE_LENGTH, 300);

  // Returns null for blank / non-string inputs
  assert.equal(normalizeFavoriteNote(""), null);
  assert.equal(normalizeFavoriteNote("   "), null);
  assert.equal(normalizeFavoriteNote("\n\t"), null);
  assert.equal(normalizeFavoriteNote(null as unknown as string), null);
  assert.equal(normalizeFavoriteNote(undefined as unknown as string), null);
  assert.equal(normalizeFavoriteNote(123 as unknown as string), null);
  assert.equal(normalizeFavoriteNote(true as unknown as string), null);
  assert.equal(normalizeFavoriteNote({} as unknown as string), null);
});

// ─── formatFavoriteNotesText ──────────────────────────────────────────────────

test("formatFavoriteNotesText includes only items with non-empty notes as filename — note lines", () => {
  const items: FavoriteNoteItem[] = [
    { filename: "a.jpg", note: "Keep this" },
    { filename: "b.jpg", note: "" },
    { filename: "c.jpg", note: null as unknown as string },
    { filename: "d.jpg", note: "And this" },
    { filename: "  ", note: "ignored blank filename" },
  ];

  assert.equal(
    formatFavoriteNotesText(items),
    "a.jpg — Keep this\nd.jpg — And this",
  );
});

test("formatFavoriteNotesText handles empty input and all-blank notes", () => {
  assert.equal(formatFavoriteNotesText([]), "");
  assert.equal(
    formatFavoriteNotesText([
      { filename: "x.jpg", note: "" },
      { filename: "y.jpg", note: null as unknown as string },
    ]),
    "",
  );
});

// ─── formatLightroomAndNotesText ──────────────────────────────────────────────

test("formatLightroomAndNotesText combines stripped Lightroom filenames and notes section cleanly", () => {
  const items: FavoriteNoteItem[] = [
    { filename: "IMG_0001.JPG", note: "Album cover" },
    { filename: "IMG_0002.JPG", note: null as unknown as string },
    { filename: "IMG_0003.JPG", note: "Detail shot" },
  ];

  const result = formatLightroomAndNotesText(items);
  assert.ok(result.includes("IMG_0001"));
  assert.ok(result.includes("IMG_0002"));
  assert.ok(result.includes("IMG_0003"));
  assert.ok(result.includes("Notes:"));
  // formatFavoriteNotesText uses original filenames (not stripped)
  assert.ok(result.includes("IMG_0001.JPG — Album cover"));
  assert.ok(result.includes("IMG_0003.JPG — Detail shot"));
});

test("formatLightroomAndNotesText omits the Notes: section when there are no notes", () => {
  const items: FavoriteNoteItem[] = [
    { filename: "IMG_0001.JPG", note: "" },
    { filename: "IMG_0002.JPG", note: null as unknown as string },
  ];

  const result = formatLightroomAndNotesText(items);
  assert.ok(result.includes("IMG_0001"));
  assert.ok(result.includes("IMG_0002"));
  assert.equal(result.includes("Notes:"), false);
});

test("formatLightroomAndNotesText handles empty items array", () => {
  assert.equal(formatLightroomAndNotesText([]), "");
});

// ─── parseSelectedPhotoIds ────────────────────────────────────────────────────

test("parseSelectedPhotoIds parses comma-separated strings and string arrays", () => {
  assert.deepEqual(
    parseSelectedPhotoIds("a,b,c"),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    parseSelectedPhotoIds(["a", "b", "c"]),
    ["a", "b", "c"],
  );

  // Mixed: comma-separated array element
  assert.deepEqual(
    parseSelectedPhotoIds(["a,b", "c"]),
    ["a", "b", "c"],
  );
});

test("parseSelectedPhotoIds deduplicates IDs while preserving order", () => {
  assert.deepEqual(
    parseSelectedPhotoIds("a,b,a,c,b"),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    parseSelectedPhotoIds(["a,b", "b,c"]),
    ["a", "b", "c"],
  );
});

test("parseSelectedPhotoIds ignores empty tokens and tokens longer than 64 characters", () => {
  assert.deepEqual(
    parseSelectedPhotoIds("a,,b,  ,c"),
    ["a", "b", "c"],
  );

  const longId = "a".repeat(65);
  assert.deepEqual(
    parseSelectedPhotoIds(`a,${longId},b`),
    ["a", "b"],
  );

  // Exactly 64 chars is allowed
  const exact64 = "b".repeat(64);
  assert.deepEqual(
    parseSelectedPhotoIds(`a,${exact64}`),
    ["a", exact64],
  );
});

test("parseSelectedPhotoIds caps output at MAX_SELECTED_DOWNLOAD_PHOTOS (500)", () => {
  assert.equal(MAX_SELECTED_DOWNLOAD_PHOTOS, 500);

  const ids = Array.from({ length: 600 }, (_, i) => `p${i}`);
  const result = parseSelectedPhotoIds(ids);
  assert.equal(result.length, MAX_SELECTED_DOWNLOAD_PHOTOS);

  // Last included ID should be index 499
  assert.equal(result[499], "p499");
});

test("parseSelectedPhotoIds returns empty array for null/undefined/empty", () => {
  assert.deepEqual(parseSelectedPhotoIds(null), []);
  assert.deepEqual(parseSelectedPhotoIds(undefined), []);
  assert.deepEqual(parseSelectedPhotoIds(""), []);
  assert.deepEqual(parseSelectedPhotoIds([]), []);
});

// ─── createFavoriteSync (unfavorite clears notes entry) ───────────────────────

test("unfavoriting a photo clears its entry from list.notes if present", async () => {
  const { sync, succeed } = setupSync();
  const list: FavoriteList = {
    id: "list_1",
    name: "Favorites",
    photoIds: ["a", "b"],
    notes: { a: "Keep this", b: "Remove this" },
  };

  // Unfavorite photo "a" — should remove its notes entry
  sync.set(list, "a", false);
  await tick();
  await succeed(0);
  await sync.settled();

  assert.deepEqual(list.photoIds, ["b"]);
  assert.deepEqual(list.notes, { b: "Remove this" });
});

test("favoriting a photo does not affect notes entries of other photos", async () => {
  const { sync, succeed } = setupSync();
  const list: FavoriteList = {
    id: "list_1",
    name: "Favorites",
    photoIds: ["a"],
    notes: { a: "Existing note" },
  };

  // Add a new photo "b" — notes of "a" should remain untouched
  sync.set(list, "b", true);
  await tick();
  await succeed(0);
  await sync.settled();

  assert.deepEqual(list.photoIds, ["a", "b"]);
  assert.deepEqual(list.notes, { a: "Existing note" });
});

test("unfavoriting a photo that has no notes entry is a no-op for notes", async () => {
  const { sync, succeed } = setupSync();
  const list: FavoriteList = {
    id: "list_1",
    name: "Favorites",
    photoIds: ["a"],
    notes: {},
  };

  sync.set(list, "a", false);
  await tick();
  await succeed(0);
  await sync.settled();

  assert.deepEqual(list.photoIds, []);
  assert.deepEqual(list.notes, {});
});
