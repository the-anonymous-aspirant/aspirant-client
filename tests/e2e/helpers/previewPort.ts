/**
 * The e2e preview port for a worktree (#4335), hashed from its directory
 * name into 4174–5173 (disjoint from the bare checkout's 4173).
 *
 * Chromium refuses to load 5060 and 5061 (SIP; its "unsafe ports" list):
 * a worktree whose name landed there failed every test in about two seconds
 * with `net::ERR_UNSAFE_PORT` (system_3 #13315). They are the only ports in
 * the range either browser project refuses, measured with this repo's
 * Playwright Chromium and WebKit on 2026-12-04. So the hash picks one of the
 * 998 other ports, spread evenly, rather than stepping a refused port onto
 * its neighbour.
 */
export const UNSAFE_PREVIEW_PORTS = [5060, 5061];

const FIRST = 4174;
const LAST = 5173;
const SLOTS = LAST - FIRST + 1 - UNSAFE_PREVIEW_PORTS.length;

/** The port for a name's hash: the slot, past the refused ports. */
export function previewPortForHash(h: number): number {
  let port = FIRST + (h % SLOTS);
  for (const unsafe of UNSAFE_PREVIEW_PORTS) if (port >= unsafe) port++;
  return port;
}

/** The port for a worktree directory name. */
export function previewPortForName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return previewPortForHash(h);
}
