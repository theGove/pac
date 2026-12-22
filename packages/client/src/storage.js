/**
 * Device storage. On the student's own device, courses live in IndexedDB and the display name in
 * local storage. On a shared device both go to session storage and vanish with the tab.
 * Nothing here is ever sent to a server.
 */
const DB = 'pac', STORE = 'courses';

export const deviceMode = {
  get: () => localStorage.getItem('pac.device') ?? sessionStorage.getItem('pac.device'),
  set(mode) {
    if (mode === 'own') { localStorage.setItem('pac.device', 'own'); sessionStorage.removeItem('pac.device'); }
    else { sessionStorage.setItem('pac.device', 'shared'); localStorage.removeItem('pac.device'); }
  },
};
const shared = () => deviceMode.get() === 'shared';

export const displayName = {
  get: () => (shared() ? sessionStorage : localStorage).getItem('pac.name') ?? '',
  set: (v) => (shared() ? sessionStorage : localStorage).setItem('pac.name', v),
};

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'lookupId' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
  });
}
const sessionCourses = () => JSON.parse(sessionStorage.getItem('pac.courses') ?? '{}');

export const courses = {
  async all() {
    if (shared()) return Object.values(sessionCourses());
    return tx('readonly', (s) => s.getAll());
  },
  async get(lookupId) {
    if (shared()) return sessionCourses()[lookupId];
    return tx('readonly', (s) => s.get(lookupId));
  },
  async put(course) {
    if (shared()) { const all = sessionCourses(); all[course.lookupId] = course; sessionStorage.setItem('pac.courses', JSON.stringify(all)); return; }
    await tx('readwrite', (s) => s.put(course));
  },
  async remove(lookupId) {
    if (shared()) { const all = sessionCourses(); delete all[lookupId]; sessionStorage.setItem('pac.courses', JSON.stringify(all)); return; }
    await tx('readwrite', (s) => s.delete(lookupId));
  },
};

/** "Not you? Remove from this device": the name, every code and all cached data. */
export async function forgetEverything() {
  localStorage.clear();
  sessionStorage.clear();
  await new Promise((resolve) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
}
