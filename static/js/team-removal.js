import { teamCategories, categoryLabel } from "./game-kinds.js";

export function removeTeams(slug, onRemoved, team) {
  const { $, esc, select } = UI;
  const categories = teamCategories(APP.games.find((g) => g.slug === slug)?.kind || "fc");
  const dialog = UI.dialog(team ? "Remove team" : "Remove teams", `
    <form class="settings-form">
      <p>Removed teams disappear from the catalog and new match pickers. Existing matches keep their teams.</p>
      ${select("Category", "removal-category", categories.map((value) => [value, categoryLabel(value)]), team?.gender.toLowerCase() || categories[0])}
      ${team ? `<p>${esc(team.name)} · ${esc(team.code)}</p>` : `
      <div class="field"><label for="team-removal-file">Team removal CSV</label>
        <input id="team-removal-file" type="file" accept=".csv,text/csv" required>
        <p class="hint">Include a code column. Name and gender are optional.</p>
      </div>`}
      <div class="form-actions"><button class="btn btn-outline" type="submit">Preview removal</button>
        <button class="btn btn-primary" type="button" data-confirm-removal hidden>Remove selected teams</button></div>
      <p role="status"></p><div data-removal-preview></div>
    </form>`);
  const form = $("form", dialog);
  const category = $("#field-removal-category", dialog);
  const fileInput = $("#team-removal-file", dialog);
  const status = $('[role="status"]', dialog);
  const results = $("[data-removal-preview]", dialog);
  const remove = $("[data-confirm-removal]", dialog);
  let selection;
  category.disabled = Boolean(team);
  function reset() {
    selection = undefined;
    results.replaceChildren();
    remove.hidden = true;
    status.textContent = "";
  }
  function busy(value) {
    for (const control of form.elements) control.disabled = value;
    if (team) category.disabled = true;
  }
  category.onchange = reset;
  if (fileInput) fileInput.onchange = reset;
  form.onsubmit = async (event) => {
    event.preventDefault();
    reset();
    busy(true);
    try {
      const gender = category.value;
      const file = fileInput?.files[0];
      if (file?.size > 256_000) throw new Error("Choose a CSV under 256 KB.");
      const list = team ? { codes: [team.code] } : { csv: await file.text() };
      const { teams, missing } = await APP.api(`teams/${slug}/removal/preview`, { gender, ...list });
      selection = { gender, ids: teams.map(({ id }) => id) };
      status.textContent = UI.count(teams.length, "team", "teams") + " ready to remove.";
      results.innerHTML = (missing.length ? `<p>Codes outside this active catalog: ${esc(missing.join(", "))}</p>` : "") +
        (teams.length ? `<div class="table-wrap"><table><thead><tr><th>Code</th><th>Team</th><th>League</th></tr></thead>
        <tbody>${teams.map((item) => `<tr><td>${esc(item.code)}</td><td>${esc(item.name)}</td><td>${esc(item.league)}</td></tr>`).join("")}</tbody></table></div>` : "");
      remove.hidden = !teams.length;
      remove.textContent = "Remove " + UI.count(teams.length, "team", "teams");
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy(false);
    }
  };
  remove.onclick = async () => {
    if (!selection) return;
    busy(true);
    try {
      const { changed } = await APP.api(`teams/${slug}/removal`, { ...selection, archived: true }, "PATCH");
      dialog.close();
      await onRemoved(changed);
    } catch (error) {
      if (dialog.isConnected) status.textContent = error.message;
      else UI.toast(error.message);
    } finally {
      busy(false);
    }
  };
}
