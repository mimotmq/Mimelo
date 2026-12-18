APP.run(async () => {
  const { $, $$, esc, text } = UI;
  const id = Number(APP.params.get("player"));
  const requestedGame = APP.params.get("game");
  const overview = !requestedGame;
  let p = await APP.api("players/" + id);
  const profileUrl = (game, format) => {
    const query = new URLSearchParams({ player: id });
    if (game) query.set("game", game);
    if (format) query.set("format", format);
    return "player.html?" + query;
  };
  if (p.merged_into) {
    const query = new URLSearchParams(APP.params);
    query.set("player", p.merged_into);
    location.replace("player.html?" + query);
    return;
  }
  document.title = p.name + " · Player profile · mimELo";
  $(".breadcrumb").innerHTML =
    `<a href="index.html">Home</a><span class="sep">/</span><a href="players.html">Players</a><span class="sep">/</span><span>${esc(p.name)}</span>`;
  text("[data-player-name]", p.name);
  text("[data-player-handle]", p.handle ? "@" + p.handle : "Fill-in player");
  $("#player-avatar").innerHTML = UI.avatar(p.name, "", p.photo);
  const { renderProfileFlairs } = await import("./profile-flairs.js");
  $("#player-flairs").innerHTML = renderProfileFlairs(
    p.profile,
    overview ? null : APP.game.kind,
  );
  if (p.profile.bio) {
    $(".player-hero").insertAdjacentHTML(
      "afterend",
      `<p class="profile-bio">${esc(p.profile.bio)}</p>`,
    );
  }
  const records = p.records || [];
  let placements = await APP.api(`players/${id}/placements`);
  const playerFormats = (game) => [...new Set([
    ...records.filter((r) => r.game === game).map((r) => r.format),
    ...placements.filter((r) => r.game === game).map((r) => r.format),
  ])];
  const activeGames = APP.games.filter((g) =>
    playerFormats(g.slug).length,
  );
  const filterRow = $("#record-link").closest(".filter-row");
  const usagePanel = $("#player-teams").closest(".panel");
  function hideDetails() {
    filterRow.hidden = true;
    $$("[role=tabpanel]", $("main")).forEach((panel) => (panel.hidden = true));
  }
  function doublesNote(row) {
    if (row.format !== "doubles") return "";
    const names = (row.partners || []).map((partner) => partner.name);
    return names.length ? "* Doubles with " + names.join(", ") : "* Doubles";
  }
  function renderSilverware(rows) {
    const section = $("#player-silverware");
    const wins = rows.filter((row) => row.won);
    section.hidden = !wins.length;
    $("ul", section).innerHTML = wins.map((row) => {
      const note = doublesNote(row);
      const trophy = row.trophy
        ? `<img src="${esc(row.trophy)}" width="26" height="26" alt="">`
        : UI.icon("trophy", 23);
      return `<li><a href="${esc(APP.url("competition", { game: row.game, id: row.id }))}">${trophy}<span>${esc(row.name)}${note ? `*<small>${esc(note)}</small>` : ""}</span></a></li>`;
    }).join("");
  }
  function renderPlacements(target, rows, allGames = false) {
    const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13
      ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
    target.innerHTML = rows.length
      ? `<ul class="placement-list">${rows.map((row) => {
          const gameName = APP.games.find((g) => g.slug === row.game)?.name;
          const partner = doublesNote(row);
          const roundLabel = row.kind === "league" ? "Playoffs" : "Knockout";
          const round = row.knockout;
          const knockout = round && (round.place ? ordinal(round.place) : round.best
            ? "Best " + round.best : {
              not_qualified: row.qualification?.incoming === false ? "Qualified · replaced" : "Not qualified",
              pending: "Awaiting draw", in_progress: "In progress", unplaced: "No placing",
            }[round.state]);
          const table = row.table && `${ordinal(row.table.place)} position${row.table.complete || row.replacement ? "" : " (current)"}`;
          const standingsLabel = row.kind === "league" ? "League" : "Group " + row.table?.pool;
          const tableNotes = [
            row.replacement && `Replaced by ${row.replacement.name}. This was the league position before the handoff.`,
            row.predecessor && `Took over from ${row.predecessor.name}.`,
            row.withdrawn && "Withdrew from the league.",
            row.notes?.standings,
            partner && partner.slice(2),
          ].filter(Boolean);
          const knockoutNotes = [
            row.qualification && UI.qualificationNote(row.qualification, row.kind === "league" ? "playoffs" : "knockout stage"),
            row.notes?.knockout,
            partner && partner.slice(2),
          ].filter(Boolean);
          const outcome = (label, detail, notes) => detail &&
            `<span class="chip">${esc(label)} · ${esc(detail)}${UI.positionNote(notes, `${label} position notes for ${row.name}`)}</span>`;
          const items = [
            row.kind !== "knockout" && outcome(standingsLabel, table || (tableNotes.length ? row.withdrawn ? "Withdrawn" : row.former ? "Former entry" : "Entry" : ""), tableNotes),
            ...(row.table?.scopes || []).map((scope) => outcome(scope.name, ordinal(scope.place) + " position", [])),
            outcome(roundLabel, knockout || (row.notes?.knockout ? "Entry" : ""), knockoutNotes),
          ].filter(Boolean);
          return `<li><div><a class="panel-link" href="${esc(APP.url("competition", { game: row.game, id: row.id }))}">${esc(row.name)}</a>${allGames ? `<small>${esc(gameName)} · ${row.format === "doubles" ? "Doubles" : "Singles"}</small>` : ""}</div><div class="placement-details"><div class="placement-results">${items.join("") || '<span class="muted">Awaiting draw</span>'}</div>${partner ? `<small>${esc(partner)}</small>` : ""}</div></li>`;
        }).join("")}</ul>`
      : UI.empty("No competition entries in this game and format.");
  }
  if (overview) {
    hideDetails();
    $(".player-elo").hidden = true;
    const total = records.reduce((sum, r) => sum + r.matches, 0);
    $("#player-stats").innerHTML = total
      ? `<div class="player-stat"><b>${activeGames.length}</b><span>Games played</span></div><div class="player-stat"><b>${total}</b><span>Recorded matches</span></div>`
      : "";
    const section = document.createElement("section");
    section.className = "profile-game-section";
    section.setAttribute("aria-labelledby", "profile-games-title");
    section.innerHTML =
      '<h2 id="profile-games-title" class="section-title">Game records</h2>' +
      (activeGames.length
        ? `<div class="profile-games">${activeGames
            .map((g) => {
              const pools = records.filter((r) => r.game === g.slug);
              return `<a class="profile-game-card panel" data-profile-game="${g.slug}" href="${esc(profileUrl(g.slug))}"><h2>${esc(g.name)}</h2>${playerFormats(g.slug)
                .map((format) => {
                  const pool = pools.find((r) => r.format === format);
                  const rating = p.ratings.find(
                    (r) => r.game === g.slug && r.format === format,
                  );
                  return `<div class="profile-game-format"><span>${format === "doubles" ? "Doubles" : "Singles"} · ${UI.count(pool?.matches || 0, "match", "matches")}</span>${rating ? `<b>${UI.elo(rating)} Elo</b>` : "<span>Not rated yet</span>"}</div>`;
                })
                .join(
                  "",
                )}<span class="link-arrow">View records ${UI.icon("arrow", 16)}</span></a>`;
            })
            .join("")}</div>`
        : UI.empty("No recorded games yet."));
    ($(".profile-bio") || $(".player-hero")).after(section);
    if (placements.length) {
      const competitionSection = document.createElement("section");
      competitionSection.className = "panel profile-game-section";
      competitionSection.innerHTML = '<div class="panel-head"><h2>Competition placements</h2></div><div></div>';
      renderPlacements(competitionSection.lastElementChild, placements, true);
      section.after(competitionSection);
    }
    return;
  }
  const game = APP.games.find((g) => g.slug === requestedGame);
  const formats = playerFormats(requestedGame);
  const header = document.createElement("div");
  header.className = "profile-game-header";
  header.innerHTML = `<a class="btn btn-outline btn-sm" href="${esc(profileUrl())}">All games</a><h2>${esc(game?.name || "Game records")}</h2>`;
  filterRow.before(header);
  if (!game || !formats.length) {
    hideDetails();
    $(".player-elo").hidden = true;
    $("#player-stats").hidden = true;
    header.after(
      Object.assign(document.createElement("div"), {
        className: "panel panel-body",
        textContent: game
          ? `No matches recorded for this player in ${game.name}.`
          : "Choose a game from this player's overview.",
      }),
    );
    return;
  }
  let format = formats.includes(APP.params.get("format"))
    ? APP.params.get("format")
    : formats.includes("singles")
      ? "singles"
      : formats[0];
  const selector = document.createElement("div");
  selector.className = "filter-row";
  selector.innerHTML =
    UI.select(
      "Game",
      "profile-game",
      [["", "All games"], ...activeGames.map((g) => [g.slug, g.name])],
      game.slug,
    ) +
    (formats.length > 1
      ? UI.select(
          "Rating format",
          "profile-format",
          formats.map((format) => [
            format,
            format === "doubles" ? "Doubles" : "Singles",
          ]),
          format,
        )
      : "");
  header.after(selector);
  $("#field-profile-game").onchange = (event) => {
    location.href = profileUrl(event.target.value);
  };
  $("#record-link").href =
    "game.html?" + new URLSearchParams({ game: game.slug, view: "record" });
  const allMatches = $("#recent-body")
    .closest(".panel")
    .querySelector(".panel-link");
  allMatches.href = profileUrl(game.slug, format) + "#matches";
  const activateTab = () => {
    const tab = document.getElementById("pt-" + location.hash.slice(1));
    if (tab?.matches('[role="tab"]')) tab.click();
  };
  window.addEventListener("hashchange", activateTab);
  activateTab();
  const matchParams = () => `game=${game.slug}&player=${id}&format=${format}`;
  function bindMatchLinks(root) {
    $$("[data-match]", root).forEach((link) => {
      link.onclick = (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        UI.matchDialog(link.dataset.match).catch((error) => UI.toast(error.message));
      };
    });
  }
  function renderMatches(target, matches) {
    target.innerHTML = matches.map((m) => {
      const entry = m.ledger.find((l) => l.player_id === id);
      return `<tr><td>${UI.date(m.played_at ?? m.submitted)}</td><td>${UI.resultCard(m, { namesOnly: m.format !== "doubles" })}</td><td>${esc(m.competition_name || "Friendly")}</td><td>${esc(UI.status(m))}</td><td>${entry ? UI.rating(entry.delta) : "—"}</td></tr>`;
    }).join("") || '<tr><td colspan="5">No matching results.</td></tr>';
    UI.matchTable(target.closest("table"));
    bindMatchLinks(target);
  }
  const recentMore = $("#recent-more"), recentButton = $("button", recentMore);
  const recentPage = (offset = 0) => APP.api(`matches?${matchParams()}&status=accepted&limit=10&offset=${offset}`);
  let recentHistory;
  recentButton.onclick = async () => {
    const history = recentHistory;
    if (!history || history.format !== format) return;
    recentButton.disabled = true;
    try {
      const result = await recentPage(history.offset);
      if (history !== recentHistory || history.format !== format) return;
      for (const match of result.rows) history.matches.set(match.id, match);
      history.offset += result.rows.length;
      renderMatches($("#recent-body"), [...history.matches.values()]);
      recentMore.hidden = history.offset >= result.total || !result.rows.length;
    } catch (error) {
      UI.toast(error.message);
    } finally {
      recentButton.disabled = false;
    }
  };
  let matchRequest = 0;
  async function loadMatches(offset = 0) {
    const current = ++matchRequest;
    const result = await APP.api(`matches?${matchParams()}&offset=${offset}`);
    if (current !== matchRequest) return;
    text("#match-count", UI.count(result.total, "match", "matches"));
    renderMatches($("#all-matches-body"), result.rows);
    UI.pager($("#pp-matches"), result, (page) => loadMatches(page).catch((e) => UI.toast(e.message)));
    return result.total;
  }
  const opponent = $("#head-to-head-opponent"), comparison = $("#head-to-head-results");
  await UI.picker(opponent, { exclude: id });
  let comparisonRequest = 0;
  async function compare(offset = 0) {
    const current = ++comparisonRequest;
    if (!opponent.value) {
      comparison.innerHTML = UI.empty("Choose a player to compare records.");
      return;
    }
    if (!offset) comparison.innerHTML = UI.empty("Loading head-to-head…");
    try {
      const result = await APP.api(`players/${id}/head-to-head?game=${game.slug}&format=${format}&opponent=${opponent.value}&offset=${offset}`);
      if (current !== comparisonRequest) return;
      const { americanOdds } = await import("./match-overview.js");
      if (current !== comparisonRequest) return;
      const [a, b] = result.sides;
      const scoreLabel = { fc: "Goals", madden: "Points", tennis: "Sets" }[game.kind] || "Games";
      const stat = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
      const stats = [
        stat("Matches played", result.total),
        stat(a.name + " wins", result.wins),
        ...(game.kind === "fc" || result.draws ? [stat(game.kind === "madden" ? "Ties" : "Draws", result.draws)] : []),
        stat(b.name + " wins", result.losses),
        stat(scoreLabel + " · " + a.name, result.score_for),
        stat(scoreLabel + " · " + b.name, result.score_against),
      ];
      const odds = result.odds.outcomes.map(({ side, probability }) => {
        const player = result.sides[side];
        const percent = probability.toLocaleString(undefined, { style: "percent", maximumFractionDigits: 1 });
        return `<div><dt>${esc(player?.name || "Draw")}</dt><dd>${percent} <small>(${americanOdds(probability)})</small></dd>${player ? `<small>${UI.elo(player)} Elo</small>` : ""}</div>`;
      });
      if (!offset) comparison.innerHTML = `<section class="comparison-section"><h3>Current Elo odds</h3><p class="hint">${format === "doubles" ? "Compares the two players’ individual doubles ratings. Team odds depend on both partners." : game.kind === "fc" ? "Before penalties, with teams treated as equal." : game.kind === "madden" ? "Including overtime, with teams treated as equal." : "Based on current singles ratings."}${result.odds.provisional ? " Includes provisional Elo." : ""}</p><dl class="comparison-stats">${odds.join("")}</dl></section><section class="comparison-section"><h3>Head-to-head record</h3><p class="hint">Accepted results played against each other${format === "doubles" ? " on opposing sides" : ""}.</p><dl class="comparison-stats">${stats.join("")}</dl></section><section id="comparison-matches" class="comparison-section"><h3>Previous matches</h3><div class="table-wrap"><table class="profile-match-table"><thead><tr><th>Date</th><th>Match</th><th>Competition</th><th>Status</th><th>Elo change</th></tr></thead><tbody></tbody></table></div></section>`;
      const meetings = $("#comparison-matches");
      renderMatches($("tbody", meetings), result.rows);
      if (result.total > result.limit || offset) UI.pager(meetings, result, compare);
    } catch (error) {
      if (current === comparisonRequest) comparison.innerHTML = UI.empty(error.message);
    }
  }
  opponent.onchange = () => compare();
  await compare();
  async function render(refresh = false) {
    if (refresh) [p, placements] = await Promise.all([
      APP.api("players/" + id),
      APP.api(`players/${id}/placements`),
    ]);
    const renderFormat = format;
    const [book, recent, total] = await Promise.all([
      APP.api(`players/${id}/record?game=${game.slug}&format=${format}`),
      recentPage(),
      loadMatches(),
    ]);
    if (renderFormat !== format || total === undefined) return;
    recentHistory = { format, offset: recent.rows.length, matches: new Map(recent.rows.map((match) => [match.id, match])) };
    recentMore.hidden = recent.rows.length >= recent.total;
    renderMatches($("#recent-body"), recent.rows);
    const gamePlacements = placements.filter((row) => row.game === game.slug);
    renderSilverware(gamePlacements);
    renderPlacements($("#player-placements"), gamePlacements.filter((row) => row.format === format));
    const rating = p.ratings.find(
      (r) => r.game === game.slug && r.format === format,
    );
    text("[data-player-elo]", rating ? UI.elo(rating) : "Unrated");
    const peak = $(".player-elo .peak");
    peak.innerHTML = [
      rating && !book.provisional ? `Peak ${UI.peak(rating)}` : "",
      book.rank ? `Rank #${book.rank}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    peak.hidden = !peak.textContent;
    text(
      ".player-elo .label",
      rating
        ? book.provisional
          ? `Provisional · ${book.rated_matches} of ${book.provisional_matches} rated matches`
          : "Established Elo"
        : "Awaiting first Elo checkoff",
    );
    const statistics = [
      game.kind === "madden"
        ? [book.w + "–" + book.l + (book.d ? "–" + book.d : ""), book.d ? "Game W–L–T" : "Game W–L"]
        : game.kind === "fc"
        ? [book.w + "–" + book.d + "–" + book.l, "Match W–D–L"]
        : [book.w + "–" + book.l, "Match W–L"],
      [total, "Recorded " + format + " matches"],
    ];
    if (game.kind === "fc") {
      statistics.push(
        [book.goals_for, "Goals scored"],
        [book.goals_against, "Goals conceded"],
        [UI.rating(book.goal_difference), "Goal difference"],
      );
    }
    if (game.kind === "smash") {
      statistics.push(
        [book.games.w + "–" + book.games.l, "Individual game W–L"],
        [book.games.played, "Individual games played"],
      );
    }
    $("#player-stats").innerHTML = statistics.map(([value, label]) =>
      `<div class="player-stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`,
    ).join("");
    text(
      "#elo-change",
      rating
        ? UI.rating(rating.elo - 1000) +
            (book.provisional ? " · provisional" : " all time")
        : "Not rated yet",
    );
    text(
      ".player-grid .panel:first-child .sub",
      "Latest 200 Elo checkoffs in this game and format",
    );
    const history = [...book.history].reverse();
    const historyPanel = $("#spark-wrap").closest(".panel");
    historyPanel.hidden = history.length === 0;
    if (history.length) {
      const values = [history[0].before, ...history.map((h) => h.after)];
      const lo = Math.min(...values) - 10,
        hi = Math.max(...values) + 10;
      const points = values
        .map(
          (value, i) =>
            `${20 + (i / (values.length - 1)) * 660},${180 - ((value - lo) / (hi - lo)) * 150}`,
        )
        .join(" ");
      $("#spark-wrap").innerHTML =
        `<svg viewBox="0 0 700 210" role="img" aria-label="Published Elo history"><line x1="20" y1="180" x2="680" y2="180" stroke="var(--line)"/><polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="3"/><text x="20" y="205" fill="currentColor">${UI.date(history[0].played_at ?? history[0].submitted)}</text></svg>`;
    }
    const usage = book.partners || book.fighters || book.teams;
    usagePanel.hidden = !usage.length;
    if (usage.length) {
      const fighters = game.kind === "smash";
      text("#player-usage-title", book.partners ? "Most played with" : fighters ? "Most played characters" : "Most played clubs");
      text("#player-usage-sub", fighters ? "Appearance and W–L by individual game" : "Accepted matches played");
      const rows = usage.map((entry) => {
        const appearances = fighters
          ? UI.count(entry.appearances, "game")
          : UI.count(entry.appearances, "match", "matches");
        if (book.partners)
          return `<div class="team-usage player-partner-usage">${UI.playerLink(entry)}<span>${appearances}</span></div>`;
        const icon = entry.image
          ? `<img class="player-usage-icon" src="${esc(entry.image)}" alt="" loading="lazy">`
          : `<span class="monogram" aria-hidden="true">${esc(entry.code || UI.initials(entry.name))}</span>`;
        const record = fighters ? ` · ${entry.w}–${entry.l}` : "";
        return `<div class="team-usage">${icon}<b>${esc(entry.name)}</b><span>${appearances}${record}</span></div>`;
      });
      const list = $("#player-teams");
      const previewCount = 3;
      const extra = book.partners ? [] : rows.slice(previewCount);
      list.innerHTML = `<div>${(extra.length ? rows.slice(0, previewCount) : rows).join("")}</div>`;
      if (extra.length) {
        const label = fighters ? "characters" : "clubs";
        list.insertAdjacentHTML("beforeend", `<div class="player-usage-disclosure"><button type="button" class="btn btn-outline btn-sm" popovertarget="player-usage-more">${extra.length} more ${extra.length === 1 ? label.slice(0, -1) : label}${UI.icon("chevron", 15)}</button><div id="player-usage-more" popover role="region" aria-label="More ${label}" tabindex="0">${extra.join("")}</div></div>`);
        if (!fighters) {
          const disclosure = $(".player-usage-disclosure", list);
          const trigger = $("button", disclosure), more = $("[popover]", disclosure);
          let preview = false, closeTimer;
          trigger.onpointerenter = (event) => {
            clearTimeout(closeTimer);
            if (event.pointerType !== "mouse" || more.matches(":popover-open")) return;
            preview = true;
            more.showPopover({ source: trigger });
          };
          trigger.onclick = (event) => {
            if (event.pointerType === "mouse") event.preventDefault();
          };
          trigger.onpointerleave = more.onpointerleave = () => {
            clearTimeout(closeTimer);
            closeTimer = setTimeout(() => {
              if (preview && !trigger.matches(":hover") && !more.matches(":hover, :focus-within"))
                more.hidePopover();
            }, 160);
          };
          more.onpointerenter = () => clearTimeout(closeTimer);
          more.ontoggle = (event) => {
            if (event.newState === "closed") {
              clearTimeout(closeTimer);
              preview = false;
            }
          };
        }
      }
    }
    $("#snapshot-body").innerHTML =
      `<div class="summary-meta"><div><span>Game</span><b>${esc(game.name)}</b></div><div><span>Format</span><b>${format}</b></div>${rating && !book.provisional ? `<div><span>Peak</span><b>${UI.peak(rating)}</b></div>` : ""}</div>`;
  }
  if ($("#field-profile-format"))
    $("#field-profile-format").onchange = async (event) => {
      format = event.target.value;
      allMatches.href = profileUrl(game.slug, format) + "#matches";
      history.replaceState(history.state, "", profileUrl(game.slug, format) + location.hash);
      await Promise.all([render(), compare()]).catch((error) => UI.toast(error.message));
    };
  window.addEventListener("records-changed", () =>
    Promise.all([render(true), compare()]).catch((error) => UI.toast(error.message)),
  );
  await render();
});
