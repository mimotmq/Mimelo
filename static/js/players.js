APP.run(async () => {
  const { $, esc } = UI;
  UI.text(
    ".directory-disclaimer",
    "Shared player identities, independent records in each game.",
  );
  UI.text(".directory-hint", "Browse player profiles");
  $("#directory-search").placeholder = "Search names or handles";
  // Opened from a game's screen, the directory starts on that game's players.
  const params = new URLSearchParams(location.search);
  let selected = APP.games.some((g) => g.slug === params.get("game")) ? params.get("game") : "all";
  const filter = document.createElement("div");
  filter.className = "directory-filter";
  filter.setAttribute("role", "group");
  filter.setAttribute("aria-label", "Filter by game");
  $(".directory-toolbar").append(filter);
  $(".directory-hint").remove();
  const chips = () => {
    filter.innerHTML = [["all", "All games"], ...APP.games.map((g) => [g.slug, g.name])]
      .map(([slug, name]) => `<button type="button" class="directory-chip" data-game="${slug}" aria-pressed="${slug === selected}">${slug === "all" ? "" : `<span class="directory-game-dot" data-game="${slug}"></span>`}${esc(name)}</button>`)
      .join("");
    const game = APP.games.find((g) => g.slug === selected);
    UI.text(".directory-hero .sub", game ? `Everyone with a ${game.name} record.` : "Everyone in the record book, across all games.");
  };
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
  chips();
  const active = filter.querySelector('[aria-pressed="true"]');
  if (active) filter.scrollLeft = active.offsetLeft - (filter.clientWidth - active.offsetWidth) / 2;
  const photo = (p) => p.photo
    ? `<img class="directory-avatar" src="${esc(p.photo)}" alt="" loading="lazy">`
    : UI.avatar(p.name, "directory-initials");
  // One game's line: Elo per format and the accepted record.
  const gameRecord = (p, g) => {
    const formats = p.records.filter((r) => r.game === g.slug);
    const elo = (format) => p.ratings.find((r) => r.game === g.slug && r.format === format);
    return formats.map((r) => {
      const rating = elo(r.format);
      return `<div class="directory-record"><span class="directory-label">${r.format === "doubles" ? "Doubles" : "Singles"}</span>${rating ? `<b>${Math.round(rating.elo)}</b><span class="muted">Elo${rating.provisional ? " · provisional" : ""}</span>` : '<span class="muted directory-unrated">Unrated</span>'}<span class="directory-wdl">${r.w}W ${r.d ? r.d + "D " : ""}${r.l}L</span></div>`;
    }).join("") || '<span class="muted">No accepted results yet.</span>';
  };
  async function load(offset = 0) {
    const query = new URLSearchParams({ offset, q: $("#directory-search").value });
    if (selected !== "all") query.set("game", selected);
    const result = await APP.api("players?" + query);
    const game = APP.games.find((g) => g.slug === selected);
    if (game) {
      UI.text("#directory-count", result.total);
      $("#directory-empty").hidden = result.total > 0;
      $("#player-directory").innerHTML = result.rows
        .map((p) => {
          const href = `player.html?player=${p.id}&game=${game.slug}`;
          return `<article class="directory-player panel"><div class="directory-player-main">${photo(p)}<a class="directory-player-name" href="${href}"><h2>${esc(p.handle ? "@" + p.handle : p.name)}</h2><span>${esc(p.handle ? p.name : "Fill-in player")}</span></a></div><div class="directory-games"><span class="directory-label"><span class="directory-game-dot" data-game="${game.slug}"></span> ${esc(game.name)}</span><div class="directory-records">${gameRecord(p, game)}</div></div><a class="link-arrow" href="${href}">View ${esc(game.name)} profile ${UI.icon("arrow", 16)}</a></article>`;
        })
        .join("");
      UI.pager($("#player-directory").parentElement, result, load);
      return;
    }
    UI.text("#directory-count", result.total);
    $("#directory-empty").hidden = result.total > 0;
    $("#player-directory").innerHTML = result.rows
      .map((p) => {
        const games = APP.games.filter((g) =>
          p.records.some((r) => r.game === g.slug),
        );
        return `<article class="directory-player panel"><div class="directory-player-main">${photo(p)}<a class="directory-player-name" href="player.html?player=${p.id}"><h2>${esc(p.handle ? "@" + p.handle : p.name)}</h2><span>${esc(p.handle ? p.name : "Fill-in player")}</span></a></div><div class="directory-games"><span class="directory-label">Game records</span><div class="directory-game-list">${games.map((g) => `<a class="directory-game-link" href="player.html?player=${p.id}&game=${g.slug}"><span class="directory-game-dot" data-game="${g.slug}"></span>${esc(g.name)} ${UI.icon("arrow", 14)}</a>`).join("") || '<span class="muted">No recorded games yet.</span>'}</div></div><a class="link-arrow" href="player.html?player=${p.id}">View profile ${UI.icon("arrow", 16)}</a></article>`;
      })
      .join("");
    UI.pager($("#player-directory").parentElement, result, load);
  }
  let timer;
  $("#directory-search").oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => load().catch((e) => UI.toast(e.message)), 200);
  };
  await load();
});
