// Where focus goes after a refused Save (system_3 #12298 ruling 3): to the
// field the refusal is about, which the browser scrolls into view, or back
// to the button ze pressed. Never to the page body, where a loading button
// drops it (AspButton disables itself while it loads).
//
// `target` is a template ref: a design-system field or button, which expose
// focus() or render the control as their root, or a plain element. Called
// after the render that ends the loading state.
export function focusAfterRefusal(vm, refName) {
  vm.$nextTick(() => {
    const ref = vm.$refs[refName];
    const target = Array.isArray(ref) ? ref[0] : ref;
    if (!target) return;
    if (typeof target.focus === 'function') {
      target.focus();
      return;
    }
    // A component without focus(): its own control, or the first one in it.
    const el = target.$el;
    if (!el || !el.querySelector) return;
    const control = el.matches('input, textarea, select, button') ? el : el.querySelector('input, textarea, select, button');
    if (control) control.focus();
  });
}

// After an act that ends a loading state, or a dialog that closed itself
// (system_3 #12303 rulings 4-6): put focus on `refName` only when it has
// dropped to the page body. A loading AspButton is natively disabled, so the
// browser takes focus off it; when focus is somewhere real (ze moved on, or
// the modal restored it), it stays there. `refName` may be a list, tried in
// order, for a target that is not always shown (a button folded away on a
// phone).
export function focusIfDropped(vm, refName) {
  vm.$nextTick(() => {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const names = Array.isArray(refName) ? refName : [refName];
    for (const name of names) {
      const ref = vm.$refs[name];
      const target = Array.isArray(ref) ? ref[0] : ref;
      const el = target && (target.$el || target);
      if (!el || typeof el.focus !== 'function' || el.getClientRects().length === 0) continue;
      el.focus();
      if (document.activeElement === el) return;
    }
  });
}
