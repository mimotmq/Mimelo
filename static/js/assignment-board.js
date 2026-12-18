import { entrantName, groupLabel } from "./competition-entrants.js";

// options.laneHead(lane) and options.sectionTools(section) return extra
// markup for a lane header and a section header; the board re-renders both.
export function mountAssignmentBoard(root, sections, move, options = {}) {
  let lanes = [];
  let dragging = null;
  const { esc } = UI;
  const cards = (lane) => lane.entries.map((entry) => {
    const name = entrantName(entry);
    return `<li class="assignment-card" draggable="true" data-assignment-entry="${entry.id}">
      <strong>${esc(name)}</strong>
      ${entry.team_name ? `<small>${esc(entry.players.map((player) => player.name).join(" + "))}</small>` : ""}
      <select class="select" aria-label="Move ${esc(name)}">${lanes.map((target, i) =>
        `<option value="${i}" ${target === lane ? "selected" : ""}>${esc(target.destination)}</option>`).join("")}</select>
    </li>`;
  }).join("");
  function render() {
    const groups = sections();
    lanes = groups.flatMap((section) => section.lanes);
    root.innerHTML = groups.map((section) => `<section class="assignment-section">
      ${section.title || options.sectionTools ? `<div class="assignment-section-head">${section.title ? `<h4>${esc(section.title)}</h4>` : ""}${options.sectionTools?.(section) ?? ""}</div>` : ""}
      <div class="assignment-lanes">${section.lanes.map((lane) => `<div class="assignment-lane" data-assignment-lane="${lanes.indexOf(lane)}">
        ${options.laneHead ? options.laneHead(lane) : `<h5>${esc(lane.title)} <span>${lane.entries.length}</span></h5>`}
        <ul aria-label="${esc(lane.destination)}">${cards(lane)}</ul>
      </div>`).join("")}</div></section>`).join("");
  }
  function place(entry, lane, focus = false) {
    if (lane.entries.some(({ id }) => id === entry)) return;
    move(entry, lane);
    render();
    if (focus) root.querySelector(`[data-assignment-entry="${entry}"] select`)?.focus();
  }
  root.addEventListener("change", (event) => {
    const card = event.target.closest("[data-assignment-entry]");
    if (card && event.target.matches("select"))
      place(Number(card.dataset.assignmentEntry), lanes[Number(event.target.value)], true);
  });
  root.addEventListener("dragstart", (event) => {
    const card = event.target.closest("[data-assignment-entry]");
    if (!card) return;
    dragging = Number(card.dataset.assignmentEntry);
    event.dataTransfer.setData("text/plain", String(dragging));
    event.dataTransfer.effectAllowed = "move";
  });
  let highlighted;
  function highlight(lane) {
    if (lane === highlighted) return;
    highlighted?.classList.remove("assignment-drop-target");
    highlighted = lane;
    highlighted?.classList.add("assignment-drop-target");
  }
  root.addEventListener("dragover", (event) => {
    const lane = event.target.closest("[data-assignment-lane]");
    if (dragging === null || !lane) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    highlight(lane);
  });
  root.addEventListener("dragleave", (event) => {
    if (highlighted && !highlighted.contains(event.relatedTarget)) highlight(null);
  });
  root.addEventListener("dragend", () => {
    dragging = null;
    highlight(null);
  });
  root.addEventListener("drop", (event) => {
    const lane = event.target.closest("[data-assignment-lane]");
    if (dragging === null || !lane) return;
    event.preventDefault();
    const entry = dragging;
    dragging = null;
    highlight(null);
    place(entry, lanes[Number(lane.dataset.assignmentLane)]);
  });
  render();
  return render;
}

export function configureGroups(c, reload) {
  const entrants = c.entries.filter((entry) => !entry.withdrawn);
  const saved = c.settings.groupAssignments || [];
  const groupCount = c.settings.groupCount;
  const assigned = new Map(saved.slice(0, groupCount).flatMap((group, index) =>
    group.map((entry) => [entry, index])));
  const dialog = UI.formDialog("Assign groups",
    '<p class="hint">Drag entrants into groups or use the menu on each card. You can save a draft. Assign everyone before generating the draw.</p>' +
    '<div data-assignment-board></div>' +
    '<label class="check"><input type="checkbox" name="automatic"> Use seeding to draw groups automatically</label>',
    async (data) => {
      const groups = Array.from({ length: groupCount }, (_, index) =>
        entrants.filter(({ id }) => assigned.get(id) === index).map(({ id }) => id));
      await APP.api(`competitions/${c.id}/groups`, { groups: data.has("automatic") ? null : groups }, "PATCH");
      await reload();
    });
  dialog.classList.add("competition-settings-dialog");
  mountAssignmentBoard(dialog.querySelector("[data-assignment-board]"), () => [{
    lanes: [
      { index: undefined, title: "Unassigned", destination: "Unassigned" },
      ...Array.from({ length: groupCount }, (_, index) => {
        const title = "Group " + groupLabel(index);
        return { index, title, destination: title };
      }),
    ].map((lane) => ({ ...lane, entries: entrants.filter(({ id }) => assigned.get(id) === lane.index) })),
  }], (entry, lane) => assigned.set(entry, lane.index));
}
