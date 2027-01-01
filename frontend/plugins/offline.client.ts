import { watch } from "vue";
import { loadIdMap, markOffline, offlineHooks, OFFLINE_ID_PREFIX } from "~~/lib/offline/adapter";
import { offlineState, rememberOnline } from "~~/lib/offline/state";
import { offlineStorageAvailable, getIdMap } from "~~/lib/offline/store";
import { loadSnapshotInfo, syncAll, type SyncContext } from "~~/lib/offline/sync";

/** A full download at most this often; outbox replays happen on every trigger. */
const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 2 * 60 * 1000;
const CHECK_INTERVAL_MS = 30 * 1000;
/** First retry of a failed full download; doubles up to SNAPSHOT_INTERVAL_MS. */
const RETRY_MIN_MS = 30 * 1000;
/** Pause between two reloads after a lost connection, doubled while they follow each other. */
const RECOVER_MIN_MS = 10_000;
const RECOVER_MAX_MS = 5 * 60_000;

export default defineNuxtPlugin(nuxtApp => {
  if (!offlineStorageAvailable()) {
    const noop = (force?: boolean) => Promise.resolve(void force);
    return { provide: { offlineSync: noop } };
  }

  // Ask the browser not to evict the offline copy under storage pressure.
  navigator.storage?.persist?.().catch(() => {});

  const prefs = useViewPreferences();
  const auth = useAuthContext();
  const router = useRouter();

  const context = (): SyncContext => {
    const collectionId = prefs.value.collectionId;
    return {
      tenant: collectionId || "default",
      headers: collectionId ? { "X-Tenant": collectionId } : {},
      attachmentToken: auth.attachmentToken,
    };
  };

  // When the next full download is due. A failed one (connection lost on
  // the way to the basement, a list that timed out) is retried soon, with
  // a growing pause, instead of only after the full interval.
  let nextSnapshotAt = 0;
  let snapshotFailures = 0;
  const sync = async (force = false) => {
    if (!auth.isAuthorized()) return;
    const snapshot = force || Date.now() >= nextSnapshotAt;
    if (!snapshot) return syncAll(context(), { snapshot });
    // Claimed now, so triggers while it runs do not start another one.
    nextSnapshotAt = Date.now() + SNAPSHOT_INTERVAL_MS;
    const before = offlineState.lastSnapshotAt;
    const wasOnline = offlineState.online;
    await syncAll(context(), { snapshot });
    if (offlineState.lastSnapshotAt !== before && offlineState.lastError === null) {
      snapshotFailures = 0;
    } else if (!wasOnline) {
      // Tried while known offline: due again as soon as the server answers.
      nextSnapshotAt = 0;
    } else {
      snapshotFailures++;
      const pause = Math.min(SNAPSHOT_INTERVAL_MS, RETRY_MIN_MS * 2 ** (snapshotFailures - 1));
      nextSnapshotAt = Date.now() + pause;
    }
  };

  nuxtApp.hook("app:mounted", async () => {
    await loadIdMap();
    await loadSnapshotInfo(context().tenant);
    // Let the first page load finish before downloading everything.
    setTimeout(() => sync(), 1500);
  });

  // Notice a dead connection before the next tap: on network changes, when
  // the app comes back to the front (phone unlocked in the basement) and
  // every CHECK_INTERVAL_MS while it is open. A full download only starts
  // once the server really answers.
  const check = async (snapshot: boolean) => {
    await offlineHooks.checkConnection();
    if (offlineState.online) sync(snapshot);
  };
  window.addEventListener("online", () => check(true));
  window.addEventListener("offline", () => markOffline());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check(false);
  });
  setInterval(() => {
    if (document.visibilityState === "visible") offlineHooks.checkConnection();
  }, CHECK_INTERVAL_MS);
  setInterval(() => {
    if (offlineState.outbox.length > 0 || !offlineState.online || snapshotFailures > 0) sync();
    // Without a queued write the sync does not contact the server: check it.
    if (!offlineState.online) offlineHooks.probe();
  }, POLL_INTERVAL_MS);

  // Reload what was shown from the device copy, and catch up on a failed
  // download. If one request keeps failing while the others get through, each
  // reload ends offline and online again and would start the next one at once,
  // hundreds of requests a second. So reloads in a row wait longer and longer.
  let recoveredAt = 0;
  let recoverPause = RECOVER_MIN_MS;
  let recoverTimer: ReturnType<typeof setTimeout> | undefined;
  const recover = () => {
    clearTimeout(recoverTimer);
    const since = Date.now() - recoveredAt;
    if (since < recoverPause) {
      recoverTimer = setTimeout(() => offlineState.online && recover(), recoverPause - since);
      return;
    }
    recoverPause = since < recoverPause * 2 ? Math.min(recoverPause * 2, RECOVER_MAX_MS) : RECOVER_MIN_MS;
    recoveredAt = Date.now();
    // A full download only when one is due or the last one failed.
    sync(snapshotFailures > 0);
    refreshNuxtData();
  };

  // A page request got through again: push what was queued meanwhile.
  watch(
    () => offlineState.online,
    (now, before) => {
      if (now && !before) {
        rememberOnline(true);
        sync(); // send what was queued
        recover();
      }
    }
  );

  watch(
    () => prefs.value.collectionId,
    async () => {
      await loadSnapshotInfo(context().tenant);
      sync(true);
    }
  );

  // Created offline and synced since: move the open page to the real id.
  watch(
    () => offlineState.syncedAt,
    async () => {
      const path = router.currentRoute.value.fullPath;
      if (!path.includes(OFFLINE_ID_PREFIX)) return;
      const map = await getIdMap();
      const next = path.replace(new RegExp(`${OFFLINE_ID_PREFIX}[0-9a-f-]{36}`, "g"), id => map[id] ?? id);
      if (next !== path) router.replace(next);
    }
  );

  return { provide: { offlineSync: sync } };
});
