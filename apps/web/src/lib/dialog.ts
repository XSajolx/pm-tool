/**
 * Shared behaviour for every modal panel: spread `{...dialogProps}` on the panel element.
 * It tells screen readers this is a dialog (named after its heading), keeps Tab inside it, and puts focus back
 * where it was when the panel closes. Escape stays with `useEscape`.
 */
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Open panels, topmost last. `last` is the field last focused inside, where focus returns when a dialog above it closes. */
const open: { panel: HTMLElement; opener: HTMLElement | null; last?: HTMLElement }[] = [];
const topPanel = () => [...open].reverse().find((o) => o.panel.getClientRects().length > 0);
/** The last focused element outside any dialog. `autoFocus` runs before the ref below, so the opener is tracked here. */
let lastOutside: HTMLElement | null = null;
document.addEventListener("focusin", (e) => {
  const t = e.target as HTMLElement;
  const panel = t.closest('[role="dialog"]');
  if (!panel) return void (lastOutside = t);
  const entry = open.find((o) => o.panel === panel);
  if (entry) entry.last = t;
});

document.addEventListener("keydown", (e) => {
  const panel = topPanel()?.panel;
  if (e.key !== "Tab" || !panel) return;
  const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return e.preventDefault();
  const at = document.activeElement;
  const outside = !panel.contains(at);
  if (e.shiftKey ? at === first || at === panel || outside : at === last || outside) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
});

/** Must stay one stable function: React calls it once with the node and once with null. */
function dialogRef(panel: HTMLElement | null) {
  if (panel) {
    const below = topPanel();
    const entry: (typeof open)[number] = { panel, opener: below ? (below.last ?? below.panel) : lastOutside };
    open.push(entry);
    const heading = panel.querySelector("h1,h2,h3")?.textContent?.trim();
    if (heading && !panel.hasAttribute("aria-label")) panel.setAttribute("aria-label", heading);
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    entry.last = document.activeElement as HTMLElement; // autoFocus has already run
    return;
  }
  // Drop every panel React has removed. Only hand focus back if closing the dialog left it nowhere.
  requestAnimationFrame(() => {
    for (let i = open.length - 1; i >= 0; i--) {
      const { panel: gone, opener } = open[i]!;
      if (gone.isConnected) continue;
      open.splice(i, 1);
      if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
    }
  });
}

export const dialogProps = { role: "dialog", "aria-modal": true, tabIndex: -1, ref: dialogRef } as const;
