// Site-wide directory of every competition that is not finished, grouped by game.
APP.run(async () => {
  const { $, esc } = UI;
  const params = new URLSearchParams(location.search);
  let selected = APP.games.some((g) => g.slug === params.get("game")) ? params.get("game") : "all";
  const kinds = { league: "League", knockout: "Knockout", groups: "Groups & knockout" };
  const states = { registration: "Registration open", closed: "Starting soon", active: "In progress" };
  const filter = $("#directory-games");
  const chips = () => {
    filter.innerHTML = [["all", "All games"], ...APP.games.map((g) => [g.slug, g.name])]
      .map(([slug, name]) => `<button type="button" class="directory-chip" data-game="${slug}" aria-pressed="${slug === selected}">${slug === "all" ? "" : `<span class="directory-game-dot" data-game="${slug}"></span>`}${esc(name)}</button>`)
      .join("");
  };
  const item = (c) => {
    const format = c.format === "doubles" ? "Doubles" : "Singles";
    const progress = c.fixture_count ? `${c.played} of ${UI.count(c.fixture_count, "fixture")} played` : "Draw not made yet";
    const share = c.fixture_count ? Math.round((100 * c.played) / c.fixture_count) : 0;
    return `<a class="competition-list-item directory-competition" href="competition.html?${new URLSearchParams({ game: c.game, id: c.id })}">
      <div class="competition-list-copy"><span class="directory-state" data-state="${esc(c.state)}">${esc(states[c.state] || c.state)}</span><h2>${esc(c.name)}</h2>
      <p>${esc(kinds[c.kind] || c.kind)} · ${format} · ${UI.count(c.entry_count, "entry", "entries")}</p>
      <p class="directory-progress"><span class="directory-progress-track" aria-hidden="true"><span style="width:${share}%"></span></span>${progress}</p></div>
      <span class="competition-list-arrow" aria-hidden="true">${UI.icon("arrow", 20)}</span></a>`;
  };
  async function load(offset = 0) {
    const query = new URLSearchParams({ game: selected, state: "ongoing", offset, q: $("#directory-search").value });
    const result = await APP.api("competitions?" + query);
    UI.text("#directory-count", result.total);
    $("#directory-empty").hidden = result.total > 0;
    const byGame = Object.groupBy(result.rows, (c) => c.game);
    $("#competition-directory").innerHTML = APP.games
      .filter((g) => byGame[g.slug])
      .map((g) => `<section class="directory-game-section"><h2 class="directory-game-heading"><a href="game.html?game=${g.slug}&view=competitions"><span class="directory-game-dot" data-game="${g.slug}"></span>${esc(g.name)}</a><span class="muted">${UI.count(byGame[g.slug].length, "competition")}</span></h2><div class="directory-competition-list">${byGame[g.slug].map(item).join("")}</div></section>`)
      .join("");
    UI.pager($("#competition-directory").parentElement, result, load);
  }
  chips();
  const active = filter.querySelector('[aria-pressed="true"]');
  if (active) filter.scrollLeft = active.offsetLeft - (filter.clientWidth - active.offsetWidth) / 2;
  filter.onclick = (event) => {
    const chip = event.target.closest("[data-game]");
    if (!chip) return;
    selected = chip.dataset.game;
    const url = new URL(location.href);
    if (selected === "all") url.searchParams.delete("game");
    else url.searchParams.set("game", selected);
    history.replaceState(null, "", url);
    chips();
    load().catch((e) => UI.toast(e.message));
  };
  let timer;
  $("#directory-search").oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => load().catch((e) => UI.toast(e.message)), 200);
  };
  await load();
});
