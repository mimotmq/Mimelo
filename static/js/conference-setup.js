import { STAGED_LEAGUE, UVA_CALENDAR, ROTATION_GROUPS, ROTATION_CALENDAR, isRotationCalendar } from "./league-calendar.js";
import { mountAssignmentBoard } from "./assignment-board.js";
import { entrantName as name } from "./competition-entrants.js";

// Conferences and schedule: one dialog in four parts (format, conferences and
// divisions, season and playoffs, calendar). Division names are edited in
// place on the board; empty divisions can be removed and are never saved.
export function configureConferences(c, reload) {
  const { esc, select, field, icon } = UI;
  const entries = c.entries.filter((entry) => !entry.withdrawn);
  const layout = c.settings.conferenceLayout;
  const canStage = c.game === "pickleball" && c.format === "doubles";
  const wasStaged = layout?.preset === STAGED_LEAGUE;
  const saved = layout?.conferences ?? [{ name: "AFC", divisions: [] }, { name: "NFC", divisions: [] }];
  const guesses = canStage && entries.length >= 8 ? 2 : Math.max(1, Math.min(4, Math.floor(entries.length / 8)));
  const defaults = ["North", "South", "East", "West"];
  const games = layout?.games ?? { division: 2, conference: guesses > 1 ? 2 : 0, cross: 1 };
  const calendar = layout?.calendar ?? UVA_CALENDAR;

  // Working state: division names per conference, and where each entrant sits.
  const divisions = saved.map((conference) => conference.divisions.map((division) => division.name));
  const place = new Map(entries.map((entry, index) => {
    const conference = saved.findIndex((conf) => conf.divisions.some((division) => division.entries.includes(entry.id)));
    if (conference >= 0) {
      const division = saved[conference].divisions.find((item) => item.entries.includes(entry.id));
      return [entry.id, { conference, division: division.name, seed: division.entries.indexOf(entry.id) + 1 }];
    }
    const conf = index % 2, division = defaults[Math.floor(index / 2) % guesses];
    if (!divisions[conf].includes(division)) divisions[conf].push(division);
    return [entry.id, { conference: conf, division, seed: Math.floor(index / (2 * guesses)) + 1 }];
  }));
  const playoffSeeds = new Map((layout?.playoffSeeds ?? []).map((id, index) => [id, index + 1]));

  const conferenceField = (i, value) =>
    field("Conference " + (i + 1), "conference" + i, value, "text", 'maxlength="50" required');
  const section = (title, body, extra = "") =>
    `<section class="comp-setup-section ${extra}"><h3>${title}</h3>${body}</section>`;
  const weekKinds = [["division", "Division play"], ["crossover", "Conference crossover"], ["swiss", "Swiss"],
    ["makeup", "Makeup week"], ["groups", "Group week"], ["session", "League session"]];

  const dialog = UI.formDialog(
    "Conferences and schedule",
    '<div class="comp-setup-grid conference-setup">' +
    (canStage ? section("Format", '<div class="comp-setup-fields">' + select("Schedule", "staged-format", [
      ["standard", "Standard conference schedule"], [STAGED_LEAGUE, "Staged calendar and Swiss"],
      [ROTATION_GROUPS, "Rotating groups (20 teams)"],
    ], isRotationCalendar(layout?.calendar) ? ROTATION_GROUPS : layout?.preset ?? "standard") +
      (wasStaged ? "" : '<label class="check" data-staged><input type="checkbox" name="uva-default-rules" checked> Use the UVA scoring and standings defaults</label>') +
      "</div>", "comp-setup-wide") : "") +
    section("Conferences and divisions",
      '<p class="hint">Rename a division in its header. Drag teams between divisions, or use the menu on each team. Remove a division once it is empty.</p>' +
      '<div class="comp-setup-fields conference-names" data-conference-names>' + saved.map((conf, i) => conferenceField(i, conf.name)).join("") + "</div>" +
      '<div class="form-actions conference-count" data-staged><button class="btn btn-outline btn-sm" type="button" data-add-conference>Add conference</button><button class="btn btn-ghost btn-sm" type="button" data-remove-conference>Remove last conference</button></div>' +
      '<div data-assignment-board></div>', "comp-setup-wide") +
    section("Regular season",
      '<p class="hint">Games per entrant.</p><div class="comp-setup-fields setup-number-row">' +
      [["division", "In division"], ["conference", "Other divisions in conference"], ["cross", "Other conference"]]
        .map(([key, label]) => field(label, key, games[key], "number", 'min="0" max="64" required')).join("") + "</div>") +
    section("Playoffs", '<div class="comp-setup-fields setup-number-row">' +
      field("Wild cards per conference", "wildcards", layout?.wildcards ?? Math.min(3, Math.max(0, Math.floor(entries.length / 2) - guesses)), "number", 'min="0" max="64" required') +
      '<div data-staged class="setup-field-group">' + field("Automatic playoff slots per division", "divisionQualifiers", layout?.divisionQualifiers ?? 2, "number", 'min="1" max="32" required') + "</div>" +
      "</div>" +
      '<div class="comp-setup-fields" data-staged>' +
      select("Playoffs", "playoffMode", [["conference", "Conference playoffs, then championship"], ["combined", "Combined playoff bracket"]], calendar.playoffMode) +
      select("Swiss pairing order", "swissOrder", [["standings", "Standings"], ["elo", "Average doubles Elo"]], calendar.swissOrder) +
      "</div>") +
    '<section class="comp-setup-section comp-setup-wide" data-staged><h3>Calendar</h3><p class="hint">Dates use Eastern time. The final day ends at 11:59 PM.</p>' +
      '<div class="game-week-list" data-game-weeks></div><button class="btn btn-outline btn-sm" type="button" data-add-week>' + icon("plus", 16) + " Add game week</button>" +
      '<div class="comp-setup-fields setup-date-row">' +
      [["Seed-lock deadline", "seedLock"], ["Playoff day", "playoffDay"], ["Rain date", "rainDay"]]
        .map(([label, key]) => field(label, key, calendar[key], "date", "required")).join("") +
      '<div data-rotation class="setup-field-group">' + field("Session rain date", "sessionRainDay", calendar.sessionRainDay ?? ROTATION_CALENDAR.sessionRainDay, "date", "required") + "</div>" +
      '<div data-legacy-makeup class="setup-field-group">' + field("Makeups open after the last game week", "makeupStart", calendar.makeupStart ?? "", "date", "required") + "</div>" +
      "</div></section>" +
    '<details class="comp-setup-wide setup-details"><summary>Seeds</summary>' +
      '<p class="hint" data-standard>Fixed playoff seeds are optional. Leave them blank for automatic qualification.</p>' +
      '<p class="hint" data-staged>Division seed sets the crossover rotation. Moving a team on the board puts it last in its new division.</p>' +
      '<div class="table-wrap"><table class="setup-seed-table"><thead><tr><th scope="col">Entrant</th><th scope="col">Division</th><th scope="col" data-standard>Playoff seed</th><th scope="col" data-staged>Division seed</th></tr></thead><tbody data-seed-rows></tbody></table></div></details>' +
    '<details class="comp-setup-wide setup-details" data-standard><summary>Manual crossover fixtures</summary><p class="hint">Reserve an opponent and round. The scheduler fills the remaining quota.</p><div data-crossovers></div><button class="btn btn-outline btn-sm" type="button" data-add-game>' + icon("plus", 16) + " Add fixture</button></details>" +
    (layout ? '<label class="check comp-setup-wide"><input type="checkbox" name="remove">Return to a single league table and regular round robin</label>' : "") +
    "</div>",
    async (data) => {
      const rotation = data.get("staged-format") === ROTATION_GROUPS;
      const staged = rotation || data.get("staged-format") === STAGED_LEAGUE;
      const conferences = conferenceNames().map((title, conference) => ({
        name: title,
        divisions: divisions[conference].map((division) => ({
          name: division,
          entries: [...place].filter(([, spot]) => spot.conference === conference && spot.division === division)
            .map(([id, spot]) => [staged ? spot.seed : 0, id]),
        })).filter((division) => division.entries.length),
      }));
      const bySeed = (pairs, label) => {
        pairs.sort((a, b) => a[0] - b[0]);
        if (pairs.some(([seed], i) => seed !== i + 1)) throw new Error("Use consecutive " + label + " starting at 1.");
        return pairs.map(([, entry]) => entry);
      };
      for (const conference of conferences)
        for (const division of conference.divisions)
          division.entries = staged && !data.has("remove")
            ? bySeed(division.entries, `${division.name} division seeds`)
            : division.entries.map(([, id]) => id);
      const seeded = [...playoffSeeds].map(([id, seed]) => [seed, id]);
      const crossovers = [...dialog.querySelectorAll("[data-manual]")].map((row) => ({
        a: Number(row.querySelector("[name=a]").value),
        b: Number(row.querySelector("[name=b]").value),
        round: Number(row.querySelector("[name=round]").value),
      }));
      const stagedCalendar = Object.fromEntries(["makeupStart", "seedLock", "playoffDay", "rainDay", "swissOrder", "playoffMode"]
        .map((key) => [key, data.get(key)]));
      if (rotation) Object.assign(stagedCalendar, { template: ROTATION_GROUPS, sessionRainDay: data.get("sessionRainDay") });
      stagedCalendar.weeks = [...dialog.querySelectorAll("[data-game-week]")].map((row) =>
        Object.fromEntries(["kind", "start", "end"].map((key) => [key, row.querySelector(`[data-${key}]`).value])));
      const draft = {
        conferences,
        games: Object.fromEntries(["division", "conference", "cross"].map((key) => [key, Number(data.get(key))])),
        wildcards: Number(data.get("wildcards")),
        crossovers: staged ? [] : crossovers,
      };
      if (staged) Object.assign(draft, {
        preset: STAGED_LEAGUE,
        divisionQualifiers: Number(data.get("divisionQualifiers")),
        calendar: stagedCalendar,
      });
      else if (seeded.length && !data.has("remove")) draft.playoffSeeds = bySeed(seeded, "playoff seeds");
      await APP.api("competitions/" + c.id + "/conferences", {
        layout: data.has("remove") ? null : draft,
        applyDefaults: data.has("uva-default-rules"),
      }, "PATCH");
      await reload();
    },
  );
  dialog.classList.add("competition-settings-dialog", "conference-setup-dialog");

  const conferenceFields = dialog.querySelector("[data-conference-names]");
  const conferenceNames = () => [...conferenceFields.querySelectorAll("input")]
    .map((input, i) => input.value.trim() || "Conference " + (i + 1));
  const members = (conference, division) =>
    [...place].filter(([, spot]) => spot.conference === conference && spot.division === division);
  const renumber = (conference, division) =>
    members(conference, division).sort(([, a], [, b]) => a.seed - b.seed)
      .forEach(([, spot], index) => { spot.seed = index + 1; });

  // Board: one section per conference, one lane per division.
  const board = dialog.querySelector("[data-assignment-board]");
  const renderBoard = mountAssignmentBoard(board, () => conferenceNames().map((title, conference) => ({
    title, conference,
    lanes: divisions[conference].map((division) => ({
      title: division,
      destination: title + " · " + division,
      division, conference,
      entries: members(conference, division).sort(([, a], [, b]) => a.seed - b.seed)
        .map(([id]) => entries.find((entry) => entry.id === id)),
    })),
  })), (id, { conference, division }) => {
    const spot = place.get(id);
    const [fromConference, fromDivision] = [spot.conference, spot.division];
    Object.assign(spot, { conference, division, seed: members(conference, division).length + 1 });
    renumber(fromConference, fromDivision);
    renumber(conference, division);
    renderSeeds();
  }, {
    sectionTools: (group) =>
      `<button class="btn btn-ghost btn-sm" type="button" data-add-division="${group.conference}" aria-label="Add division to ${esc(group.title)}">${icon("plus", 16)} Add division</button>`,
    laneHead: (lane) => {
      const count = lane.entries.length;
      return `<div class="assignment-lane-head">
        <input class="input assignment-lane-name" data-lane-name data-conference="${lane.conference}" data-division="${esc(lane.division)}" value="${esc(lane.division)}" maxlength="50" required aria-label="Division name, ${esc(lane.destination)}">
        <span class="assignment-lane-count" title="${count} ${count === 1 ? "team" : "teams"}">${count}</span>
        <button class="assignment-lane-remove" type="button" data-remove-division ${count ? "disabled" : ""}
          aria-label="Remove ${esc(lane.destination)}${count ? " (move its teams out first)" : ""}"
          title="${count ? "Move its teams out first" : "Remove division"}">${icon("close", 16)}</button>
      </div>`;
    },
  });

  function uniqueName(conference, base) {
    let candidate = base;
    for (let n = 2; divisions[conference].includes(candidate); n++) candidate = `${base} ${n}`;
    return candidate;
  }
  board.addEventListener("click", (event) => {
    const add = event.target.closest("[data-add-division]");
    if (add) {
      const conference = Number(add.dataset.addDivision);
      const division = uniqueName(conference, "New division");
      divisions[conference].push(division);
      renderBoard();
      const input = board.querySelector(`[data-lane-name][data-conference="${conference}"][data-division="${CSS.escape(division)}"]`);
      input?.focus();
      input?.select();
      return;
    }
    const remove = event.target.closest("[data-remove-division]");
    if (remove && !remove.disabled) {
      const input = remove.closest(".assignment-lane").querySelector("[data-lane-name]");
      const conference = Number(input.dataset.conference);
      if (members(conference, input.dataset.division).length) return;
      divisions[conference] = divisions[conference].filter((item) => item !== input.dataset.division);
      renderBoard();
      board.querySelector(`[data-add-division="${conference}"]`)?.focus();
    }
  });
  board.addEventListener("input", (event) => {
    if (event.target.matches("[data-lane-name]")) event.target.setCustomValidity("");
  });
  board.addEventListener("change", (event) => {
    const input = event.target.closest("[data-lane-name]");
    if (!input) return;
    const conference = Number(input.dataset.conference), previous = input.dataset.division;
    const next = input.value.trim();
    const problem = !next ? "Enter a division name."
      : next !== previous && divisions[conference].includes(next) ? `${next} is already a division in this conference.` : "";
    if (problem) {
      input.setCustomValidity(problem);
      input.reportValidity();
      return;
    }
    divisions[conference] = divisions[conference].map((item) => item === previous ? next : item);
    for (const spot of place.values())
      if (spot.conference === conference && spot.division === previous) spot.division = next;
    renderBoard();
    renderSeeds();
  });
  board.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("[data-lane-name]")) {
      event.preventDefault();
      event.target.blur();
    }
  });

  // Seeds table, rebuilt from the state after every change.
  const seedRows = dialog.querySelector("[data-seed-rows]");
  function renderSeeds() {
    const titles = conferenceNames();
    seedRows.innerHTML = entries.map((entry) => {
      const spot = place.get(entry.id), label = esc(name(entry));
      return `<tr data-entry="${entry.id}"><th scope="row">${label}</th><td>${esc(titles[spot.conference] + " · " + spot.division)}</td>
        <td data-standard><input class="input" type="number" min="1" max="${entries.length}" data-playoff-seed aria-label="${label} fixed playoff seed" value="${playoffSeeds.get(entry.id) || ""}"></td>
        <td data-staged><input class="input" type="number" min="1" max="${entries.length}" data-rotation-seed aria-label="${label} division seed" value="${spot.seed}"></td></tr>`;
    }).join("");
    updateMode();
  }
  seedRows.addEventListener("change", (event) => {
    const id = Number(event.target.closest("[data-entry]").dataset.entry);
    const value = Number(event.target.value);
    if (event.target.matches("[data-rotation-seed]")) {
      place.get(id).seed = value;
      renderBoard();
    } else if (value) playoffSeeds.set(id, value);
    else playoffSeeds.delete(id);
  });

  conferenceFields.addEventListener("input", () => {
    renderBoard();
    renderSeeds();
  });
  dialog.querySelector("[data-add-conference]").onclick = () => {
    const count = divisions.length;
    if (count >= 16) return;
    conferenceFields.insertAdjacentHTML("beforeend", conferenceField(count, "Conference " + (count + 1)));
    divisions.push([]);
    renderBoard();
    renderSeeds();
  };
  dialog.querySelector("[data-remove-conference]").onclick = () => {
    const count = divisions.length;
    if (count <= 2) return;
    // Teams in the removed conference keep their division names in the previous one.
    for (const spot of place.values()) {
      if (spot.conference !== count - 1) continue;
      spot.conference = count - 2;
      if (!divisions[count - 2].includes(spot.division)) divisions[count - 2].push(spot.division);
    }
    divisions.pop();
    conferenceFields.lastElementChild.remove();
    divisions[count - 2].forEach((division) => renumber(count - 2, division));
    renderBoard();
    renderSeeds();
  };

  const mode = dialog.querySelector("[name=staged-format]");
  if (mode) mode.addEventListener("change", () => {
    if (mode.value === ROTATION_GROUPS) {
      weekList.replaceChildren();
      ROTATION_CALENDAR.weeks.forEach(addWeek);
      for (const [key, value] of Object.entries({
        division: 8, conference: 10, cross: 4, wildcards: 2, divisionQualifiers: 2,
        ...Object.fromEntries(["seedLock", "playoffDay", "rainDay", "sessionRainDay", "playoffMode"].map((key) => [key, ROTATION_CALENDAR[key]])),
      }))
        dialog.querySelector(`[name="${key}"]`).value = value;
    } else if (!wasStaged && mode.value === STAGED_LEAGUE && !mode.dataset.defaultsApplied) {
      const size = Math.max(2, Math.floor(entries.length / 4));
      const qualifiers = size === 2 ? 1 : 2;
      const crossoverWeeks = calendar.weeks.filter((week) => week.kind === "crossover").length;
      for (const [key, value] of Object.entries({
        division: 2 * (size - 1), conference: crossoverWeeks, cross: 2, wildcards: 1, divisionQualifiers: qualifiers,
      }))
        dialog.querySelector(`[name="${key}"]`).value = value;
      mode.dataset.defaultsApplied = "true";
    }
    updateMode();
  });

  function updateMode() {
    const rotation = mode?.value === ROTATION_GROUPS;
    const staged = rotation || mode?.value === STAGED_LEAGUE;
    for (const part of dialog.querySelectorAll("[data-staged],[data-standard],[data-rotation]")) {
      part.hidden = part.hasAttribute("data-rotation") ? !rotation : part.hasAttribute("data-staged") !== staged;
      part.querySelectorAll("input,select,button").forEach((control) => {
        if (!control.closest("[hidden]")) control.disabled = false;
        else control.disabled = true;
      });
    }
    // The board's remove buttons follow their own rule.
    board.querySelectorAll("[data-remove-division]").forEach((button) => {
      const input = button.closest(".assignment-lane").querySelector("[data-lane-name]");
      button.disabled = members(Number(input.dataset.conference), input.dataset.division).length > 0;
    });
    updateMakeups();
  }

  const weekList = dialog.querySelector("[data-game-weeks]");
  function updateMakeups() {
    const part = dialog.querySelector("[data-legacy-makeup]");
    part.hidden = [...weekList.querySelectorAll("[data-kind]")].some((kind) => kind.value === "makeup");
    part.querySelector("input").disabled = part.hidden || mode?.value !== STAGED_LEAGUE;
  }
  weekList.addEventListener("change", updateMakeups);
  function addWeek(week = {}) {
    const id = crypto.randomUUID();
    const row = document.createElement("div");
    row.className = "game-week-row";
    row.dataset.gameWeek = "";
    row.innerHTML = select("Week type", "kind-" + id, weekKinds, week.kind) +
      field("First day", "start-" + id, week.start ?? "", "date", "required") +
      field("Last day", "end-" + id, week.end ?? "", "date", "required") +
      `<button class="btn btn-ghost btn-sm game-week-remove" type="button" aria-label="Remove week">${icon("close", 16)}<span>Remove</span></button>`;
    for (const key of ["kind", "start", "end"]) row.querySelector(`[name="${key}-${id}"]`).setAttribute(`data-${key}`, "");
    row.querySelector("button").onclick = () => {
      row.remove();
      updateMakeups();
    };
    weekList.append(row);
  }
  calendar.weeks.forEach(addWeek);
  dialog.querySelector("[data-add-week]").onclick = () => addWeek();

  function addGame(f = {}) {
    const row = document.createElement("div");
    row.className = "form-grid";
    row.dataset.manual = "";
    const options = entries.map((entry) => [entry.id, name(entry)]);
    row.innerHTML = select("Home", "a", options, f.a) + select("Away", "b", options, f.b) +
      field("Round", "round", f.round ?? 1, "number", 'min="1" max="999" required') +
      '<button class="btn btn-ghost btn-sm" type="button">Remove</button>';
    row.querySelectorAll("[id]").forEach((input) => {
      const label = row.querySelector('label[for="' + input.id + '"]');
      input.id += "-" + crypto.randomUUID();
      label.htmlFor = input.id;
    });
    row.querySelector("button").onclick = () => row.remove();
    dialog.querySelector("[data-crossovers]").append(row);
  }
  for (const f of layout?.crossovers ?? []) addGame(f);
  dialog.querySelector("[data-add-game]").onclick = () => addGame();
  renderSeeds();
}
