// Gameweek 7 court sheet: one list per wave, so it reads on a phone without
// sideways scrolling. Each wave's games start together.
export function courtSheetMarkup(c, { esc, name, leagueDate, button }) {
  const session = c.leagueCalendar?.session;
  if (!session) return "";
  const games = c.fixtures.filter((f) => f.session_round && f.wave);
  const waves = [...new Set(games.map((f) => f.wave))].sort((a, b) => a - b);
  const result = (f) => f.double_forfeit ? "Double forfeit" : f.no_contest ? "No contest"
    : f.status === "completed" ? `${name(f.winner)} won` : "";
  const facts = [
    leagueDate(session.day) + (session.rain ? " (rain date)" : ""),
    session.start ? "starts " + session.start + " ET" : "",
    session.courts + (session.courts === 1 ? " court" : " courts"),
  ].filter(Boolean).join(" · ");
  const body = waves.length
    ? waves.map((wave) => {
      const rows = games.filter((f) => f.wave === wave).sort((a, b) => a.court - b.court);
      return `<div class="court-wave"><h3>Wave ${wave} · Round ${rows[0].session_round}</h3><ol class="court-list">${rows.map((f) =>
        `<li><span class="court-number">Court ${f.court}</span><span class="court-teams"><span>${esc(name(f.a))}</span><span><span class="court-vs" aria-hidden="true">v</span><span class="sr-only">versus</span> ${esc(name(f.b))}</span></span>${result(f) ? `<span class="court-result">${esc(result(f))}</span>` : ""}</li>`).join("")}</ol></div>`;
    }).join("")
    : `<p class="hint">The draw is published when the bye week ends and every earlier game is settled.</p>`;
  return `<section class="panel" aria-labelledby="court-sheet-title"><div class="panel-head"><h2 id="court-sheet-title">Gameweek 7 court sheet</h2>${c.canManage && c.state === "active" ? button("Session settings", "session-settings") : ""}</div>
    <div class="panel-body"><p>${esc(facts)}</p>${body}</div></section>`;
}

export function sessionSettings(c, reload) {
  const { field, formDialog } = UI;
  const session = c.leagueCalendar.session;
  formDialog("Session settings",
    field("Courts", "courts", session.courts, "number", 'min="1" max="10" required') +
    field("Start time (Eastern)", "start", session.start ?? "", "time") +
    `<label class="check"><input type="checkbox" name="rain" ${session.rain ? "checked" : ""}> Play on the rain date (${esc(session.rainLabel)})</label>` +
    '<p class="hint">With fewer than 10 courts, each round is split into waves and Round 3 is played last. Courts and the date lock once a session result is submitted.</p>',
  async (data) => {
    await APP.api(`competitions/${c.id}/session`, {
      courts: Number(data.get("courts")), start: data.get("start") || null, rain: data.has("rain"),
    }, "PATCH");
    await reload();
  });
  function esc(value) { return UI.esc(value); }
}
