import { shortPlayerName } from "./player-names.js";

function measureName(name) {
  const text = name.querySelector(".fixture-name-text");
  if (!text) return;
  const distance = Math.ceil(text.getBoundingClientRect().width - name.clientWidth);
  const clipped = name.clientWidth > 0 && distance > 1;
  name.toggleAttribute("data-name-overflow", clipped);
  if (clipped) {
    name.style.setProperty("--name-scroll", `${-distance}px`);
    name.style.setProperty("--name-duration", `${Math.max(4, distance / 20 + 3)}s`);
  }
}

export function watchFixtureNames(root) {
  let frame;
  function refresh() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      for (const name of root.querySelectorAll("[data-scroll-name]")) {
        measureName(name);
      }
    });
  }
  const observer = new ResizeObserver(refresh);
  observer.observe(root);
  root.addEventListener("toggle", refresh, true);
  let active = true;
  document.fonts?.ready.then(() => {
    if (active) refresh();
  });
  refresh();
  return {
    refresh,
    destroy() {
      active = false;
      observer.disconnect();
      root.removeEventListener("toggle", refresh, true);
      cancelAnimationFrame(frame);
    },
  };
}

// These labels are rendered again when tabs, search results and scores change.
export function watchPageNames(root) {
  const selector = [
    ".recent-competition strong", ".player-cell .name",
    ".board-player .nm", ".team-option-copy b", ".team-picker-btn b",
    ".player-option-copy b", ".smash-pick-copy b",
    "[data-fit-player-name]",
    ".game-switcher [data-game-label]", ".elo-projection-row > span",
  ].join(",");
  const fitted = new WeakMap();
  function measure(label) {
    const fit = fitted.get(label);
    if (!fit) return measureName(label);
    const width = label.getBoundingClientRect().width;
    if (!width) return;
    const visible = fit.probe.getBoundingClientRect().width > width + 0.5
      ? fit.short : fit.full;
    if (fit.text.textContent !== visible) fit.text.textContent = visible;
  }
  const sizes = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const label = target.classList.contains("fit-player-name-probe")
        ? target.parentElement
        : target;
      if (label) measure(label);
    }
  });
  function attach(label) {
    if (label.hasAttribute("data-fit-player-name")) {
      if (label.closest("table") || fitted.has(label) || !label.textContent) return;
      const existing = label.querySelector(":scope > .fit-player-name-probe");
      const full = existing?.dataset.name ?? label.textContent;
      const short = label.dataset.shortPlayerName || shortPlayerName(full);
      const text = existing ? label.firstElementChild : document.createElement("span");
      const probe = existing || document.createElement("span");
      if (!existing) {
        probe.className = "fit-player-name-probe";
        probe.dataset.name = full;
        probe.setAttribute("aria-hidden", "true");
        text.textContent = full;
        label.classList.add("fit-player-name");
        label.title = full;
        label.replaceChildren(text, probe);
      }
      fitted.set(label, { full, short, text, probe });
      sizes.observe(label);
      sizes.observe(probe);
      return;
    }
    if (label.classList.contains("fixture-name-text") || !label.textContent || label.children.length) return;
    const inner = document.createElement("span");
    inner.className = "fixture-name-text";
    inner.textContent = label.textContent;
    label.replaceChildren(inner);
    label.title = inner.textContent;
    label.classList.add("fixture-name-frame");
    sizes.observe(label);
    measureName(label);
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.target.matches?.(selector)) attach(record.target);
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(selector)) attach(node);
        node.querySelectorAll(selector).forEach(attach);
      }
      for (const node of record.removedNodes) {
        if (node.nodeType !== 1 || node.isConnected) continue;
        const stop = (label) => {
          sizes.unobserve(label);
          const fit = fitted.get(label);
          if (fit) {
            sizes.unobserve(fit.probe);
            fitted.delete(label);
          }
        };
        stop(node);
        node.querySelectorAll(".fixture-name-frame,.fit-player-name").forEach(stop);
      }
    }
  });
  root.querySelectorAll(selector).forEach(attach);
  observer.observe(root, { childList: true, subtree: true });
}
