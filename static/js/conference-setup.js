import { STAGED_LEAGUE, UVA_CALENDAR } from "./league-calendar.js";

export function configureConferences(c, reload) {
  const { esc, select, field } = UI;
  const entries = c.entries.filter((entry) => !entry.withdrawn);
  const name = (entry) => entry.players.map((player) => player.name).join(" + ");
  const layout = c.settings.conferenceLayout;
  const canStage = c.game === "pickleball" && c.format === "doubles";
  const wasStaged = layout?.preset === STAGED_LEAGUE;
  const confs = layout?.conferences ?? [{ name: "AFC", divisions: [] }, { name: "NFC", divisions: [] }];
  const guesses = canStage && entries.length >= 8 ? 2 : Math.max(1, Math.min(4, Math.floor(entries.length / 8)));
  const names = ["North", "South", "East", "West"];
  const games = layout?.games ?? { division: 2, conference: guesses > 1 ? 2 : 0, cross: 1 };
  let conferenceCount = confs.length;
  const conferenceField = (i, value) =>
    field("Conference " + (i + 1), "conference" + i, value, "text", 'maxlength="50" required');
  const assignments = entries.map((entry, index) => {
    const saved = confs.findIndex((conf) => conf.divisions.some((division) => division.entries.includes(entry.id)));
    const conf = saved >= 0 ? saved : index % 2;
    const division = confs[conf].divisions.find((item) => item.entries.includes(entry.id));
    const rotationSeed = division ? division.entries.indexOf(entry.id) + 1 : Math.floor(index / (2 * guesses)) + 1;
    const playoffSeed = (layout?.playoffSeeds?.indexOf(entry.id) ?? -1) + 1;
    return `<tr data-entry="${entry.id}"><th scope="row">${esc(name(entry))}</th>
      <td><select class="select" data-entry-conference aria-label="${esc(name(entry))} conference">${confs.map((v, i) =>
        `<option value="${i}" ${conf === i ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select></td>
      <td><input class="input" list="division-names" maxlength="50" data-entry-division aria-label="${esc(name(entry))} division" value="${esc(division?.name ?? names[Math.floor(index / 2) % guesses])}" required></td>
      <td data-standard><input class="input" type="number" min="1" max="${entries.length}" data-playoff-seed aria-label="${esc(name(entry))} fixed playoff seed" value="${playoffSeed || ""}"></td>
      <td data-staged><input class="input" type="number" min="1" max="${entries.length}" data-rotation-seed aria-label="${esc(name(entry))} division seed" value="${rotationSeed}"></td></tr>`;
  }).join("");
  const calendar = layout?.calendar ?? UVA_CALENDAR;
  const dialog = UI.formDialog(
    "Conferences and schedule",
    (canStage ? select("Schedule", "staged-format", [
      ["standard", "Standard conference schedule"], [STAGED_LEAGUE, "Staged calendar and Swiss"],
    ], layout?.preset ?? "standard") : "") +
    '<div class="form-grid" data-conference-names>' + confs.map((conf, i) => conferenceField(i, conf.name)).join("") + '</div>' +
    '<div class="form-actions" data-staged><button class="btn btn-outline btn-sm" type="button" data-add-conference>Add conference</button><button class="btn btn-outline btn-sm" type="button" data-remove-conference>Remove last conference</button></div>' +
    '<div class="form-grid">' + field("Wild cards per conference", "wildcards", layout?.wildcards ?? Math.min(3, Math.max(0, Math.floor(entries.length / 2) - guesses)), "number", 'min="0" max="64" required') +
    '<div data-staged>' + field("Automatic playoff slots per division", "divisionQualifiers", layout?.divisionQualifiers ?? 2, "number", 'min="1" max="32" required') + '</div></div>' +
    '<h3>Regular-season games per entrant</h3><div class="form-grid">' +
    [["division", "In division"], ["conference", "Other divisions in conference"], ["cross", "Other conference"]]
      .map(([key, label]) => field(label, key, games[key], "number", 'min="0" max="64" required')).join("") +
    '</div><h3>Division assignments</h3><datalist id="division-names">' +
    names.map((item) => `<option value="${item}"></option>`).join("") +
    '</datalist><p class="hint" data-standard>Leave playoff seeds blank for automatic qualification.</p>' +
    '<p class="hint" data-staged>Division seed controls the crossover rotation. For Swiss, use two equal conferences and one Swiss week per interconference game.</p>' +
    (wasStaged ? "" : '<label class="check" data-staged><input type="checkbox" name="uva-default-rules" checked> Use the UVA scoring and standings defaults</label>') +
    '<div class="table-wrap"><table><thead><tr><th>Entrant</th><th>Conference</th><th>Division</th><th data-standard>Fixed playoff seed</th><th data-staged>Division seed</th></tr></thead><tbody>' +
    assignments + '</tbody></table></div>' +
    '<details data-standard><summary>Manual crossover fixtures</summary><p>Reserve an opponent and round. The scheduler fills the remaining quota.</p><div data-crossovers></div><button class="btn btn-outline" type="button" data-add-game>Add fixture</button></details>' +
    '<details data-staged open><summary>Game weeks and playoffs</summary><p class="hint">Dates use Eastern time. The final day ends at 11:59 PM.</p><div data-game-weeks></div><button class="btn btn-outline btn-sm" type="button" data-add-week>Add game week</button><div class="form-grid">' +
    [["Seed-lock deadline", "seedLock"], ["Playoff day", "playoffDay"], ["Rain date", "rainDay"]]
      .map(([label, key]) => field(label, key, calendar[key], "date", "required")).join("") +
    '<div data-legacy-makeup>' + field("Makeups open after the last game week", "makeupStart", calendar.makeupStart ?? "", "date", "required") + '</div>' +
    select("Swiss pairing order", "swissOrder", [["standings", "Standings"], ["elo", "Average doubles Elo"]], calendar.swissOrder) +
    select("Playoffs", "playoffMode", [["conference", "Conference playoffs, then championship"], ["combined", "Combined playoff bracket"]], calendar.playoffMode) +
    '</div></details>' +
    (layout ? '<label class="check"><input type="checkbox" name="remove">Return to a single league table and regular round robin</label>' : ""),
    async (data) => {
      const staged = data.get("staged-format") === STAGED_LEAGUE;
      const conferences = Array.from({ length: conferenceCount }, (_, i) => ({
        name: data.get("conference" + i).trim(), divisions: [],
      }));
      const seeded = [];
      for (const row of dialog.querySelectorAll("[data-entry]")) {
        const group = conferences[Number(row.querySelector("[data-entry-conference]").value)];
        const divisionName = row.querySelector("[data-entry-division]").value.trim();
        let division = group.divisions.find((item) => item.name === divisionName);
        if (!division) {
          division = { name: divisionName, entries: [] };
          group.divisions.push(division);
        }
        const entry = Number(row.dataset.entry);
        if (staged) division.entries.push([Number(row.querySelector("[data-rotation-seed]").value), entry]);
        else {
          division.entries.push(entry);
          const seed = Number(row.querySelector("[data-playoff-seed]").value);
          if (seed) seeded.push([seed, entry]);
        }
      }
      const bySeed = (pairs, label) => {
        pairs.sort((a, b) => a[0] - b[0]);
        if (pairs.some(([seed], i) => seed !== i + 1)) throw new Error("Use consecutive " + label + " starting at 1.");
        return pairs.map(([, entry]) => entry);
      };
      if (staged && !data.has("remove")) {
        for (const conference of conferences)
          for (const division of conference.divisions)
            division.entries = bySeed(division.entries, `${division.name} division seeds`);
      }
      const crossovers = [...dialog.querySelectorAll("[data-manual]")].map((row) => ({
        a: Number(row.querySelector("[name=a]").value),
        b: Number(row.querySelector("[name=b]").value),
        round: Number(row.querySelector("[name=round]").value),
      }));
      const stagedCalendar = Object.fromEntries(["makeupStart", "seedLock", "playoffDay", "rainDay", "swissOrder", "playoffMode"]
        .map((key) => [key, data.get(key)]));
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
  dialog.classList.add("competition-settings-dialog");
  const mode = dialog.querySelector("[name=staged-format]");
  if (mode && !wasStaged) mode.addEventListener("change", () => {
    if (mode.value === STAGED_LEAGUE && !mode.dataset.defaultsApplied) {
      const size = Math.max(2, Math.floor(entries.length / 4));
      const qualifiers = size === 2 ? 1 : 2;
      const crossoverWeeks = calendar.weeks.filter((week) => week.kind === "crossover").length;
      for (const [key, value] of Object.entries({
        division: 2 * (size - 1), conference: crossoverWeeks, cross: 2, wildcards: 1, divisionQualifiers: qualifiers,
      }))
        dialog.querySelector(`[name="${key}"]`).value = value;
      mode.dataset.defaultsApplied = "true";
    }
  });

  function updateMode() {
    const staged = mode?.value === STAGED_LEAGUE;
    for (const section of dialog.querySelectorAll("[data-staged],[data-standard]")) {
      section.hidden = section.hasAttribute("data-staged") !== staged;
      section.querySelectorAll("input,select,button").forEach((control) => { control.disabled = section.hidden; });
    }
    updateMakeups();
  }
  mode?.addEventListener("change", updateMode);

  const conferenceFields = dialog.querySelector("[data-conference-names]");
  function refreshConferenceOptions() {
    const options = [...conferenceFields.querySelectorAll("input")].map((input, i) =>
      `<option value="${i}">${esc(input.value || "Conference " + (i + 1))}</option>`).join("");
    for (const box of dialog.querySelectorAll("[data-entry-conference]")) {
      const current = Number(box.value);
      box.innerHTML = options;
      box.value = String(Math.min(current, conferenceCount - 1));
    }
  }
  conferenceFields.oninput = refreshConferenceOptions;
  dialog.querySelector("[data-add-conference]").onclick = () => {
    if (conferenceCount >= 16) return;
    conferenceFields.insertAdjacentHTML("beforeend", conferenceField(conferenceCount, "Conference " + (conferenceCount + 1)));
    conferenceCount++;
    refreshConferenceOptions();
  };
  dialog.querySelector("[data-remove-conference]").onclick = () => {
    if (conferenceCount <= 2) return;
    conferenceFields.lastElementChild.remove();
    conferenceCount--;
    refreshConferenceOptions();
  };

  const weekList = dialog.querySelector("[data-game-weeks]");
  function updateMakeups() {
    const field = dialog.querySelector("[data-legacy-makeup]");
    field.hidden = [...weekList.querySelectorAll("[data-kind]")].some((select) => select.value === "makeup");
    field.querySelector("input").disabled = field.hidden || mode?.value !== STAGED_LEAGUE;
  }
  weekList.addEventListener("change", updateMakeups);
  function addWeek(week = {}) {
    const id = crypto.randomUUID();
    const row = document.createElement("div");
    row.className = "form-grid";
    row.dataset.gameWeek = "";
    row.innerHTML = select("Week type", "kind-" + id, [["division", "Division play"], ["crossover", "Conference crossover"], ["swiss", "Swiss"], ["makeup", "Makeup week"]], week.kind) +
      field("First day", "start-" + id, week.start ?? "", "date", "required") +
      field("Last day", "end-" + id, week.end ?? "", "date", "required") +
      '<button class="btn btn-ghost" type="button">Remove week</button>';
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
      '<button class="btn btn-ghost" type="button">Remove</button>';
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
  updateMode();
}
