// The one piece every armed button of the Invoices app uses (system_3
// #12313, design_conventions §3.173 Decisions 6 and 7).
//
// A button that asks by arming changes its label on the first press and
// acts on the second. The armed button stands where the first press landed,
// so both presses of a double tap would be taken: a double tap on "Issue
// invoice…" issued the draft and used its number for good. So:
//
//   - An armed button does not answer a press that begins less than
//     ARM_DEAF_MS after it armed. A double-click's second press comes within
//     about 500 ms, and ze cannot have read the line in that time either. It
//     looks armed at once and is only deaf for that moment.
//   - Each wait is measured on one clock (design ack c85847, point 3). A
//     button armed by a press compares the confirming press's own
//     `event.timeStamp` with the arming press's. A wait that starts when a
//     button appears, with no press, reads `performance.now()` at both ends.
//     The two are never mixed: `page.clock.install` fakes `performance` and
//     not `timeStamp`, and many specs fix the date, so `Date` is never read.
//   - A held Enter never confirms. A focused button clicks on every repeated
//     keydown while Enter is down, so an Enter that was down when the button
//     armed must be released first. Only a keydown seen here holds it (point
//     1): a screen reader's click with `detail` 0 and no key gets only the
//     wait. Space clicks on its keyup, so it leaves nothing held.
//   - A press that begins in the deaf moment and lands off the armed button
//     does nothing at all: arming can move the button (its line appears, its
//     label shortens), so a double tap's second press can land on the line
//     or on the button beside it ("Later" beside "Issue now" at 1440).
//   - It decides what disarms: any change to the form (an `input` or
//     `change`), and any press outside the armed button after the deaf
//     moment, both within the button's dialog, or within its tab's panel
//     (`data-armed-scope`) where it is not in one. Each component keeps its own further reasons (Esc,
//     "Keep editing", a change of selection) and calls disarm() for them.

// The same wait, without the disarming, covers a press on a button that has
// just appeared where the last press landed: the month review's next draft,
// "Cancel this invoice", "Discard changes" (Decision 6), and a second press
// that confirms a question (Decision 7). That is arm(null, { watch: false })
// at the moment it can be pressed (point 4), on `performance.now()`.

export const ARM_DEAF_MS = 600;

// Enter keys down now, and how many times each has been released. One that
// was down when a button armed must be released after it before a press
// counts. The keyup is heard anywhere, and a blur clears every hold, so a key
// let go elsewhere still clears it.
const HOLDS = new Set(['Enter', 'NumpadEnter']);
const down = new Set();
const releases = new Map();
const released = (key) => releases.set(key, (releases.get(key) || 0) + 1);
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      const key = e.code || e.key;
      if (HOLDS.has(key)) down.add(key);
    },
    true
  );
  window.addEventListener(
    'keyup',
    (e) => {
      const key = e.code || e.key;
      if (!down.delete(key)) return;
      released(key);
    },
    true
  );
  // A key released while the window had no focus sends no keyup.
  window.addEventListener('blur', () => {
    for (const key of down) released(key);
    down.clear();
  });
}

// A press's own time, or none: 0 and missing stamps are no stamp.
const stampOf = (event) => (event && event.timeStamp > 0 ? event.timeStamp : null);

const elementOf = (ref) => {
  const el = typeof ref === 'function' ? ref() : ref;
  if (!el) return null;
  return el.$el || el;
};

// A press outside disarms at its click, not its pointerdown: disarming takes
// the consequence line away, and the layout that moves would carry the rest
// of the press off what it was pressing (a tick box on Transactions).
const LISTENS = [
  ['mousedown', 'still'],
  ['click', 'outside'],
  ['input', 'changed'],
  ['change', 'changed'],
];

export class ArmedPress {
  // onDisarm runs when the piece itself disarms: a press outside the button,
  // or a change to the form. The component sets its own armed flag back.
  constructor(onDisarm = () => {}) {
    this.onDisarm = onDisarm;
    this.stamp = null;
    this.now = null;
    this.keys = null;
    this.button = null;
    this.scope = null;
    this.outside = (e) => {
      const el = elementOf(this.button);
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      // A press in the deaf moment is the second half of the double tap that
      // armed: it is stopped here, before whatever it landed on hears it.
      if (!this.waited(e)) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      this.disarm();
      this.onDisarm();
    };
    // A press in the deaf moment that lands off the button does not take the
    // focus from it either (Decision 6: focus stays on the armed button).
    this.still = (e) => {
      const el = elementOf(this.button);
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      if (!this.waited(e)) e.preventDefault();
    };
    this.changed = () => {
      this.disarm();
      this.onDisarm();
    };
  }

  get armed() {
    return this.now != null;
  }

  // Arm at this press, or now when the button has just appeared (no event).
  // `button` is the armed button, an element, a component or a function
  // returning one, when it is not the one pressed; without it, the pressed
  // element. `watch: false` only waits.
  arm(event, { button, watch = true } = {}) {
    this.disarm();
    this.stamp = stampOf(event);
    this.now = performance.now();
    this.keys = new Map([...down].map((key) => [key, releases.get(key) || 0]));
    this.button = button || (event && event.currentTarget) || null;
    if (!watch || typeof document === 'undefined') return;
    const el = elementOf(this.button);
    this.scope =
      (el && el.closest && el.closest('[role="dialog"], [data-armed-scope]')) || document;
    for (const [type, fn] of LISTENS) this.scope.addEventListener(type, this[fn], true);
  }

  // Whether this press is answered: always when not armed; otherwise never
  // on a repeated keydown, never before every Enter that was down at arming
  // has been released, and never less than ARM_DEAF_MS after arming, on the
  // clock it armed on.
  answers(event) {
    if (this.now == null) return true;
    if (event && event.repeat) return false;
    for (const [key, count] of this.keys) {
      if ((releases.get(key) || 0) <= count) return false;
    }
    return this.waited(event);
  }

  // Whether ARM_DEAF_MS has passed since arming, at this press, on the clock
  // it armed on: stamp to stamp when both presses have one, otherwise
  // performance.now() at both ends.
  waited(event) {
    const stamp = stampOf(event);
    const elapsed =
      this.stamp != null && stamp != null ? stamp - this.stamp : performance.now() - this.now;
    return elapsed >= ARM_DEAF_MS;
  }

  disarm() {
    this.stamp = null;
    this.now = null;
    this.keys = null;
    this.button = null;
    if (this.scope) {
      for (const [type, fn] of LISTENS) this.scope.removeEventListener(type, this[fn], true);
      this.scope = null;
    }
  }
}
