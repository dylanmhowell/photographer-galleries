/**
 * Optimistic Favorites updates for the client gallery.
 *
 * Changes apply to `list.photoIds` immediately and save in the background.
 * Each photo in a list has at most one request in flight; later clicks on the
 * same photo are coalesced into the final desired state.
 */

export type FavoriteList = {
  id: string;
  name: string;
  photoIds: string[];
  notes?: Record<string, string>;
};

export type FavoriteSaveRequest = {
  photoId: string;
  listId?: string;
  favorited: boolean;
};

export type FavoriteSaveResult =
  | {
      status: "saved";
      list: { id: string; name: string };
      favorited: boolean;
    }
  | { status: "unauthorized" }
  | { status: "error" };

export type FavoriteSaveFailure = {
  list: FavoriteList;
  photoId: string;
  favorited: boolean;
  reason: "unauthorized" | "error";
};

type FavoriteSyncOptions = {
  save: (request: FavoriteSaveRequest) => Promise<FavoriteSaveResult>;
  /** Called when a background save changes what is displayed. */
  onChange: () => void;
  /** Called when a provisional list receives its real id from the server. */
  onListCreated?: (list: FavoriteList, provisionalId: string) => void;
  /** Called when a provisional list could not be created on the server. */
  onListDiscarded?: (list: FavoriteList) => void;
  onFailure: (failure: FavoriteSaveFailure) => void;
};

type PendingFavorite = {
  list: FavoriteList;
  photoId: string;
  confirmed: boolean;
  desired: boolean;
  done: Promise<void>;
};

const PROVISIONAL_PREFIX = "pending-list-";

function applyFavorite(list: FavoriteList, photoId: string, favorited: boolean) {
  const present = list.photoIds.includes(photoId);
  if (favorited && !present) {
    list.photoIds.push(photoId);
  } else if (!favorited && present) {
    list.photoIds = list.photoIds.filter((id) => id !== photoId);
    if (list.notes && photoId in list.notes) {
      delete list.notes[photoId];
    }
  }
}

export function createFavoriteSync(options: FavoriteSyncOptions) {
  const pending = new Map<FavoriteList, Map<string, PendingFavorite>>();
  const creating = new Map<FavoriteList, Promise<FavoriteSaveResult>>();
  const createdIds = new Map<string, string>();
  let provisionalSeq = 0;

  const isProvisional = (list: FavoriteList) =>
    list.id.startsWith(PROVISIONAL_PREFIX);

  async function safeSave(request: FavoriteSaveRequest): Promise<FavoriteSaveResult> {
    try {
      return await options.save(request);
    } catch {
      return { status: "error" };
    }
  }

  async function saveFor(entry: PendingFavorite, favorited: boolean) {
    const { list, photoId } = entry;

    if (isProvisional(list)) {
      // Only the first save may create the default list; the rest wait for its id.
      const inFlight = creating.get(list);
      if (inFlight) {
        const result = await inFlight;
        if (result.status !== "saved") return result;
      } else {
        const provisionalId = list.id;
        const creation = safeSave({ photoId, favorited }).then((result) => {
          creating.delete(list);
          if (result.status === "saved") {
            list.id = result.list.id;
            list.name = result.list.name;
            createdIds.set(provisionalId, list.id);
            options.onListCreated?.(list, provisionalId);
            options.onChange();
          }
          return result;
        });
        creating.set(list, creation);
        return creation;
      }
    }

    return safeSave({ photoId, listId: list.id, favorited });
  }

  function finish(entry: PendingFavorite) {
    const entries = pending.get(entry.list);
    entries?.delete(entry.photoId);
    if (entries?.size === 0) {
      pending.delete(entry.list);
      if (isProvisional(entry.list)) options.onListDiscarded?.(entry.list);
    }
  }

  async function flush(entry: PendingFavorite) {
    // Let the caller record this entry before anything can settle.
    await Promise.resolve();

    while (entry.desired !== entry.confirmed) {
      const sent = entry.desired;
      const result = await saveFor(entry, sent);

      if (result.status !== "saved") {
        const wanted = entry.desired;
        applyFavorite(entry.list, entry.photoId, entry.confirmed);
        finish(entry);
        options.onChange();
        if (wanted !== entry.confirmed) {
          options.onFailure({
            list: entry.list,
            photoId: entry.photoId,
            favorited: wanted,
            reason: result.status,
          });
        }
        return;
      }

      entry.confirmed = result.favorited;
      if (result.favorited !== sent) {
        entry.desired = result.favorited;
        applyFavorite(entry.list, entry.photoId, result.favorited);
        options.onChange();
      }
    }

    finish(entry);
  }

  return {
    /** Placeholder for the default list the server creates on the first save. */
    createProvisionalList(): FavoriteList {
      provisionalSeq += 1;
      return {
        id: `${PROVISIONAL_PREFIX}${provisionalSeq}`,
        name: "Favorites",
        photoIds: [],
        notes: {},
      };
    },

    resolveListId(id: string): string {
      return createdIds.get(id) ?? id;
    },

    set(list: FavoriteList, photoId: string, favorited: boolean): void {
      const current = list.photoIds.includes(photoId);
      if (current === favorited) return;
      applyFavorite(list, photoId, favorited);

      let entries = pending.get(list);
      const existing = entries?.get(photoId);
      if (existing) {
        existing.desired = favorited;
        return;
      }

      if (!entries) {
        entries = new Map();
        pending.set(list, entries);
      }
      const entry: PendingFavorite = {
        list,
        photoId,
        confirmed: current,
        desired: favorited,
        done: Promise.resolve(),
      };
      entries.set(photoId, entry);
      entry.done = flush(entry);
    },

    hasPending(): boolean {
      return pending.size > 0;
    },

    /** Resolves once every change made so far has saved or rolled back. */
    async settled(): Promise<void> {
      while (pending.size > 0) {
        await Promise.all(
          Array.from(pending.values()).flatMap((entries) =>
            Array.from(entries.values(), (entry) => entry.done),
          ),
        );
      }
    },
  };
}
