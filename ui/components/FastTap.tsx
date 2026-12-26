"use client";

import { useEffect } from "react";

/**
 * Activate buttons on finger DOWN instead of finger up (touch only).
 *
 * Why: the panel's touch controller (ilitek ili79600a, polled, no IRQ line)
 * reports the finger LIFT 0.3–1 s late. Browsers fire `click` on lift, so every
 * button reacted with a ~1 s delay although the rest of the input path is
 * sub-millisecond (measured: kernel event → browser event < 1 ms).
 *
 * How: on a touch `pointerdown` on an enabled button / tab we call `click()`
 * right away and swallow the native click that follows the (late) lift, so
 * nothing fires twice — even if the button disappeared and something else is
 * under the finger by then.
 *
 * It also drives the PRESSED LOOK: `data-pressed` is set on finger down (all
 * `active:` styles map to it, see globals.css). Normal buttons flash for
 * {@link FLASH_MS}; buttons that handle press-and-hold themselves
 * (`data-tap="native"`, e.g. jog) stay lit until the finger is lifted.
 *
 * It also suppresses the long-press context menu in the kiosk build.
 *
 * Kept on release (native behaviour):
 *  - anything inside a container that can currently scroll (a list being
 *    swiped must not activate the item it started on),
 *  - elements marked `data-tap="native"` (e.g. jog buttons, which handle
 *    press/hold themselves) or inside `data-tap="release"`.
 */
/** How long a tapped button shows its pressed look. */
const FLASH_MS = 150;

export function FastTap() {
  useEffect(() => {
    let firing = false;
    // Buttons held pressed until the finger lifts (press-and-hold buttons).
    const held = new Set<HTMLElement>();
    // The native click of the current fast-tapped press is still to come.
    let swallowPending = false;
    let swallowUntil = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      const target = e.target as Element | null;
      const el = target?.closest<HTMLElement>('button, [role="tab"]');
      if (!el) return;
      if ((el as HTMLButtonElement).disabled) return;

      // Pressed look, immediately.
      el.setAttribute("data-pressed", "");
      if (el.closest('[data-tap="native"]')) {
        held.add(el);
      } else {
        setTimeout(() => el.removeAttribute("data-pressed"), FLASH_MS);
      }

      if (el.closest('[data-tap="native"], [data-tap="release"]')) return;
      if (inScrollableContainer(el)) return;

      swallowPending = true;
      swallowUntil = 0;
      firing = true;
      try {
        el.click();
      } finally {
        firing = false;
      }
    };

    // Native click arrives right after the lift; allow a short window for it.
    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      held.forEach((el) => el.removeAttribute("data-pressed"));
      held.clear();
      if (!swallowPending) return;
      swallowUntil = performance.now() + 600;
    };

    const onClick = (e: MouseEvent) => {
      if (firing || !swallowPending) return;
      const waitingForLift = swallowUntil === 0;
      if (waitingForLift || performance.now() <= swallowUntil) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
      swallowPending = false;
    };

    // A long press (or a finger that wobbles while the late lift is pending)
    // opens Chromium's context menu: never in the kiosk.
    const onContextMenu = (e: Event) => {
      if (document.documentElement.classList.contains("kiosk")) e.preventDefault();
    };

    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  return null;
}

/** True if an ancestor of `el` is a vertical/horizontal scroller with overflow. */
function inScrollableContainer(el: Element): boolean {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    const s = getComputedStyle(n);
    const y = /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1;
    const x = /(auto|scroll)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1;
    if (x || y) return true;
  }
  return false;
}
