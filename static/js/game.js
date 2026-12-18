APP.run(async () => {
  const { $, $$, esc, text, button, field, select } = UI,
    g = APP.game;
  document.body.classList.add("game-page");
  let view = APP.params.get("view") || "overview",
    matchStatus = "";
  const valid = [
    "overview",
    "matches",
    "rankings",
    "competitions",
    "players",
    "record",
    "review",
  ];
  if (!valid.includes(view)) view = "overview";
  const hasDoubles = UI.hasDoubles(g.kind);
  if (hasDoubles) {
    text("#tab-elo", "Singles");
    text("#panel-elo h2", "Singles Elo ratings");
    $("#tab-doubles").hidden = false;
    if (g.kind === "pickleball") {
      $("#tab-elo").setAttribute("aria-selected", "false");
      $("#tab-elo").tabIndex = -1;
      $("#panel-elo").hidden = true;
      $("#tab-doubles").setAttribute("aria-selected", "true");
      $("#tab-doubles").tabIndex = 0;
      $("#panel-doubles").hidden = false;
    }
    UI.tabs($("#tab-elo").closest('[role="tablist"]').parentElement);
  }
  text(
    "#overview-sub",
    `${g.name}: independent ratings, competitions, and match records.`,
  );
  text("#overview-table-title", "Elo rankings");
  text("#overview-table-sub", "");
  text("#stat-leader-foot", "Singles Elo leader");
  text("#stat-leader .label", "Rating leader");
  text(
    "#rankings-title + .sub",
    "? = provisional until 8 rated matches in this game and format.",
  );
  text(
    "[data-view-panel=matches] .page-head .sub",
    "Accepted results count toward competitions. Elo requires a separate admin checkoff.",
  );
  text(
    "[data-view-panel=record] .page-head .sub",
    "Submit the result, confirm it with the other side, and let an admin check off Elo.",
  );
  text(
    ".record-summary .notice-card p",
    "An organizer, admin, or representatives from both sides can accept a result. Elo is reviewed separately by an admin.",
  );
  text(
    "[data-view-panel=review] .notice-strip",
    "Accept results and review Elo as separate steps. Only relevant admins can check off ratings.",
  );
  text("#review-title", "Result & Elo review");
  $$("a.side-link")
    .filter((a) => /settings/i.test(a.textContent))
    .forEach((a) => {
      a.innerHTML = UI.icon("settings", 19) + '<span class="rail-caption">Game administration</span>';
      a.title = "Game administration";
      a.setAttribute("aria-label", a.title);
      a.href = "admin.html?game=" + APP.slug;
      a.hidden = !APP.admin();
    });
  const matchRows = (rows, { showElo = false } = {}) =>
    rows
      .map(
        (m) =>
          `<tr><td>${UI.date(m.played_at ?? m.submitted)}</td><td>${UI.resultCard(m)}</td><td>${esc(m.competition_name || "Friendly")}</td>${showElo ? `<td>${m.elo_checked ? "Checked" : "—"}</td>` : ""}<td><span class="status ${m.status === "submitted" ? "status-pending" : "status-live"}">${esc(UI.status(m))}</span></td></tr>`,
      )
      .join("") || `<tr><td colspan="${showElo ? 5 : 4}">No matching results.</td></tr>`;
  function bindMatches(root = document) {
    $$("[data-match]", root).forEach(
      (b) =>
        (b.onclick = (event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          UI.matchDialog(b.dataset.match).catch((e) => UI.toast(e.message));
        }),
    );
  }
  function rankingFilters(root) {
    root.innerHTML = `<fieldset class="ranking-filters"><legend>Show in Elo rankings</legend>${Object.entries(UI.playerGroupLabels).map(([value, label]) =>
      `<label class="check"><input type="checkbox" value="${value}" checked>${label}</label>`,
    ).join("")}<label class="check"><input type="checkbox" value="Provisional">Provisional</label></fieldset>`;
    return () => new URLSearchParams({
      groups: $$('input:checked:not([value="Provisional"])', root).map((input) => input.value).join(","),
      provisional: $('input[value="Provisional"]', root).checked ? "1" : "0",
    });
  }
  const rankingsFilters = $("#ranking-filters"),
    rankingsParams = rankingFilters(rankingsFilters);
  const formats = hasDoubles ? ["singles", "doubles"] : ["singles"];
  async function loadOverviewRankings() {
    const [singles, doubles] = await Promise.all(formats.map((format) =>
      APP.api(`games/${APP.slug}/rankings?format=${format}&limit=5&provisional=0`),
    ));
    const leader = singles.rows[0];
    text("#stat-leader", leader?.name || "—");
    text("#stat-leader-foot", leader ? UI.elo(leader) + " Elo" : "No established ratings yet");
    const table = $("#overview-table").closest("table");
    const headings = "<tr><th>#</th><th>Player</th><th>Elo</th><th>W</th><th>L</th></tr>";
    const rows = (result) => result.rows.map((p) =>
      `<tr><td>${p.rank}</td><td>${UI.playerLink(p)}</td><td class="num">${UI.elo(p)}</td><td>${p.w || 0}</td><td>${p.l || 0}</td></tr>`,
    ).join("") || '<tr><td colspan="5">No established ratings yet.</td></tr>';
    $("thead", table).innerHTML = headings;
    $("#overview-table").innerHTML = rows(singles);
    if (doubles) {
      text("#overview-table-title", "Singles Elo rankings");
      let section = $("#overview-doubles");
      if (!section) {
        section = document.createElement("div");
        section.id = "overview-doubles";
        table.closest(".table-wrap").after(section);
      }
      section.innerHTML = `<h3 class="panel-body">Doubles Elo rankings</h3><div class="table-wrap"><table><thead>${headings}</thead><tbody>${rows(doubles)}</tbody></table></div>`;
    }
  }
  async function overview() {
    const [s, recent, pending, tournaments] = await Promise.all([
      APP.api(`games/${APP.slug}/summary`),
      APP.api(`matches?game=${APP.slug}&limit=5`),
      APP.api(`matches?game=${APP.slug}&status=submitted&limit=5`),
      APP.api(`games/${APP.slug}/recent-competitions`),
      loadOverviewRankings(),
    ]);
    $("#overview-competitions").hidden = !tournaments.length;
    $("#overview-competition-list").innerHTML = tournaments.map((c) =>
      `<a class="recent-competition" href="${APP.url("competition", { id: c.id })}"><strong>${esc(c.name)}</strong>${c.labels ? `<small>${esc(c.labels.join(" · "))}</small>` : ""}</a>`,
    ).join("");
    text("#stat-players", s.players);
    text("#stat-matches", s.matches);
    text("#stat-pending", (s.pending || 0) + (s.elo_pending || 0));
    text("#stat-matches-foot", UI.count(s.accepted || 0, "accepted result"));
    text(
      "#stat-pending-foot",
      `${UI.count(s.pending || 0, "result")} · ${UI.count(s.elo_pending || 0, "Elo checkoff")}`,
    );
    text("#review-badge", (s.pending || 0) + (s.elo_pending || 0));
    $("#overview-activity").innerHTML =
      recent.rows
        .map(
          (m) =>
            `<div class="activity-row"><span class="activity-icon">${UI.icon(m.status === "accepted" ? "check" : "clock", 17)}</span><div class="activity-copy"><b>${m.participants.map((p) => esc(p.name)).join(" · ")}</b><span>${esc(UI.status(m))}</span></div><span class="activity-meta">${UI.date(m.played_at ?? m.submitted)}</span></div>`,
        )
        .join("") || UI.empty("No activity yet.");
    $("#overview-pending").innerHTML =
      pending.rows
        .map((m) => `<div class="leader-row">${UI.resultCard(m)}</div>`)
        .join("") || UI.empty("No results waiting.");
    bindMatches();
  }
  const matchDay = $("#match-day"), clearMatchDay = $("#clear-match-day");
  matchDay.value = APP.params.get("day") || "";
  let matchRequest = 0;
  async function matches(offset = 0) {
    const current = ++matchRequest;
    const query = new URLSearchParams({
      game: APP.slug, offset, status: matchStatus, q: $("#match-search").value,
    });
    clearMatchDay.hidden = !matchDay.value;
    if (matchDay.value) {
      const start = new Date(matchDay.value + "T00:00:00");
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      query.set("from", start.getTime());
      query.set("until", end.getTime());
    }
    const result = await APP.api("matches?" + query);
    if (current !== matchRequest) return;
    $("#matches-body").innerHTML = matchRows(result.rows);
    UI.matchTable($("#matches-body").closest("table"));
    UI.pager($("[data-view-panel=matches]"), result, matches);
    bindMatches();
  }
  matchDay.onchange = () => {
    const url = new URL(location.href);
    if (matchDay.value) url.searchParams.set("day", matchDay.value);
    else url.searchParams.delete("day");
    history.replaceState(history.state, "", url);
    matches().catch((e) => UI.toast(e.message));
  };
  clearMatchDay.onclick = () => {
    matchDay.value = "";
    matchDay.onchange();
  };
  $("#match-filters").innerHTML = [
    ["", "All"],
    ["submitted", "Pending result"],
    ["accepted", "Accepted"],
    ["elo", "Awaiting Elo"],
  ]
    .map(
      ([v, l]) =>
        `<button type="button" data-status="${v}" aria-pressed="${v === matchStatus}">${l}</button>`,
    )
    .join("");
  $$("[data-status]").forEach(
    (b) =>
      (b.onclick = async () => {
        matchStatus = b.dataset.status;
        $$("[data-status]").forEach((x) =>
          x.setAttribute("aria-pressed", x === b),
        );
        await matches();
      }),
  );
  let searchTimer;
  $("#match-search").oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(
      () => matches().catch((e) => UI.toast(e.message)),
      200,
    );
  };
  async function rankings() {
    const panel = $("#panel-elo");
    let tables = $("#ranking-tables");
    if (!tables) {
      tables = document.createElement("div");
      tables.id = "ranking-tables";
      panel.querySelector(".table-wrap").replaceWith(tables);
    }
    const doublesTables = $("#panel-doubles .ranking-tables");
    const markup = (format) => `<section class="ranking-format-table" data-format="${format}"><div class="table-wrap"><table class="game-ranking-table"><thead><tr><th>#</th><th>Player</th><th>Elo</th><th>Peak</th><th title="${g.kind === "fc" ? "Wins–draws–losses" : g.kind === "madden" ? "Wins–losses–ties" : "Wins–losses"}">Record</th></tr></thead><tbody${format === "singles" ? ' id="elo-body"' : ""}></tbody></table></div></section>`;
    tables.innerHTML = markup("singles");
    doublesTables.innerHTML = hasDoubles ? markup("doubles") : "";
    const loaders = formats.map((format) => {
      const section = (format === "singles" ? tables : doublesTables).querySelector(`[data-format="${format}"]`);
      let request = 0;
      const load = async (offset = 0) => {
        const current = ++request;
        const result = await APP.api(`games/${APP.slug}/rankings?format=${format}&offset=${offset}&${rankingsParams()}`);
        if (current !== request || !section.isConnected) return;
        $("tbody", section).innerHTML = result.rows.map((p) =>
          `<tr class="game-ranking-row"><td data-label="Rank">${p.rank}</td><td>${UI.playerLink(p)}</td><td class="num" data-label="Elo">${UI.elo(p)}</td><td data-label="Peak">${UI.peak(p)}</td><td data-label="Record">${g.kind === "madden" ? `${p.w || 0}-${p.l || 0}${p.d ? `-${p.d}` : ""}` : `${p.w || 0}-${g.kind === "fc" ? `${p.d || 0}-` : ""}${p.l || 0}`}</td></tr>`
        ).join("") || '<tr><td colspan="5">No ratings match the filters.</td></tr>';
        UI.pager(section, result, (page) => load(page).catch((e) => UI.toast(e.message)));
      };
      return load;
    });
    const loadRankings = () => Promise.all(loaders.map((load) => load()));
    rankingsFilters.onchange = () => loadRankings().catch((e) => UI.toast(e.message));
    await loadRankings();
    const comps = await APP.api(`competitions?game=${APP.slug}&limit=100`);
    const leagues = comps.rows.filter((c) =>
      ["league", "groups"].includes(c.kind),
    );
    let chooser = $("#league-selector");
    if (!chooser) {
      chooser = document.createElement("select");
      chooser.className = "select";
      chooser.id = "league-selector";
      chooser.setAttribute("aria-label", "Competition table");
      $("#panel-league .panel-head").after(chooser);
    }
    chooser.innerHTML =
      '<option value="">Choose a competition…</option>' +
      leagues
        .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)
        .join("");
    text("#league-title", "Competition standings");
    text("#league-sub", "Accepted results only");
    text("#league-matchday", "");
    let leagueRequest = 0;
    const load = async () => {
      const current = ++leagueRequest;
      let out = $("#live-league-table");
      if (!out) {
        out = document.createElement("div");
        out.id = "live-league-table";
        $("#panel-league .table-wrap").replaceWith(out);
      }
      if (!chooser.value) {
        out.innerHTML = UI.empty("Choose a league or group competition.");
        return;
      }
      const [detail, projection] = await Promise.all([
        APP.api("competitions/" + chooser.value),
        APP.api(`competitions/${chooser.value}/projection`),
      ]);
      if (current !== leagueRequest) return;
      const c = { ...detail, projection };
      if (c.settings.conferenceLayout && c.standings[""]?.length) {
        const { conferenceStandings, conferenceViews } = await import("./standings-scopes.js");
        if (current !== leagueRequest) return;
        const overall = c.standings[""];
        const scopes = conferenceStandings(c.settings.conferenceLayout, overall, c.fixtures);
        const tables = document.createElement("div");
        out.replaceChildren(tables);
        UI.standingsScopePicker(out, conferenceViews(overall, scopes), "conferences", (sections) => {
          tables.innerHTML = sections.map(({ label, rows }) =>
            `<h3 class="panel-body">${esc(label)}</h3>${UI.standingsTable(c, rows)}`,
          ).join("");
        });
        return;
      }
      out.innerHTML =
        Object.entries(c.standings)
          .map(
            ([pool, rows]) =>
              `<h3 class="panel-body">${pool ? "Group " + esc(pool) : esc(c.name)}</h3>` +
              UI.standingsTable(c, rows),
          )
          .join("") || UI.empty("Generate the draw to create standings.");
    };
    chooser.onchange = () => load().catch((e) => UI.toast(e.message));
    await load();
  }
  async function competitions(offset = 0) {
    const result = await APP.api(
      `competitions?game=${APP.slug}&offset=${offset}`,
    );
    $("#competition-grid").innerHTML =
      result.rows
        .map((c) => {
          const kind = { league: "League", knockout: "Knockout", groups: "Groups & knockout" }[c.kind];
          const state = { registration: "Registration open", closed: "Registration closed", active: "In progress", completed: "Complete" }[c.state];
          const title = `<h2>${esc(c.name)}</h2>`;
          const format = c.format === "doubles" ? "Doubles" : "Singles";
          const progress = c.fixture_count
            ? ` · ${c.played} of ${UI.count(c.fixture_count, "fixture")} complete`
            : "";
          return `<a class="competition-list-item" href="${APP.url("competition", { id: c.id })}"><div class="competition-list-copy">${title}<p>${esc(kind || c.kind)} · ${format} · ${esc(state || c.state)}</p><p>${UI.count(c.entry_count, "entry", "entries")}${progress}</p></div>${c.trophy ? `<img class="competition-list-trophy" src="${esc(c.trophy)}" alt="" loading="lazy">` : ""}<span class="competition-list-arrow" aria-hidden="true">${UI.icon("arrow", 20)}</span></a>`;
        })
        .join("") || UI.empty("No competitions yet. Create the first one.");
    UI.pager($("[data-view-panel=competitions]"), result, competitions);
  }
  APP.refreshCompetitions = competitions;
  async function players(offset = 0) {
    const result = await APP.api(
      `players?game=${APP.slug}&offset=${offset}&q=${encodeURIComponent($("#player-search").value)}`,
    );
    const table = $("#players-body").closest("table");
    $("thead", table).innerHTML =
      "<tr><th>Player</th><th>Handle</th><th>Singles Elo</th><th>Profile</th></tr>";
    $("#players-body").innerHTML = result.rows
      .map(
        (p) =>
          `<tr><td>${UI.playerLink(p)}</td><td>${esc(p.handle ? "@" + p.handle : "Fill-in")}</td><td>${p.ratings.some((r) => r.game === APP.slug && r.format === "singles") ? UI.elo(p.ratings.find((r) => r.game === APP.slug && r.format === "singles")) : "Unrated"}</td><td><a class="panel-link" href="player.html?player=${p.id}">View</a></td></tr>`,
      )
      .join("");
    UI.pager($("[data-view-panel=players]"), result, players);
  }
  $("#player-search").oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(
      () => players().catch((e) => UI.toast(e.message)),
      200,
    );
  };
  function reviewAction(action, allowed, endpoint, message) {
    const control = $(`[data-action=${action}]`);
    let running = false;
    let total = 0;
    const update = () => (control.disabled = !allowed || running || !total);
    control.hidden = !allowed;
    control.onclick = async () => {
      running = true;
      update();
      try {
        const result = await APP.api(`games/${APP.slug}/${endpoint}`, {});
        UI.toast(message(result));
        await review();
      } catch (error) {
        UI.toast(error.message);
      } finally {
        running = false;
        update();
      }
    };
    return (count) => {
      total = count;
      update();
    };
  }
  const updateAcceptAll = reviewAction(
    "accept-all-matches",
    APP.admin() && APP.me.approved,
    "accept-matches",
    (result) => `${UI.count(result.accepted, "match", "matches")} accepted.`,
  );
  const updateCheckAllElo = reviewAction(
    "check-all-elo",
    APP.admin(),
    "elo-checkoff",
    (result) => `${result.checked} Elo checkoffs completed.`,
  );
  async function review(offset = 0) {
    const [pending, elo] = await Promise.all([
      APP.api(`matches?game=${APP.slug}&status=submitted&offset=${offset}`),
      APP.api(`matches?game=${APP.slug}&status=elo&offset=${offset}`),
    ]);
    text(
      "#review-count",
      `${UI.count(pending.total, "result")} · ${elo.total} Elo`,
    );
    for (const [id, result, title] of [
      ["#review-body", pending, "Pending result acceptance"],
      ["#locked-body", elo, "Accepted · awaiting Elo"],
    ]) {
      const b = $(id);
      $("thead", b.closest("table")).innerHTML =
        "<tr><th>Submitted</th><th>Match</th><th>Competition</th><th>Elo</th><th>Status</th></tr>";
      b.innerHTML = matchRows(result.rows, { showElo: true });
      UI.matchTable(b.closest("table"));
      $(".panel-head h2", b.closest(".panel")).textContent = title;
      UI.pager(b.closest(".panel"), result, review);
    }
    updateAcceptAll(pending.total);
    updateCheckAllElo(elo.total);
    bindMatches();
  }
  async function show(name, push = true) {
    view = valid.includes(name) ? name : "overview";
    $$("[data-view-panel]").forEach(
      (p) => (p.hidden = p.dataset.viewPanel !== view),
    );
    $$("[data-view]").forEach((a) =>
      a.setAttribute(
        "aria-current",
        a.dataset.view === view ? "page" : "false",
      ),
    );
    if (push) {
      const u = new URL(location.href);
      u.searchParams.set("view", view);
      history.pushState({}, "", u);
    }
    UI.navigation?.(view);
    UI.gameIdentity?.(view);
    document.title = `${g.name} · ${view} · mimELo`;
    const fn = { overview, matches, rankings, competitions, players, review }[
      view
    ];
    if (fn) await fn();
    UI.icons();
  }
  $$("[data-view]").forEach(
    (a) =>
      (a.onclick = (e) => {
        e.preventDefault();
        show(a.dataset.view).catch((e) => UI.toast(e.message));
      }),
  );
  window.addEventListener("popstate", () => {
    const params = new URLSearchParams(location.search);
    matchDay.value = params.get("day") || "";
    show(params.get("view") || "overview", false).catch((e) => UI.toast(e.message));
  });
  window.addEventListener("records-changed", () =>
    show(view, false).catch((e) => UI.toast(e.message)),
  );
  await setupRecord();
  await show(view, false);
  if (APP.params.get("match")) await UI.matchDialog(APP.params.get("match"));
  async function setupRecord() {
    const gameScores = new Map();
    const form = $("#record-form");
    if (!APP.me) {
      $(".record-layout").innerHTML =
        `<div class="panel panel-body"><h2>Log in to record a result</h2><p>Results can be submitted by participants and relevant admins.</p><a class="btn btn-primary" href="login.html?next=${encodeURIComponent(APP.url("game", { view: "record" }))}">Log in</a></div>`;
      return;
    }
    if (!APP.me.approved) {
      $(".record-layout").innerHTML =
        '<div class="panel panel-body"><h2>Account approval required</h2><p>A site admin must approve your account before you can record results or view profile pictures.</p></div>';
      return;
    }
    let fixed = null,
      editing = null,
      savedSides = null,
      smashRecorder = null,
      recordFormat = "singles";
    if (APP.params.get("edit")) {
      editing = await APP.api("matches/" + APP.params.get("edit"));
      if (!editing.permissions.edit)
        throw new Error("This result cannot be edited.");
      recordFormat = editing.format;
      savedSides = [0, 1].map((s) =>
        editing.participants.filter((p) => p.side === s).map((p) => p.id),
      );
      if (g.kind === "smash" && editing.score.fighterPlayers) {
        const order = editing.score.fighterPlayers;
        for (const game of editing.score.games)
          game.fighters = savedSides
            .flat()
            .map((id) => game.fighters[order.indexOf(id)]);
        editing.score.fighterPlayers = savedSides.flat();
      }
      editing.participants.forEach((p) => APP.players.set(p.id, p));
      if (editing.fixture_id) {
        const c = await APP.api("competitions/" + editing.competition_id);
        fixed = { c, f: c.fixtures.find((f) => f.id === editing.fixture_id) };
      }
    }
    if (APP.params.get("fixture")) {
      const c = await APP.api("competitions/" + APP.params.get("competition")),
        f = c.fixtures.find((f) => f.id === Number(APP.params.get("fixture")));
      if (!f || f.status !== "ready")
        throw new Error("This fixture is not ready.");
      const preview = await APP.api(`fixtures/${f.id}/preview`);
      if (!preview.permissions.record) throw new Error("This fixture is unavailable for recording.");
      fixed = { c, f };
      recordFormat = c.format;
      savedSides = [f.a, f.b].map((id) => {
        const saved = f.priorLineups?.filter((p) => p.entry_id === id);
        return (
          saved?.length ? saved : c.entries.find((e) => e.id === id).players
        ).map((p) => {
          APP.players.set(p.id, p);
          return p.id;
        });
      });
    }
    text("#record-title", editing ? "Correct result" : "Record a result");
    const setsGame = !APP.kinds.isTeamKind(g.kind);
    const madden = g.kind === "madden";
    const aggregate =
      !setsGame && !!(fixed?.f?.aggregate || editing?.score.legScores);
    let footballScore;
    const teamSetters = [];
    let openingTeams = false;
    const countryCodes = new Map();
    if (!setsGame) {
      try {
        const response = await fetch("catalogs/countries.json");
        if (response.ok)
          for (const country of await response.json())
            countryCodes.set(country.name.toLowerCase(), country.code.toLowerCase());
      } catch { /* Teams remain selectable without flag backgrounds. */ }
    }
    const teamFlag = (team) => {
      if (!team) return "";
      if (/rest\s+of\s+(the\s+)?world/i.test(`${team.league || ""} ${team.nation}`))
        return "assets/flags/rest-of-world.svg";
      if (/international|national teams?/i.test(`${team.league || ""} ${team.nation}`))
        return "assets/flags/international.svg";
      const nation = (team.nation || "").trim().toLowerCase();
      const code = ({ england: "england", scotland: "scotland", "united states": "us", "south korea": "kr" })[nation] || countryCodes.get(nation);
      return code ? `assets/flags/${code}.svg` : "";
    };
    const teamFlagStyle = (team) => {
      const flag = teamFlag(team);
      return flag ? `url("${new URL(flag, document.baseURI).href}")` : "none";
    };
    const paintTeam = (button, team) => {
      const mark = $(".team-picker-mark", button);
      mark.innerHTML = team ? UI.catalogVisual(team) : "—";
      button.style.setProperty("--team-flag", teamFlagStyle(team));
    };
    const pickleball =
      g.kind === "pickleball" ? await import("./pickleball.js") : null;
    if (!setsGame) {
      const summary = $(".summary-match");
      $$(".summary-club,.summary-score", summary).forEach((el) => el.remove());
      $(".form-section-title", summary).insertAdjacentHTML(
        "afterend",
        '<div id="record-fc-score"></div>',
      );
    }
    const config = () =>
      fixed
        ? {
            ...fixed.c.settings,
            bestOf: fixed.f.bestOf ?? fixed.c.settings.bestOf,
          }
        : {
            bestOf: Number(
              $("#field-bestOf")?.value || editing?.score.bestOf || 3,
            ),
            target: Number(
              $("#field-target")?.value || editing?.score.target || 11,
            ),
            matchTiebreak: $("#field-matchTiebreak")?.checked || false,
          };
    if (setsGame) {
      form.className =
        g.kind === "tennis"
          ? "tennis-form"
          : ["tt", "pickleball"].includes(g.kind)
            ? "tt-record-form"
            : "smash-form";
      form.innerHTML = `<div class="form-section"><div class="form-section-title">Match details</div>${select(
        "Format",
        "record-format",
        g.kind === "tt"
          ? [["singles", "Singles"]]
          : [
              ["singles", "Singles"],
              ["doubles", "Doubles"],
            ],
        recordFormat,
      )}<div class="form-grid" id="record-players"></div><div class="form-grid" id="record-config"></div><div class="live-score-grid" id="record-games"></div></div><div class="field"><label for="r-note">Note (optional)</label><textarea class="textarea" id="r-note"></textarea></div><label class="check"><input type="checkbox" id="r-elo" checked><span>Counts for Elo</span></label><div class="form-actions"><button class="btn btn-primary" type="submit">${editing ? "Save correction" : "Submit result"}</button></div><p class="hint" id="record-error" role="alert"></p>`;
      if (pickleball)
        $("#record-games").insertAdjacentHTML(
          "beforebegin",
          '<p class="hint pickleball-score-key">Scores · Side 1 – Side 2</p>',
        );
      if (["tt", "tennis", "pickleball"].includes(g.kind)) {
        $("#r-note")
          .closest(".field")
          .insertAdjacentHTML(
            "beforebegin",
            field("Umpire (optional)", "umpire", editing?.score.umpire || "") +
              (["tt", "pickleball"].includes(g.kind)
                ? field(
                    "Score adjustment reason (optional)",
                    "score-adjustment",
                    editing?.score.scoreAdjustment || "",
                  ) +
                  '<p class="hint">Use for an adjusted score, such as a points penalty.</p>'
                : ""),
          );
      }
      if (g.kind === "tennis") {
        const surfaces = ["Hardcourt", "Clay", "Grass"].map((name) => [name, name]);
        if (editing && !editing.score.surface) surfaces.unshift(["", "Unspecified"]);
        $("#field-umpire").closest(".field").insertAdjacentHTML(
          "beforebegin",
          select("Court surface", "surface", surfaces, editing ? editing.score.surface || "" : "Hardcourt"),
        );
      }
      if (fixed || editing) $("#field-record-format").disabled = true;
      if (g.kind === "smash") {
        const { createSmashRecorder } = await import("./smash-record.js");
        smashRecorder = createSmashRecorder(form, {
          catalog: APP.smashCatalog,
          format: () => recordFormat,
          initial: editing?.score.games || [],
        });
      }
      async function renderPlayers() {
        const count = recordFormat === "doubles" ? 2 : 1;
        $("#record-players").innerHTML = [0, 1]
          .map((side) =>
            Array.from({ length: count }, (_, i) =>
              select(
                `Side ${side + 1} · player ${i + 1}`,
                `p${side}${i}`,
                [],
                null,
              ),
            ).join(""),
          )
          .join("");
        for (let side = 0; side < 2; side++)
          for (let i = 0; i < count; i++) {
            const el = $(`#field-p${side}${i}`);
            await UI.picker(el, {
              value:
                savedSides?.[side][i] ||
                (side === 0 && i === 0 ? APP.me.player_id : null),
            });
            if (savedSides) el.disabled = true;
          }
        renderConfig();
      }
      function renderConfig() {
        const opts =
            g.kind === "tt"
              ? [1, 3, 5, 7]
              : g.kind === "tennis" && recordFormat === "doubles"
                ? [1, 3]
                : [1, 3, 5],
          s = fixed?.c.settings || editing?.score || {};
        $("#record-config").innerHTML =
          select(
            "Best of",
            "bestOf",
            opts.map((n) => [
              n,
              UI.count(n, g.kind === "tennis" ? "set" : "game"),
            ]),
            fixed?.f.bestOf ?? s.bestOf ?? 3,
          ) +
          (["tt", "pickleball"].includes(g.kind)
            ? select(
                "Points per game",
                "target",
                [[11, 11], ...(pickleball ? [[15, 15]] : []), [21, 21]],
                s.target || 11,
              )
            : "") +
          (g.kind === "tennis" && recordFormat === "doubles"
            ? `<label class="check"><input id="field-matchTiebreak" type="checkbox" ${s.matchTiebreak ? "checked" : ""}>Deciding match tiebreak to 10</label>`
            : "") +
          (pickleball ? pickleball.scoringHelp : "");
        if (fixed)
          $$("input,select", $("#record-config")).forEach(
            (e) => (e.disabled = true),
          );
        if (pickleball)
          pickleball.bindScoring(
            $("#field-bestOf"),
            $("#field-target"),
            renderGames,
          );
        else $("#field-bestOf").onchange = renderGames;
        renderGames();
      }
      function renderGames() {
        const s = config();
        if (smashRecorder) {
          smashRecorder.renderGames(s.bestOf);
          return;
        }
        $$("#record-games [data-game-row]").forEach((row) => {
          const index = Number(row.dataset.gameRow);
          gameScores.set(index, {
            a: $("#field-score" + index + "a").value,
            b: $("#field-score" + index + "b").value,
            tb: [
              $("#field-tb" + index + "a")?.value || "",
              $("#field-tb" + index + "b")?.value || "",
            ],
          });
        });
        $("#record-games").classList.toggle(
          "pickleball-scoreline",
          !!pickleball,
        );
        $("#record-games").innerHTML = Array.from(
          { length: s.bestOf },
          (_, i) => {
            const prev = gameScores.get(i) || editing?.score.games?.[i] || {};
            if (pickleball)
              return `<section class="live-game-row pickleball-record-game" data-game-row="${i}" aria-labelledby="pickleball-game-${i}"><h4 id="pickleball-game-${i}">Game ${i + 1}</h4>${field(`Game ${i + 1} · Side 1 score`, `score${i}a`, prev.a ?? "", "number", 'min="0" max="200" inputmode="numeric"')}<span class="pickleball-score-separator" aria-hidden="true">–</span>${field(`Game ${i + 1} · Side 2 score`, `score${i}b`, prev.b ?? "", "number", 'min="0" max="200" inputmode="numeric"')}</section>`;
            return `<section class="live-game-row" data-game-row="${i}"><h4>${g.kind === "tennis" ? "Set" : "Game"} ${i + 1}</h4>${field("Side 1 score", `score${i}a`, prev.a ?? "", "number", 'min="0" max="200" inputmode="numeric"')}${field("Side 2 score", `score${i}b`, prev.b ?? "", "number", 'min="0" max="200" inputmode="numeric"')}${g.kind === "tennis" ? field("Tiebreak points · side 1", `tb${i}a`, prev.tb?.[0] ?? "", "number", 'min="0" inputmode="numeric"') + field("Tiebreak points · side 2", `tb${i}b`, prev.tb?.[1] ?? "", "number", 'min="0" inputmode="numeric"') : ""}</section>`;
          },
        ).join("");
        form.dispatchEvent(new Event("input"));
      }
      $("#field-record-format").onchange = async (e) => {
        recordFormat = e.target.value;
        await renderPlayers();
      };
      await renderPlayers();
    } else {
      $$(".demo-note", form).forEach((e) => e.remove());
      $("#r-comp").innerHTML =
        `<option>${esc(fixed?.c.name || "Friendly")}</option>`;
      $("#r-comp").disabled = true;
      if (aggregate) {
        text('label[for="r-s1"]', "Leg 1 · Player one goals");
        text('label[for="r-s2"]', "Leg 1 · Player two goals");
        $("#r-s1")
          .closest(".form-grid")
          .insertAdjacentHTML(
            "afterend",
            `<div class="form-grid">${[1, 2].map((side) => field(`Leg 2 · Player ${side === 1 ? "one" : "two"} goals`, `leg2-${side}`, "", "number", 'min="0" max="99" required')).join("")}</div>`,
          );
        $("#field-leg2-1").value = editing?.score.legScores?.[1]?.a ?? "";
        $("#field-leg2-2").value = editing?.score.legScores?.[1]?.b ?? "";
      }
      $("#r-s1").value = aggregate
        ? (editing?.score.legScores?.[0]?.a ?? "")
        : (editing?.score.a ?? 0);
      $("#r-s2").value = aggregate
        ? (editing?.score.legScores?.[0]?.b ?? "")
        : (editing?.score.b ?? 0);
      $("#r-aet").checked = !!(madden ? editing?.score.ot : editing?.score.aet);
      if (madden) {
        // Madden records a final score and overtime; no shootouts or cards.
        text("#r-aet + .check-copy b", "Went to overtime");
        $("#r-pens").closest("label").remove();
        $("#pens-fields").remove();
        const cards = $("#r-red1").closest(".form-grid");
        cards.previousElementSibling.remove();
        cards.remove();
        for (const id of ["#r-s1", "#r-s2"]) $(id).max = "199";
      }
      footballScore = madden
        ? () => {
            const a = $("#r-s1").valueAsNumber,
              b = $("#r-s2").valueAsNumber;
            return {
              a,
              b,
              complete: [a, b].every((points) => Number.isInteger(points) && points >= 0 && points <= 199),
              teamA: Number($("#r-club1").value),
              teamB: Number($("#r-club2").value),
              ot: $("#r-aet").checked,
            };
          }
        : null;
      if (!madden) $("#r-pens").checked = !!editing?.score.pens;
      if (!madden) {
        $("#r-pen1").value = editing?.score.pens?.[0] ?? 0;
        $("#r-pen2").value = editing?.score.pens?.[1] ?? 0;
        $("#r-red1").value = editing?.score.redCards?.[0] ?? 0;
        $("#r-red2").value = editing?.score.redCards?.[1] ?? 0;
      }
      const aggregateTie = aggregate ? document.createElement("p") : null;
      if (aggregateTie) {
        aggregateTie.className = "hint";
        aggregateTie.textContent =
          "The aggregate is tied. Include any extra-time goals in leg 2. If it is still tied, record the shootout.";
        aggregateTie.hidden = true;
        $("#r-pens").closest("label").before(aggregateTie);
      }
      footballScore ||= () => {
        const scorePair = (a, b) => [$(a).valueAsNumber, $(b).valueAsNumber];
        const first = scorePair("#r-s1", "#r-s2");
        const second = aggregate
          ? scorePair("#field-leg2-1", "#field-leg2-2")
          : [0, 0];
        const [a, b] = first.map((goals, i) => goals + second[i]);
        const complete = [...first, ...second].every(
          (goals) => Number.isInteger(goals) && goals >= 0 && goals <= 99,
        );
        const eligible = complete && a === b;
        if (aggregateTie) aggregateTie.hidden = !eligible;
        const pensToggle = $("#r-pens");
        pensToggle.closest("label").hidden = !eligible;
        pensToggle.disabled = !eligible;
        if (!eligible) pensToggle.checked = false;
        const penalties = pensToggle.checked;
        $("#pens-fields").hidden = !penalties;
        $("#r-aet").closest("label").hidden = penalties;
        return {
          a,
          b,
          complete,
          teamA: Number($("#r-club1").value),
          teamB: Number($("#r-club2").value),
          redCards: scorePair("#r-red1", "#r-red2"),
          aet: !penalties && $("#r-aet").checked,
          ...(aggregate && {
            legScores: [first, second].map(([a, b]) => ({ a, b })),
          }),
          ...(penalties && { pens: scorePair("#r-pen1", "#r-pen2") }),
        };
      };
      $("#r-comp")
        .closest(".field")
        .insertAdjacentHTML(
          "afterend",
          select(
            "Format",
            "record-format",
            [
              ["singles", "Singles (1v1)"],
              ["doubles", "Doubles (2v2)"],
            ],
            recordFormat,
          ),
        );
      const formatField = $("#field-record-format");
      if (fixed || editing) formatField.disabled = true;
      const partnerFields = [1, 2].map((n) => {
        const wrap = document.createElement("div");
        wrap.className = "fc-partner";
        wrap.innerHTML = `<label for="r-p${n}b">Partner</label><select class="select" id="r-p${n}b"></select>`;
        $("#r-p" + n).closest(".field").append(wrap);
        return wrap;
      });
      const labelFc = () => {
        const doubles = recordFormat === "doubles";
        partnerFields.forEach((wrap) => (wrap.hidden = !doubles));
        [1, 2].forEach((n) => {
          const word = n === 1 ? "one" : "two";
          text(
            `label[for="r-p${n}-search"],label[for="r-p${n}"]`,
            doubles ? `Side ${word} · player 1` : `Player ${word}`,
          );
          if (!aggregate)
            text(
              `label[for="r-s${n}"]`,
              doubles ? `Side ${word} score` : `Player ${word} score`,
            );
        });
      };
      for (let side = 0; side < 2; side++) {
        const partner = $(`#r-p${side + 1}b`);
        await UI.picker(partner, { value: savedSides?.[side][1] || null });
        if (savedSides) partner.disabled = true;
      }
      labelFc();
      formatField.onchange = (e) => {
        recordFormat = e.target.value;
        labelFc();
        preview();
      };
      for (let side = 0; side < 2; side++) {
        const el = $("#r-p" + (side + 1));
        await UI.picker(el, {
          value:
            savedSides?.[side][0] || (side === 0 ? APP.me.player_id : null),
        });
        if (savedSides) el.disabled = true;
        const selected = editing?.score[side === 0 ? "teamA" : "teamB"];
        if (selected)
          APP.teams.set(
            selected,
            await APP.api(`teams/${APP.slug}/${selected}`),
          );
        $("#r-club" + (side + 1)).value = selected || "";
        text(
          "#team-btn" + (side + 1) + "-name",
          APP.teams.get(selected)?.name || "Choose team",
        );
        text("#team-btn" + (side + 1) + "-meta", "Overall required for Elo");
        const setTeam = (t) => {
          if (t) APP.teams.set(t.id, t);
          $("#r-club" + (side + 1)).value = t?.id || "";
          text("#team-btn" + (side + 1) + "-name", t?.name || "Choose team");
          text(
            "#team-btn" + (side + 1) + "-meta",
            t
              ? `${madden ? APP.kinds.categoryLabel(t.gender) : t.league} · ${t.overall ?? "Missing"} overall`
              : "Overall required for Elo",
          );
          paintTeam($("#team-btn" + (side + 1)), t);
        };
        const lastTeam = async () =>
          el.value
            ? APP.api(`players/${el.value}/last-team?game=${APP.slug}`)
            : null;
        setTeam(selected ? APP.teams.get(selected) : await lastTeam());
        let teamRequest = 0;
        teamSetters.push((team) => {
          teamRequest++;
          setTeam(team);
        });
        el.onchange = async () => {
          const request = ++teamRequest;
          try {
            const team = await lastTeam();
            if (request !== teamRequest) return;
            setTeam(team);
            preview();
          } catch (e) {
            UI.toast(e.message);
          }
        };
        $("#team-btn" + (side + 1)).onclick = () => teamPicker(side + 1);
      }
      form.insertAdjacentHTML(
        "beforeend",
        '<p class="hint" id="record-error" role="alert"></p>',
      );
    }
    $("#r-note").value = editing?.score.note || "";
    $("#r-elo").checked = editing ? !!editing.elo_enabled : true;
    text(
      "#sum-comp",
      fixed
        ? [
            fixed.c.name,
            fixed.f.label,
            aggregate
              ? "Two-leg aggregate"
              : setsGame
                ? `Best of ${config().bestOf}`
                : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "Friendly",
    );
    text("#sum-by", APP.me.name);
    text("#sum-elo-note", "Complete the score to estimate the rating change.");
    text(
      ".elo-projection-head span:last-child",
      !setsGame
        ? "Adaptive K · team overall included"
        : "Adaptive K · margin included",
    );
    $$(".summary-meta > div")
      .filter((e) => /Season/.test(e.textContent))
      .forEach((e) => e.remove());
    const timing = document.createElement("fieldset");
    timing.className = "record-timing";
    timing.innerHTML = `<legend>Match timing <span class="muted">Optional</span></legend><div class="form-grid"><div class="field"><label for="r-played-date">Date played</label><input class="input" type="date" id="r-played-date" aria-describedby="played-time-hint"></div><div class="field"><label for="r-start-time">Start time</label><input class="input" type="time" id="r-start-time" aria-describedby="played-time-hint"></div><div class="field"><label for="r-duration">Duration (minutes)</label><input class="input" type="number" id="r-duration" min="1" max="10080" step="1" placeholder="Optional"></div></div><p class="hint" id="played-time-hint">Enter both a date and start time, or leave both blank to use the submission date. Your local time (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}). Duration is optional.</p>`;
    form.querySelector(".form-actions").before(timing);
    const playedDate = $("#r-played-date"),
      startTime = $("#r-start-time");
    if (editing?.played_at) {
      const local = new Date(editing.played_at);
      const value = new Date(
        local.getTime() - local.getTimezoneOffset() * 60000,
      ).toISOString();
      playedDate.value = value.slice(0, 10);
      startTime.value = value.slice(11, 16);
    }
    if (editing?.duration_minutes)
      $("#r-duration").value = editing.duration_minutes;
    const initialPlayedDate = playedDate.value,
      initialStartTime = startTime.value;
    const sides = () =>
      [0, 1].map((s) =>
        Array.from({ length: recordFormat === "doubles" ? 2 : 1 }, (_, i) =>
          Number(
            $(
              setsGame
                ? `#field-p${s}${i}`
                : "#r-p" + (s + 1) + (i ? "b" : ""),
            ).value,
          ),
        ),
      );
    function read() {
      if (!!playedDate.value !== !!startTime.value)
        throw new Error(
          "Enter both the played date and start time, or leave both blank.",
        );
      let score;
      if (!setsGame) {
        const { complete, ...result } = footballScore();
        if (!complete)
          throw new Error(
            aggregate ? "Enter goals for both legs." : "Enter both scores.",
          );
        score = result;
      } else {
        const games = [];
        let blank = false;
        for (const row of $$("[data-game-row]")) {
          const i = Number(row.dataset.gameRow),
            a = $(`#field-score${i}a`).value,
            b = $(`#field-score${i}b`).value;
          if (a === "" && b === "") {
            blank = true;
            continue;
          }
          if (blank || a === "" || b === "")
            throw new Error(
              "Enter both scores in order, stopping when the match is won.",
            );
          const result = { a: Number(a), b: Number(b) };
          if (g.kind === "tennis") {
            const ta = $(`#field-tb${i}a`).value,
              tb = $(`#field-tb${i}b`).value;
            if (ta !== "" || tb !== "") {
              if (ta === "" || tb === "")
                throw new Error("Enter both tiebreak scores.");
              result.tb = [Number(ta), Number(tb)];
            }
          }
          if (g.kind === "smash") {
            Object.assign(result, smashRecorder.read(i));
          }
          games.push(result);
        }
        score = { ...config(), games };
      }
      if (g.kind === "tennis" && $("#field-surface").value)
        score.surface = $("#field-surface").value;
      score.note = $("#r-note").value;
      if (["tt", "tennis", "pickleball"].includes(g.kind)) {
        score.umpire = $("#field-umpire").value;
        if (["tt", "pickleball"].includes(g.kind))
          score.scoreAdjustment = $("#field-score-adjustment").value.trim();
      }
      return {
        played_at:
          editing &&
          playedDate.value === initialPlayedDate &&
          startTime.value === initialStartTime
            ? editing.played_at
            : playedDate.value
              ? new Date(`${playedDate.value}T${startTime.value}`).getTime()
              : null,
        duration_minutes: $("#r-duration").value
          ? Number($("#r-duration").value)
          : null,
        format: recordFormat,
        sides: savedSides || sides(),
        score,
        elo_enabled: $("#r-elo").checked,
        ...(fixed ? { fixture: fixed.f.id } : {}),
      };
    }
    let projectionTimer,
      projectionVersion = 0;
    async function project(version) {
      try {
        const body = read();
        if (body.sides.flat().some((x) => !x))
          throw new Error("Choose all participants.");
        if (editing) {
          if (aggregate || !setsGame) body.edit = editing.id;
          if (!aggregate) delete body.fixture;
        }
        const result = await APP.api(`games/${APP.slug}/preview`, body);
        if (version !== projectionVersion) return;
        if (result.pending) throw new Error(result.message);
        text("#sum-score", result.a + "–" + result.b);
        for (let side = 0; side < 2; side++) {
          text(
            "#sum-elo-name" + (side + 1),
            body.sides[side]
              .map((id) => APP.players.get(id)?.name || "Player")
              .join(" + "),
          );
          const delta = result.sides[side][0].delta;
          text(
            "#sum-elo-delta" + (side + 1),
            (delta >= 0 ? "+" : "") + UI.rating(delta),
          );
        }
        text(
          "#sum-elo-note",
          `Estimate · K ${UI.rating(result.k)} · ${result.weight}× weight. Admin checkoff applies Elo by played date, or entry date when omitted.`,
        );
      } catch (e) {
        if (version !== projectionVersion) return;
        text("#sum-elo-delta1", "—");
        text("#sum-elo-delta2", "—");
        text("#sum-elo-note", e.message);
      }
    }
    function preview() {
      clearTimeout(projectionTimer);
      const version = ++projectionVersion;
      projectionTimer = setTimeout(() => project(version), 350);
      const ss = savedSides || sides();
      for (let s = 0; s < 2; s++) {
        text(
          "#sum-name" + (s + 1) + ",#sum-elo-name" + (s + 1),
          ss[s]
            .map((id) => APP.players.get(id)?.name || "Choose player")
            .join(" + "),
        );
        const team = !setsGame
          ? APP.teams.get(Number($("#r-club" + (s + 1)).value))
          : null;
        text("#sum-club" + (s + 1), team?.code || String(s + 1));
        text(
          "#sum-team" + (s + 1),
          team?.name || (recordFormat === "doubles" ? "Doubles" : "Singles"),
        );
        text(
          "#sum-stars" + (s + 1),
          team ? ` · ${team.overall ?? "Missing"} overall` : "",
        );
      }
      const fcScore = footballScore?.();
      text("#sum-score", fcScore?.complete ? `${fcScore.a}–${fcScore.b}` : "—");
      if (!setsGame) {
        $("#record-fc-score").innerHTML = UI.score({
          participants: ss.flatMap((ids, side) =>
            ids.map((id) => ({
              side,
              name: APP.players.get(id)?.name || "Choose player",
              photo: APP.players.get(id)?.photo,
            })),
          ),
          teams: [1, 2].map((n) =>
            APP.teams.get(Number($("#r-club" + n).value)),
          ),
          score: fcScore.complete ? fcScore : {},
          a_score: fcScore.complete ? fcScore.a : "—",
          b_score: fcScore.complete ? fcScore.b : "—",
        });
      }
      text("#sum-elo", $("#r-elo").checked ? "Elo on" : "Elo off");
    }
    $$("input", form).forEach((e) => {
      e.defaultValue = e.value;
      e.defaultChecked = e.checked;
    });
    form.addEventListener("reset", () =>
      requestAnimationFrame(() => {
        preview();
      }),
    );
    form.addEventListener("input", preview);
    form.addEventListener("change", preview);
    preview();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const b = $("button[type=submit]", form);
      b.disabled = true;
      try {
        const body = read();
        if (body.sides.flat().some((x) => !x))
          throw new Error("Choose every participant.");
        const m = editing
          ? await APP.api(
              "matches/" + editing.id,
              { ...body, revision: editing.revision },
              "PATCH",
            )
          : await APP.api(`games/${APP.slug}/matches`, body);
        if (fixed?.c && fixed?.f) {
          const view = ["knockout", "semifinal", "final"].includes(
            fixed.f.stage,
          )
            ? "bracket"
            : "table";
          location.href = APP.url("competition", {
            id: fixed.c.id,
            view,
          });
          return;
        }
        location.href = APP.url("game", { view: "matches", match: m.id });
      } catch (x) {
        text("#record-error", x.message);
      } finally {
        b.disabled = false;
      }
    };
    async function teamPicker(side) {
      const dialog = $("#team-dialog");
      if (openingTeams || dialog.open) return;
      openingTeams = true;
      try {
        const [{ showTeamSelector }, catalog] = await Promise.all([
          import("./fc-team-selector.js"),
          APP.api(`teams/${APP.slug}/selection`),
        ]);
        const chosen = savedSides || sides();
        const pickerSides = [1, 2].map((number) => ({
          player: chosen[number - 1]
            .map((id) => APP.players.get(id)?.name)
            .filter(Boolean)
            .join(" + "),
          team: APP.teams.get(Number($("#r-club" + number).value)),
        }));
        showTeamSelector(dialog, {
          catalog, sides: pickerSides, focusSide: side - 1, flagFor: teamFlag, kind: g.kind,
          apply: (teams) => {
            teams.forEach((team, index) => teamSetters[index](team));
            preview();
          },
        });
      } catch (error) {
        UI.toast(error.message);
      } finally {
        openingTeams = false;
      }
    }
  }
});
