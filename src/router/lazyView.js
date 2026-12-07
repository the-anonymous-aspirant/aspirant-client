// A lazily loaded route whose file fails to load reloads the page once
// (system_3 #13575, operator c85449).
//
// A release gives each changed route file a new hashed name, and the old name
// stops existing. A browser still on the previous release asks for the old
// name, nginx answers with index.html (default.conf's SPA fallback), and the
// dynamic import rejects. Without a handler the navigation aborts silently:
// the click does nothing. A reload loads the current release's names.
//
// The reload happens once per route, guarded in sessionStorage. If the same
// route fails again within RELOAD_WINDOW_MS of its reload, or sessionStorage
// cannot hold the guard, the route resolves to RouteLoadFailed instead, so the
// member sees that the page did not load, at the URL they asked for. Never a
// reload without a guard: that is how a loop starts.
import RouteLoadFailed from '../views/RouteLoadFailed.vue';

export const RELOAD_KEY = 'route-file-reload';
export const RELOAD_WINDOW_MS = 60_000;

// The navigation in progress. Its loader runs after the global beforeEach
// guards, so trackNavigation's guard has set this by then.
let target = null;
let hrefOf = (path) => path;

export function trackNavigation(router) {
  hrefOf = (path) => router.resolve(path).href;
  router.beforeEach((to) => {
    target = to.fullPath;
    return true;
  });
}

function readGuard() {
  try {
    return JSON.parse(window.sessionStorage.getItem(RELOAD_KEY) || 'null');
  } catch {
    return undefined; // unreadable: treat as "cannot guard"
  }
}

// True when this route may reload now; it writes the guard first.
function claimReload(path) {
  const guard = readGuard();
  if (guard === undefined) return false;
  if (guard && guard.path === path && Date.now() - guard.at < RELOAD_WINDOW_MS) return false;
  try {
    window.sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ path, at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

function clearGuard(path) {
  try {
    const guard = readGuard();
    if (guard && guard.path === path) window.sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    // nothing to clear
  }
}

export function lazyView(load) {
  return () =>
    load().then(
      (module) => {
        clearGuard(target);
        return module;
      },
      (error) => {
        const path = target;
        if (path && claimReload(path)) {
          window.location.assign(hrefOf(path));
          // Hold the navigation until the page unloads, so nothing flashes.
          return new Promise(() => {});
        }
        console.error(`[router] ${path ?? 'a route'} did not load after a reload`, error);
        return RouteLoadFailed;
      },
    );
}
