APP.run(async () => {
  const { $, $$, esc, text, button, field, select } = UI,
    id = Number(APP.params.get("id"));
  const {
    mountTiebreakEditor,
    mountColumnEditor,
    mountBestOfEditor,
    mountAggregateRounds,
    bestOfLengths,
    tiebreakLabels,
  } = await import("./competition-settings.js");
  const {
    renderBracket,
    fixtureScoreText,
    visibleBracketFixtures,
    sourceRef,
    seedBadge,
  } = await import("./competition-bracket.js");
  const fixtureScoreMarkup = (f, value) =>
    APP.game.kind === "fc" && f.score?.aet && !f.score?.pens && f.match_id && !f.forfeit
      ? esc(value).replace("–", '<span class="fc-score-separator">–<small class="fc-extra-time">a.e.t.</small></span>').replace(" a.e.t.", "")
      : APP.game.kind === "madden" && f.score?.ot && f.match_id && !f.forfeit
      ? esc(value).replace("–", '<span class="fc-score-separator">–<small class="fc-extra-time">OT</small></span>')
      : esc(value);
  const { isBracketFixture, bracketSeeds } = await import("./bracket-picks.js");
  const leagueDate = (timestamp) => new Intl.DateTimeFormat(undefined, {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric",
  }).format(timestamp);
  const { aggregateRounds } = await import("./aggregate-rounds.js");
  const { courtSheetMarkup, sessionSettings } = await import("./court-sheet.js");
  const { entrantName } = await import("./competition-entrants.js");
  const { bindFixtureScorePopover } =
    await import("./fixture-score-popover.js");
  const { watchFixtureNames } = await import("./fixture-names.js");
  const bracketStyles = document.createElement("link");
  bracketStyles.rel = "stylesheet";
  bracketStyles.href = "css/competition-bracket.css";
  await new Promise((resolve, reject) => {
    bracketStyles.onload = resolve;
    bracketStyles.onerror = () =>
      reject(new Error("Could not load the bracket styles."));
    document.head.append(bracketStyles);
  });
  let c,
    clearBracket,
    fixtureScorePreview,
    fixtureNames,
    initialView = true;
  const predictionTab = $("#ct-predictions");
  const predictionPanel = $("#prediction-content");
  let predictionVersion = 0;
  async function showPredictions() {
    if (!c || predictionTab.getAttribute("aria-selected") !== "true") return;
    if (predictionPanel.dataset.loaded) return;
    const version = ++predictionVersion;
    predictionPanel.dataset.loaded = "true";
    predictionPanel.innerHTML =
      '<p class="panel-body">Loading predictions…</p>';
    try {
      const [{ renderPredictions }, data] = await Promise.all([
        import("./competition-predictions.js"),
        APP.api(`competitions/${id}/predictions`),
      ]);
      if (version === predictionVersion)
        renderPredictions(predictionPanel, c, data, { APP, UI });
    } catch (error) {
      if (version !== predictionVersion) return;
      delete predictionPanel.dataset.loaded;
      predictionPanel.innerHTML = `<p class="panel-body" role="alert">${esc(error.message)}</p>`;
    }
  }
  const info = $("#comp-info");
  const infoButton = $("#comp-info-button");
  let hideInfoTimer;
  function positionInfo() {
    if (!info.matches(":popover-open")) return;
    const button = infoButton.getBoundingClientRect();
    info.style.left = Math.max(8, Math.min(button.left, document.documentElement.clientWidth - info.offsetWidth - 8)) + "px";
    info.style.top = (button.bottom + info.offsetHeight + 8 <= innerHeight
      ? button.bottom + 4 : Math.max(8, button.top - info.offsetHeight - 4)) + "px";
  }
  function showInfo() {
    clearTimeout(hideInfoTimer);
    info.showPopover();
    positionInfo();
  }
  function scheduleHide() {
    clearTimeout(hideInfoTimer);
    hideInfoTimer = setTimeout(() => {
      if (!infoButton.matches(":focus-visible, :hover") && !info.matches(":hover")) info.hidePopover();
    }, 150);
  }
  infoButton.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") showInfo();
  });
  infoButton.addEventListener("focus", () => {
    if (infoButton.matches(":focus-visible")) showInfo();
  });
  infoButton.addEventListener("blur", scheduleHide);
  infoButton.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") scheduleHide();
  });
  info.addEventListener("pointerleave", scheduleHide);
  info.addEventListener("toggle", positionInfo);
  window.addEventListener("resize", positionInfo);
  window.addEventListener("scroll", positionInfo, true);
  const competitionTabs = predictionTab.closest("[role=tablist]");
  competitionTabs.insertAdjacentHTML("afterend", select("Competition view", "competition-view", []));
  const sectionSelect = $("#field-competition-view");
  sectionSelect.closest(".field").classList.add("competition-section-select");
  const visibleTabs = () => $$("[role=tab]:not([hidden])", competitionTabs);
  sectionSelect.onchange = () => $("#ct-" + sectionSelect.value).click();
  const bracketPanel = $("#cp-bracket");
  const bracketAnchor = document.createComment("Bracket panel position");
  $("main").classList.add("competition-page");
  competitionTabs.insertAdjacentHTML(
    "afterbegin",
    '<button type="button" role="tab" id="ct-overview" aria-controls="cp-overview" aria-selected="false" tabindex="-1">Overview</button>',
  );
  $("#ct-fixtures").insertAdjacentHTML(
    "afterend",
    '<button type="button" role="tab" id="ct-playoffs" aria-controls="cp-playoffs" aria-selected="false" tabindex="-1" hidden>Playoffs</button>',
  );
  text("#ct-table", "Standings");
  $("#cp-table").insertAdjacentHTML(
    "beforebegin",
    '<div id="cp-overview" role="tabpanel" aria-labelledby="ct-overview" hidden><div class="competition-recap"></div><div class="competition-highlights"></div><div class="competition-overview-grid" data-overview-summary></div></div>',
  );
  bracketPanel.insertAdjacentHTML(
    "beforebegin",
    '<section class="panel" id="cp-playoffs" role="tabpanel" aria-labelledby="ct-playoffs" hidden><div class="panel-head"><h2>Playoff fixtures &amp; results</h2></div></section>',
  );
  bracketPanel.before(bracketAnchor);
  const overviewPanel = $("#cp-overview");
  const playoffsPanel = $("#cp-playoffs");
  const fixturesPanel = $("#cp-fixtures");
  const selectedSection = () =>
    $("[aria-selected=true]", competitionTabs).id.slice(3);
  function syncSection() {
    const section = selectedSection();
    sectionSelect.value = section;
    const overview = section === "overview";
    if (!overview) $$(".competition-highlights details[open]", overviewPanel).forEach((item) => { item.open = false; });
    if (overview && bracketPanel.parentElement !== overviewPanel)
      $("[data-overview-summary]", overviewPanel).after(bracketPanel);
    else if (!overview && bracketPanel.parentElement === overviewPanel)
      bracketAnchor.after(bracketPanel);
    bracketPanel.hidden =
      $("#ct-bracket").hidden || (!overview && section !== "bracket");
    if (overview) {
      bracketPanel.setAttribute("role", "region");
      bracketPanel.setAttribute("aria-labelledby", "bracket-heading");
    } else {
      bracketPanel.setAttribute("role", "tabpanel");
      bracketPanel.setAttribute("aria-labelledby", "ct-bracket");
    }
    const fixtureGroups = $("#fixture-groups");
    if (!fixtureGroups) return;
    const playoffs = section === "playoffs";
    const fixturePanel = playoffs ? playoffsPanel : fixturesPanel;
    if (fixtureGroups.parentElement !== fixturePanel)
      fixturePanel.append(fixtureGroups);
    const separatePlayoffs = !$("#ct-playoffs").hidden;
    for (const day of $$("[data-fixture-phase]", fixtureGroups)) {
      const isPlayoffDay = day.dataset.fixturePhase === "playoffs";
      day.hidden = separatePlayoffs && isPlayoffDay !== playoffs;
    }
    const empty = $("[data-fixtures-empty]", fixtureGroups);
    empty.hidden = !!$(".fixture-day:not([hidden])", fixtureGroups);
    empty.textContent = playoffs
      ? "Playoff fixtures appear after qualification."
      : "Fixtures appear after the draw.";
    return showPredictions();
  }
  UI.tabs(competitionTabs.parentElement);
  for (const event of ["click", "keydown"])
    competitionTabs.addEventListener(event, () => queueMicrotask(syncSection));
  overviewPanel.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-overview-view]");
    if (!trigger) return;
    const tab = $("#ct-" + trigger.dataset.overviewView);
    tab.click();
    (tab.getClientRects().length ? tab : sectionSelect).focus();
  });
  const name = (id) => entrantName(c.entries.find((entry) => entry.id === id));
  const userEntry = () =>
    c.entries.find((e) => e.players.some((p) => p.id === APP.me?.player_id));
  function renderHighlights() {
    const target = $(".competition-highlights", overviewPanel);
    const recaps = c.fixture_recaps ?? {};
    const fixtures = c.fixtures.filter((f) => recaps[f.match_id])
      .sort((a, b) => (b.played_at ?? b.submitted) - (a.played_at ?? a.submitted) || b.id - a.id);
    const fixtureSide = (fixture, entry) =>
      fixture.priorLineups?.filter((player) => player.entry_id === entry)
        .map((player) => player.name).join(" + ") || name(entry);
    if (!fixtures.length) {
      target.replaceChildren();
      return;
    }
    target.innerHTML = `<section class="panel" aria-labelledby="tournament-highlights-title">
      <div class="panel-head"><h2 id="tournament-highlights-title">Tournament highlights</h2></div>
      <div class="panel-body">${fixtures.map((f) =>
        `<details name="tournament-highlights" data-highlight-match="${f.match_id}"><summary><strong>(${esc(f.label)}): ${esc(fixtureSide(f, f.a))} vs ${esc(fixtureSide(f, f.b))}</strong></summary><div data-highlight-video></div></details>`,
      ).join("")}</div>
    </section>`;
    $$("details", target).forEach((item) => {
      item.ontoggle = () => {
        const destination = $("[data-highlight-video]", item);
        if (!item.open) destination.replaceChildren();
        else destination.innerHTML = UI.renderVideoRecap(recaps[item.dataset.highlightMatch], "", "Fixture highlight");
      };
    });
  }
  window.addEventListener("match-recap-changed", ({ detail: { matchId, videoId } }) => {
    if (!c?.fixtures.some((f) => f.match_id === matchId)) return;
    const recaps = c.fixture_recaps ??= {};
    if (videoId) recaps[matchId] = videoId;
    else delete recaps[matchId];
    renderHighlights();
  });
  function declareForfeit(f) {
    const racketLeague =
      ["league", "group", "tiebreak"].includes(f.stage) &&
      ["tt", "tennis", "pickleball"].includes(APP.game.kind);
    UI.formDialog(
      "Declare forfeit",
      select(
        "Advancing side",
        "winner",
        [
          ["", "Choose the winner"],
          [f.a, name(f.a)],
          [f.b, name(f.b)],
          ...(c.leagueCalendar && f.stage === "league" ? [["double", "Neither team · double forfeit"]] : []),
        ],
        "",
      ) +
        (racketLeague
          ? field(
              "Reported game scores (optional)",
              "games",
              "",
              "text",
              'placeholder="21–11, 21–11"',
            ) +
            field(
              "Fixture date and time (optional)",
              "played",
              "",
              "datetime-local",
            ) +
            field("Note (optional)", "note", "")
          : "") +
        "<p>No Elo is awarded for a forfeit.</p>",
      async (data) => {
        if (!data.get("winner")) throw new Error("Choose the advancing side.");
        if (data.get("winner") === "double") {
          await APP.api("fixtures/" + f.id + "/double-forfeit", {});
          await load();
          return;
        }
        const scores = String(data.get("games") || "").trim();
        const games = scores
          ? scores.split(",").map((part) => {
              const pieces = part.trim().match(/^(\d+)\s*[-–]\s*(\d+)$/);
              if (!pieces)
                throw new Error(
                  "Separate game scores with commas, for example 21–11, 21–11.",
                );
              return { a: Number(pieces[1]), b: Number(pieces[2]) };
            })
          : undefined;
        await APP.api("fixtures/" + f.id + "/forfeit", {
          winner: Number(data.get("winner")),
          ...(games ? { games } : {}),
          ...(data.get("note") ? { note: data.get("note") } : {}),
          ...(data.get("played")
            ? { played_at: new Date(data.get("played")).getTime() }
            : {}),
        });
        await load();
      },
    );
  }
  function bindMatches() {
    $$("[data-match]").forEach(
      (b) =>
        (b.onclick = () =>
          UI.matchDialog(b.dataset.match).catch((e) => UI.toast(e.message))),
    );
    $$("[data-fixture-preview]").forEach((button) => {
      button.onclick = () => UI.fixtureDialog(button.dataset.fixturePreview).catch((error) => UI.toast(error.message));
    });
  }
  async function editCompetitionDetails() {
    const d = UI.formDialog(
      "Tournament details",
      field("Tournament name", "name", c.name) +
        field("Description", "description", c.description || "") +
        field("Banner image", "banner", "", "file") +
        (c.banner
          ? '<label class="check"><input type="checkbox" name="removeBanner"> Remove current banner</label>'
          : "") +
        field("Trophy image", "trophy", "", "file") +
        (c.trophy
          ? '<label class="check"><input type="checkbox" name="removeTrophy"> Remove current trophy image</label>'
          : "") +
        '<p class="sub">Images are resized and converted to WebP on upload. Maximum upload size: 5 MB.</p>',
      async (data, dialog) => {
        await APP.api(
          "competitions/" + id,
          { name: data.get("name"), description: data.get("description") },
          "PATCH",
        );
        for (const kind of ["banner", "trophy"]) {
          const file = data.get(kind);
          if (!file?.size) {
            if (data.get("remove" + kind[0].toUpperCase() + kind.slice(1)))
              await APP.api(
                "competitions/" + id + "/media/" + kind,
                undefined,
                "DELETE",
              );
            continue;
          }
          const form = new FormData();
          form.set("file", file);
          await APP.api("competitions/" + id + "/media/" + kind, form);
        }
        await load();
      },
    );
    for (const control of d.querySelectorAll("input[type=file]"))
      control.accept = "image/*";
  }
  async function load() {
    const [details, projection] = await Promise.all([
      APP.api("competitions/" + id),
      APP.api(`competitions/${id}/projection`),
    ]);
    c = { ...details, projection };
    if (c.game !== APP.slug) {
      location.replace("competition.html?game=" + c.game + "&id=" + id);
      return;
    }
    document.title = c.name + " · " + APP.game.name + " · mimELo";
    text("[data-comp-name]", c.name);
    const banner = $("#comp-banner");
    banner.closest("figure").hidden = !c.banner;
    if (c.banner) {
      banner.src = c.banner;
      banner.alt = c.name + " banner";
    }
    text("#comp-description", c.description || "");
    $("#comp-description").hidden = !c.description;
    const organizers = $("#comp-organizers");
    organizers.innerHTML =
      (c.organizers || [])
        .map(
          (p) =>
            `<span class="organizer-line">${UI.avatar(p.name, "avatar-sm", p.photo)}<a href="player.html?player=${p.id}">${esc(p.name)}</a></span>`,
        )
        .join("") || "Organizer information unavailable.";
    const trophy = $("#comp-trophy");
    trophy.innerHTML = c.trophy
      ? `<h3>Trophy</h3><img class="competition-trophy" src="${esc(c.trophy)}" alt="Competition trophy">`
      : "";
    const editDetails = $("#edit-comp-details");
    editDetails.hidden = !c.canManage;
    editDetails.onclick = () => editCompetitionDetails();
    const editRecap = $("#edit-comp-recap");
    editRecap.hidden = !c.canManage || !APP.me?.approved;
    function showRecap() {
      $(".competition-recap", overviewPanel).innerHTML =
        UI.renderVideoRecap(c.recap_video_id, "Tournament recap", "Tournament recap");
      editRecap.textContent = c.recap_video_id ? "Edit tournament recap" : "Add tournament recap";
    }
    showRecap();
    renderHighlights();
    editRecap.onclick = () => UI.editVideoRecap({
      videoId: c.recap_video_id,
      path: `competitions/${id}/recap`,
      label: "tournament recap",
      onSave: (videoId) => {
        c.recap_video_id = videoId;
        showRecap();
      },
    });
    const editNotes = $("#edit-placement-notes");
    editNotes.hidden = !c.canManage || !APP.me?.approved || !c.entries.length;
    editNotes.onclick = () => {
      const stages = [];
      if (c.kind !== "knockout") stages.push(["standings", "Standings"]);
      if (c.kind !== "league" || c.settings.playoffs)
        stages.push(["knockout", c.kind === "league" ? "Playoffs" : "Knockout"]);
      const dialog = UI.formDialog(
        "Placement notes",
        select("Entrant", "note-entry", c.entries.map((entry) => [entry.id, name(entry.id)]), c.entries[0].id) +
          select("Stage", "note-stage", stages, stages[0][0]) +
          '<div class="field"><label for="placement-note">Public note</label><textarea class="input" id="placement-note" name="note" maxlength="500"></textarea><small class="hint">Clear the text and save to remove the note.</small></div>',
        async (data) => {
          await APP.api(`competitions/${id}/entries/${data.get("note-entry")}/note`, {
            stage: data.get("note-stage"), note: data.get("note"),
          }, "PATCH");
          await load();
        },
      );
      const entrant = $("#field-note-entry", dialog), stage = $("#field-note-stage", dialog);
      const updateNote = () => {
        $("#placement-note", dialog).value = c.entries.find((entry) => entry.id === Number(entrant.value)).placement_notes?.[stage.value] || "";
      };
      entrant.onchange = stage.onchange = updateNote;
      updateNote();
    };
    text(
      "[data-comp-kind]",
      { knockout: "Knockout", league: "League", groups: "Groups & knockout" }[
        c.kind
      ] || c.kind,
    );
    text(
      "[data-comp-format]",
      (c.format === "doubles" ? "Doubles" : "Singles") +
        (c.kind === "knockout"
          ? " · " + c.settings.elimination + " elimination"
          : ""),
    );
    $("[data-comp-status]").dataset.state = c.state;
    text(
      "[data-comp-status]",
      {
        registration: "Registration",
        closed: "Registration closed",
        active: "In progress",
        completed: "Complete",
      }[c.state] || c.state,
    );
    text(
      "[data-comp-blurb]",
      c.enrollment === "selected"
        ? "Organizer-selected entrants"
        : `Registration ${c.state === "registration" && c.deadline > Date.now() ? "open until" : "closed"} ${UI.date(c.deadline)}`,
    );
    const done = c.fixtures.filter((f) => f.status === "completed").length;
    text("[data-comp-played]", done);
    text(
      "[data-comp-progress-label]",
      `of ${UI.count(c.fixtures.filter((f) => !["cancelled", "bye"].includes(f.status)).length, "match", "matches")} completed`,
    );
    const leaders = c.kind === "league" ? c.standings?.[""] || [] : [];
    text("[data-comp-leader-label]", c.champion ? "Winner" : "Leader");
    $(".competition-leader").hidden = !c.champion && !leaders[0]?.played;
    text(
      "[data-comp-leader]",
      c.champion
        ? name(c.champion)
        : leaders[0]?.played && leaders[1]?.tiedWithPrevious
          ? "Tied"
          : leaders[0]?.played
            ? name(leaders[0].entry)
            : "Undecided",
    );
    text("[data-comp-players]", c.players);
    text(
      "[data-comp-played-stat]",
      c.fixtures.filter(
        (f) => f.status === "completed" && f.match_id && !f.forfeit,
      ).length,
    );
    const datedDays = new Set(
      c.fixtures
        .map((f) => f.played_at || f.scheduled)
        .filter(Boolean)
        .map((time) => new Date(time).toLocaleDateString()),
    );
    text(
      "[data-comp-matchdays]",
      datedDays.size || Math.max(0, ...c.fixtures.map((f) => f.round)),
    );
    if (c.kind !== "knockout" && datedDays.size)
      text("[data-comp-matchdays] + span", "Dated days");
    text("[data-comp-rounds]", c.settings.legs);
    if (c.kind === "league") text("[data-comp-rounds] + span", "Meetings");
    if (c.kind === "knockout") {
      text("[data-comp-matchdays] + span", "Rounds");
      $("[data-comp-rounds]").closest("li").hidden = true;
    }
    text("#crumb-game", APP.game.name);
    text("#table-heading", c.name + " standings");
    text(
      "#table-sub",
      c.settings.countNoContestForPct
        ? "A no contest counts as half a win for PCT only."
        : "Accepted results · organizer-selected tiebreak rules",
    );
    text("#table-chip", c.format);
    $("#ct-table").hidden = c.kind === "knockout";
    if (c.kind === "knockout") $("#cp-table").hidden = true;
    $("#ct-bracket").hidden = c.kind === "league" && !c.settings.playoffs;
    $("#ct-playoffs").hidden = c.kind === "knockout" || $("#ct-bracket").hidden;
    text(
      "#bracket-heading",
      c.kind === "league" ? "Playoff bracket" : "Knockout bracket",
    );
    predictionTab.hidden = !c.fixtures.some(isBracketFixture);
    sectionSelect.replaceChildren(...visibleTabs().map((tab) => new Option(tab.textContent, tab.id.slice(3))));
    const selectedDivision = $("#field-division-table")?.value || "all";
    const tableWrap = $("#comp-table-wrap");
    const legendMarkup = '<div data-standings-legend></div>';
    const updateStandingsLegend = () => {
      $("[data-standings-legend]", tableWrap).innerHTML = UI.standingsLegend(
        $$("tr[data-standing]", tableWrap).map((row) => row.dataset.standing),
      );
    };
    const standings = (rows) => UI.standingsTable(c, rows, [], { legend: false });
    let summaryTables = Object.entries(c.standings).map(([pool, rows]) => ({
      label: pool ? `Group ${pool}` : "Standings",
      rows,
    }));
    const standingsSection = ({ label, rows }) =>
      `<section class="standings-section"><h3>${esc(label)}</h3>${standings(rows)}</section>`;
    tableWrap.innerHTML = legendMarkup + (summaryTables.length
      ? `<div class="standings-grid">${summaryTables.map(standingsSection).join("")}</div>`
      : UI.empty(
          c.kind === "knockout"
            ? "This competition is decided by the bracket."
            : "Standings appear when the draw is generated.",
        ));
    if (c.settings.conferenceLayout && c.standings[""]?.length) {
      const { conferenceStandings, conferenceViews } = await import("./standings-scopes.js");
      const overall = c.standings[""];
      const scopes = conferenceStandings(c.settings.conferenceLayout, overall, c.fixtures);
      summaryTables = scopes.divisions;
      tableWrap.innerHTML = legendMarkup + '<div class="standings-grid"></div>';
      const scopeTables = $(".standings-grid", tableWrap);
      UI.standingsScopePicker(tableWrap, conferenceViews(overall, scopes), selectedDivision, (sections) => {
        scopeTables.innerHTML = sections.map(standingsSection).join("");
        updateStandingsLegend();
      });
    } else updateStandingsLegend();
    if (c.canManage && c.kind !== "knockout") {
      const wrap = $("#comp-table-wrap");
      wrap.insertAdjacentHTML(
        "afterbegin",
        button("Customize table", "table-settings"),
      );
      $('[data-action="table-settings"]', wrap).onclick = () => {
        const canRank =
          ["registration", "closed"].includes(c.state) ||
          (c.kind === "league" &&
            !c.settings.playoffs &&
            !c.settings.tieRounds?.length &&
            !Object.keys(c.qualifications || {}).length);
        let columns, ranking;
        const dialog = UI.formDialog(
          "Customize standings",
          "<div data-columns></div>" +
            (canRank
              ? '<div data-order></div><label class="check"><input type="checkbox" name="countNoContest" ' +
                (c.settings.countNoContestForPct ? "checked" : "") +
                ">Count a no contest as played and half a win for PCT only</label>"
              : ""),
          async (data) => {
            await APP.api(
              "competitions/" + id + "/table",
              {
                tableColumns: columns.read(),
                ...(ranking
                  ? {
                      tieBreaks: ranking.read(),
                      countNoContestForPct: data.has("countNoContest"),
                    }
                  : {}),
              },
              "PATCH",
            );
            await load();
          },
        );
        dialog.classList.add("standings-customize-dialog");
        columns = mountColumnEditor(
          $("[data-columns]", dialog),
          c,
          Object.values(c.standings)[0],
        );
        $("details", dialog).open = true;
        if (canRank)
          ranking = mountTiebreakEditor($("[data-order]", dialog), {
            kind: APP.game.kind,
            values: c.settings.tieBreaks,
            explicitOrder: Boolean(c.leagueCalendar),
          });
      };
    }
    let fixtureGroups = $("#fixture-groups");
    if (!fixtureGroups) {
      fixtureGroups = document.createElement("div");
      fixtureGroups.id = "fixture-groups";
      $("#fixtures-body").closest(".table-wrap").replaceWith(fixtureGroups);
    }
    fixtureScorePreview?.destroy();
    fixtureNames?.destroy();
    const groups = new Map();
    const isKnockout = isBracketFixture;
    const bracketFixtures = visibleBracketFixtures(
      c.fixtures.filter(isKnockout),
    );
    const seeds = bracketSeeds(c);
    const fixtureLabels = new Map(bracketFixtures.map((f) => [f.id, f.label]));
    const orderedFixtures = [
      ...c.fixtures.filter((f) => !isKnockout(f)),
      ...bracketFixtures,
    ]
      .filter((f) => !["bye", "cancelled", "unreleased"].includes(f.status))
      .sort((a, b) => {
        const first = a.played_at || a.scheduled;
        const second = b.played_at || b.scheduled;
        return first && second
          ? first - second
          : first
            ? -1
            : second
              ? 1
              : a.round - b.round || a.id - b.id;
      });
    const overviewFixtures = orderedFixtures.filter(
      (f) => $("#ct-playoffs").hidden || !isKnockout(f),
    );
    const upcoming = overviewFixtures
      .filter((f) => f.status === "ready")
      .slice(0, 3);
    const recent = overviewFixtures
      .filter((f) => f.status === "completed")
      .sort(
        (a, b) =>
          (b.played_at || b.scheduled || 0) -
            (a.played_at || a.scheduled || 0) || b.id - a.id,
      )
      .slice(0, 3);
    const preview = upcoming.length ? upcoming : recent;
    const calendar = c.leagueCalendar;
    const qualifiers = c.settings.publishedPlayoffSeeds?.flat() || [];
    const ownQualifier = c.entries.find((entry) => qualifiers.includes(entry.id) &&
      entry.players.some((player) => player.id === APP.me?.player_id));
    const replies = c.settings.playoffAttendance || {};
    const attendance = (entry) => replies[entry] === true ? "Confirmed" : replies[entry] === false ? "Declined" : "Awaiting reply";
    const attendanceMarkup = !calendar?.attendanceCloses ? "" : `<div><h3>Playoff attendance</h3><p>Confirm by ${esc(UI.date(calendar.attendanceCloses))}.</p>
      ${ownQualifier ? `<p>Your pair · ${attendance(ownQualifier.id)}</p>` : ""}
      ${ownQualifier && APP.me?.approved && Date.now() < calendar.attendanceCloses ? `<div class="form-actions">${button("Confirm attendance", "playoff-attendance", 'data-attending="true"')}${button("Decline", "playoff-attendance", 'data-attending="false"')}</div>` : ""}
      ${c.canManage ? `<details><summary>Pair responses</summary><ul>${qualifiers.map((entry) => `<li>${esc(name(entry))} · ${attendance(entry)}</li>`).join("")}</ul></details>` : ""}</div>`;
    const calendarMarkup = !calendar ? "" : `<section class="panel"><div class="panel-head"><h2>League calendar</h2></div><div class="panel-body">
      <p class="hint">Deadlines are 11:59 PM Eastern on the final day.</p>
      ${c.canManage && calendar.overdue ? `<p class="notice-strip" role="status"><strong>${UI.count(calendar.overdue, "game is", "games are")} past the deadline.</strong> Record a result, a forfeit or a double forfeit for each one.</p>` : ""}
      <div class="table-wrap"><table class="league-calendar"><thead><tr><th>Round</th><th>Opens</th><th>Due</th></tr></thead><tbody>${calendar.weeks.map((week) =>
        `<tr><th scope="row">${c.settings.conferenceLayout?.calendar?.template ? "" : `Week ${week.week} · `}${esc(week.label)}${calendar.swissAwaiting.includes(week.week) ? '<small class="calendar-note"><span class="sr-only"> · </span>Awaiting pairings</small>' : ""}</th><td>${esc(leagueDate(week.opens))}</td><td>${esc(leagueDate(week.closes - 1))}</td></tr>`).join("")}
      ${calendar.weeks.some((week) => week.kind === "makeup") ? "" : `<tr><th scope="row">Makeups</th><td>${esc(leagueDate(calendar.makeups))}</td><td>${esc(leagueDate(calendar.makeupCloses - 1))}</td></tr>`}
      ${calendar.session ? "" : `<tr><th scope="row">Seed-lock deadline</th><td colspan="2">${esc(leagueDate(calendar.seedLock - 1))}</td></tr>`}
      <tr><th scope="row">Playoff day</th><td colspan="2">${esc(leagueDate(calendar.playoffs.opens))}</td></tr></tbody></table></div>
      ${calendar.qualificationShortfall ? '<p class="notice-strip">There are too few eligible teams to fill the configured playoff slots.</p>' : ""}
      ${attendanceMarkup}${c.state === "active" && c.canManage ? button(c.settings.useRainDate ? "Restore playoff date" : "Use rain date", "rain-date") : ""}</div></section>`;
    $("[data-overview-summary]", overviewPanel).innerHTML = `${calendarMarkup}${courtSheetMarkup(c, { esc, name, leagueDate, button })}${
      summaryTables.length
        ? `
      <section class="panel"><div class="panel-head"><h2>${c.settings.conferenceLayout ? "Divisions" : c.kind === "groups" ? "Groups" : "Standings"}</h2>${button("Full standings", "overview", 'data-overview-view="table"')}</div>
      <div class="panel-body overview-groups">${summaryTables
        .map(
          ({ label, rows }) =>
            `<div>${label === "Standings" ? "" : `<h3>${esc(label)}</h3>`}<ol>${rows
              .slice(0, 3)
              .map(
                (row) =>
                  `<li>${UI.entrantLinks(c.entries.find((entry) => entry.id === row.entry), row.players)}</li>`,
              )
              .join("")}</ol></div>`,
        )
        .join("")}</div></section>`
        : ""
    }
      <section class="panel"><div class="panel-head"><h2>${upcoming.length ? "Upcoming fixtures" : recent.length ? "Recent results" : "Fixtures &amp; results"}</h2>${button("All fixtures", "overview", 'data-overview-view="fixtures"')}</div>
      <div class="panel-body">${
        preview.length
          ? `<ul class="overview-fixtures">${preview
              .map((f) => {
                const score =
                  f.status === "completed" ? fixtureScoreText(f) : "vs";
                const line = `<span>${esc(name(f.a))}</span><strong>${APP.game.kind === "fc" && f.match_id && !f.forfeit ? UI.redCards(f.score?.redCards?.[0]) : ""}${fixtureScoreMarkup(f, score)}${APP.game.kind === "fc" && f.match_id && !f.forfeit ? UI.redCards(f.score?.redCards?.[1]) : ""}</strong><span>${esc(name(f.b))}</span>`;
                return `<li>${f.match_id ? `<button type="button" class="overview-fixture-line" data-match="${f.match_id}">${line}</button>` : f.status === "ready" ? `<button type="button" class="overview-fixture-line" data-fixture-preview="${f.id}">${line}</button>` : `<div class="overview-fixture-line">${line}</div>`}</li>`;
              })
              .join("")}</ul>`
          : '<p class="muted">Fixtures appear after the draw.</p>'
      }</div></section>`;
    const sessionButton = $("[data-action=session-settings]", overviewPanel);
    if (sessionButton) sessionButton.onclick = () => sessionSettings(c, load);
    const rainDate = $("[data-action=rain-date]", overviewPanel);
    if (rainDate) rainDate.onclick = async () => {
      rainDate.disabled = true;
      try {
        await APP.api(`competitions/${id}/playoff-day`, { rain: !c.settings.useRainDate }, "PATCH");
        await load();
      } catch (error) {
        UI.toast(error.message);
      } finally {
        rainDate.disabled = false;
      }
    };
    for (const choice of $$('[data-action="playoff-attendance"]', overviewPanel)) {
      choice.onclick = async () => {
        try {
          await APP.api(`competitions/${id}/playoff-attendance`, { attending: choice.dataset.attending === "true" }, "PATCH");
          await load();
        } catch (error) {
          UI.toast(error.message);
        }
      };
    }
    for (const f of orderedFixtures) {
      const date = f.played_at || f.scheduled;
      const key = date
        ? new Date(date).toLocaleDateString(undefined, {
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
          })
        : isKnockout(f)
          ? f.pool === "P"
            ? "Third-place match"
            : f.pool === "G"
              ? "Grand finals"
              : `${f.pool === "L" ? "Losers" : "Winners"} round ${f.round}`
          : (f.pool ? `Group ${f.pool} · ` : "") + f.label;
      const phase = isKnockout(f) ? "playoffs" : "preliminary";
      const groupKey = `${phase}:${key}`;
      if (!groups.has(groupKey))
        groups.set(groupKey, { label: key, phase, fixtures: [] });
      groups.get(groupKey).fixtures.push(f);
    }
    fixtureGroups.innerHTML =
      [...groups.values()]
        .map(
          ({ label, phase, fixtures }) => `
      <details class="fixture-day" data-fixture-phase="${phase}">
        <summary><strong>${esc(label)}</strong><span>${UI.count(fixtures.length, "match", "matches")}</span></summary>
        <div class="fixture-day-matches">${fixtures
          .map((f) => {
            const time = f.played_at || f.scheduled;
            const result = f.no_contest
              ? "No contest"
              : f.double_forfeit
                ? "Double forfeit"
                : f.match_id || f.forfeit
                ? fixtureScoreText(f)
                : "vs";
            const games =
              (APP.game.kind === "fc"
                ? f.score?.legScores
                : ["tt", "tennis", "pickleball"].includes(APP.game.kind)
                  ? f.score?.games
                  : null) || [];
            const scoreLabel =
              APP.game.kind === "fc" ? "Leg scores" : "Game scores";
            const lineup = (entry) => {
              const players = f.priorLineups?.filter(
                (p) => p.entry_id === entry,
              );
              return players?.length
                ? players
                : c.entries.find((e) => e.id === entry)?.players || [];
            };
            const playerSide = (side, away) => {
              const entry = f[side];
              const players = lineup(entry);
              const teamName = c.entries.find((candidate) => candidate.id === entry)?.team_name;
              const ref = sourceRef(f["source_" + side]);
              const placeholder =
                ref && fixtureLabels.has(ref.fixture)
                  ? `${ref.outcome === "loser" ? "Loser" : "Winner"} of ${fixtureLabels.get(ref.fixture)}`
                  : "To be decided";
              const seed = isKnockout(f) ? seeds.get(entry) : null;
              if (teamName) {
                const photos = players.map((p) => UI.avatar(p.name, "avatar-xs", p.photo)).join("");
                const identity = UI.fitPlayerName(teamName);
                return `<span class="fixture-side ${away ? "fixture-away" : "fixture-home"}" title="${esc(players.map((p) => p.name).join(" + "))}"><span class="fixture-person">${away
                  ? identity + photos + (seed ? seedBadge(seed) : "")
                  : (seed ? seedBadge(seed) : "") + photos + identity}</span></span>`;
              }
              return `<span class="fixture-side ${away ? "fixture-away" : "fixture-home"}">${
                players
                  .map((p, i) => {
                    const identity = !isKnockout(f) || f.round > 1
                      ? UI.fitPlayerName(p.name)
                      : `<span class="fixture-name-frame" data-scroll-name title="${esc(p.name)}"><span class="fixture-name-text">${esc(p.name)}</span></span>`;
                    const photo = UI.avatar(p.name, "avatar-xs", p.photo);
                    const badge = i === 0 && seed ? seedBadge(seed) : "";
                    return `<span class="fixture-person">${away ? identity + photo + badge : badge + photo + identity}</span>`;
                  })
                  .join("") || esc(placeholder)
              }</span>`;
            };
            const content = `${playerSide("a", false)}<strong class="fixture-result">${APP.game.kind === "fc" && f.match_id && !f.forfeit ? UI.redCards(f.score?.redCards?.[0]) : ""}${fixtureScoreMarkup(f, result)}${APP.game.kind === "fc" && f.match_id && !f.forfeit ? UI.redCards(f.score?.redCards?.[1]) : ""}</strong>${playerSide("b", true)}`;
            const preview = games.length ? `data-score-preview="${f.id}"` : "";
            const scoresButton = games.length
              ? `<button type="button" class="fixture-score-button" data-score-button="${f.id}" aria-expanded="false" aria-controls="fixture-groups-score-popover">${scoreLabel}</button>`
              : "";
            const resultControl = f.match_id
              ? `<button type="button" class="fixture-match" data-match="${f.match_id}" ${preview}>${content}</button>`
              : f.status === "ready"
                ? `<button type="button" class="fixture-match" data-fixture-preview="${f.id}">${content}</button>`
                : `<div class="fixture-match">${content}</div>`;
            const outcome = f.double_forfeit
              ? "<span>Both teams lose</span>"
              : f.forfeit && isKnockout(f)
                ? `<span>${esc(name(f.winner))} advances</span>`
                : f.forfeit
                  ? `<span>${esc(name(f.winner))} wins</span>`
                  : "";
            const due = f.window && !f.match_id && !f.no_contest ? `<span>Due ${esc(leagueDate(f.window.closes - 1))} ET</span>` : "";
            return `<article class="fixture-card">${resultControl}<div class="fixture-meta"><span>${esc(f.label)}</span>${due}${outcome}${!outcome && !f.no_contest && APP.game.kind !== "fc" && f.bestOf && f.bestOf !== c.settings.bestOf ? `<span>Best of ${f.bestOf}</span>` : ""}${time && !outcome ? `<span>${esc(new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}</span>` : ""}${scoresButton}${c.canManage && (["ready", "waiting"].includes(f.status) || f.no_contest) ? button("Schedule", "schedule", `data-fixture="${f.id}"`) : ""}${c.canManage && APP.me?.approved && f.status === "ready" && !f.match_id ? button("Substitute", "substitute", `data-fixture="${f.id}"`) + button("Forfeit", "forfeit", `data-fixture="${f.id}"`) + button("No contest", "no-contest", `data-fixture="${f.id}"`) : ""}</div></article>`;
          })
          .join("")}</div>
      </details>`,
        )
        .join("") + '<p class="panel-body" data-fixtures-empty hidden></p>';
    fixtureScorePreview = bindFixtureScorePopover(fixtureGroups, {
      findFixture: (id) => orderedFixtures.find((f) => f.id === id),
      names: (f, side) => {
        const id = f[side];
        const past = f.priorLineups?.filter((p) => p.entry_id === id);
        const players = past?.length ? past : c.entries.find((e) => e.id === id)?.players;
        return players?.length ? players.map((p) => p.name) : [name(id)];
      },
      kind: APP.game.kind,
      esc,
    });
    fixtureNames = watchFixtureNames(fixtureGroups);
    const latestFixtures = overviewFixtures.filter((f) => f.played_at);
    const dayLabel = (time) =>
      new Date(time).toLocaleDateString(undefined, {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      });
    const latestDay = latestFixtures.length
      ? dayLabel(latestFixtures.at(-1).played_at)
      : null;
    const latestButton = $("#latest-matchday");
    latestButton.hidden = !latestDay;
    latestButton.onclick = () => {
      const day = [...fixtureGroups.querySelectorAll(".fixture-day")].find(
        (d) => d.querySelector("summary strong").textContent === latestDay,
      );
      if (day) {
        day.open = true;
        day.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };
    const scheduleButton = $("#schedule-rounds");
    scheduleButton.hidden =
      !c.canManage || Boolean(c.leagueCalendar) ||
      !c.fixtures.some(
        (f) => ["ready", "waiting"].includes(f.status) && !f.scheduled,
      );
    scheduleButton.onclick = () =>
      UI.formDialog(
        "Schedule rounds",
        field("First match date and time", "start", "", "datetime-local") +
          field("Days between rounds", "intervalDays", "7", "number"),
        async (data) => {
          const start = new Date(data.get("start")).getTime();
          if (!Number.isFinite(start))
            throw new Error("Choose a start date and time.");
          const result = await APP.api(`competitions/${id}/schedule-rounds`, {
            start,
            intervalDays: Number(data.get("intervalDays")),
          });
          UI.toast(result.assigned + " fixtures scheduled.");
          await load();
        },
      );
    for (const b of $$("[data-fixture]"))
      b.onclick = () => {
        const f = c.fixtures.find((f) => f.id === Number(b.dataset.fixture));
        if (b.dataset.action === "schedule")
          UI.formDialog(
            "Schedule fixture",
            field(
              "Date and time (local)",
              "scheduled",
              f.scheduled
                ? new Date(
                    f.scheduled -
                      new Date(f.scheduled).getTimezoneOffset() * 60000,
                  )
                    .toISOString()
                    .slice(0, 16)
                : "",
              "datetime-local",
            ),
            async (data) => {
              await APP.api(
                "fixtures/" + f.id + "/schedule",
                {
                  scheduled: data.get("scheduled")
                    ? new Date(data.get("scheduled")).getTime()
                    : null,
                },
                "PATCH",
              );
              await load();
            },
          );
        else if (b.dataset.action === "substitute") {
          const options = [f.a, f.b].flatMap((id) => {
            const saved = f.priorLineups.filter((p) => p.entry_id === id);
            return (
              saved.length ? saved : c.entries.find((e) => e.id === id).players
            ).map((p) => [id + "/" + p.id, p.name]);
          });
          const d = UI.formDialog(
            "One-match substitute",
            select("Player sitting out", "side", options) +
              select("Substitute", "incoming", []),
            async (data) => {
              const [entry, outgoing] = data.get("side").split("/").map(Number);
              await APP.api("fixtures/" + f.id + "/substitute", {
                entry,
                outgoing,
                incoming: Number(data.get("incoming")),
              });
              await load();
            },
          );
          UI.picker(d.querySelector("[name=incoming]")).catch((e) =>
            UI.toast(e.message),
          );
        } else if (b.dataset.action === "no-contest") {
          const knockout = !["league", "group", "tiebreak"].includes(f.stage);
          UI.formDialog(
            "Declare no contest",
            knockout
              ? select(
                  "Replacement entrant",
                  "replacement",
                  [
                    ["", "No replacement · opponent receives a bye"],
                    ...c.entries
                      .filter((e) => e.id !== f.a && e.id !== f.b)
                      .map((e) => [e.id, name(e.id)]),
                  ],
                  "",
                )
              : "<p>Neither side receives a win, loss, points, or Elo.</p>",
            async (data) => {
              await APP.api(`fixtures/${f.id}/no-contest`, {
                replacement: data.get("replacement") || null,
              });
              await load();
            },
          );
        } else declareForfeit(f);
      };
    if (initialView) {
      let view = APP.params.get("view");
      if (view === "standings") view = "table";
      if (view === "table" && c.kind === "knockout") view = "bracket";
      const tab = visibleTabs().find((item) => item.id === `ct-${view}`);
      (tab || $("#ct-overview")).click();
      initialView = false;
    } else if ($("#ct-" + selectedSection()).hidden) $("#ct-overview").click();
    delete predictionPanel.dataset.loaded;
    await syncSection();
    // The bracket measures its panel to lay out the first round.
    clearBracket?.();
    clearBracket = renderBracket($("#bracket-wrap"), c, {
      UI,
      APP,
      declareForfeit,
    });
    bindMatches();
    $("#rules-points-title").closest(".format-card").hidden =
      c.kind === "knockout";
    text(
      "#rules-points-title",
      APP.kinds.hasDraws(APP.game.kind) ? "Points" : "Win / loss",
    );
    text(
      "#rules-points-copy",
      (APP.kinds.hasDraws(APP.game.kind)
        ? `Win 3 · ${APP.kinds.drawName(APP.game.kind)} 1 · Loss 0. `
        : "Standings are based on wins and losses. ") +
        "Tiebreak order: " +
        (c.settings.tieBreaks
          .map((key) => tiebreakLabels(APP.game.kind)[key])
          .join(" → ") || "No extra rules") +
        ". Unresolved qualifiers: " +
        (c.settings.tieResolution === "match"
          ? "extra tiebreak match"
          : "admin decision with explanation") +
        ".",
    );
    if (c.kind === "groups" && c.settings.extraCount)
      $("#rules-points-copy").textContent +=
        ` Top ${c.settings.advance} per group advance, plus the best ${c.settings.extraCount} from finishing position ${c.settings.extraPlace}. Cross-group comparison: points → ${(c.settings.extraTieBreaks || []).map((key) => tiebreakLabels(APP.game.kind)[key]).join(" → ")}. Raw points are used even for unequal groups. Unresolved cross-group ties require an admin decision. First knockout round avoids same-group opponents.`;
    if (c.settings.conferenceLayout) {
      const { games, wildcards, playoffSeeds } = c.settings.conferenceLayout;
      $("#rules-points-copy").append(
        ` Each entrant plays ${games.division} division, ${games.conference} other conference and ${games.cross} interconference games. ${playoffSeeds ? "The organizer set the playoff seeds." : `Each division winner and ${wildcards} wild cards per conference advance. Conference champions meet in the final.`}`,
      );
    }
    $("#aggregate-rules")?.remove();
    if (c.settings.aggregateRounds?.length) {
      const rounds = [...c.settings.aggregateRounds]
        .sort((a, b) => b - a)
        .map((size) => aggregateRounds[size]);
      const rule = document.createElement("p");
      rule.id = "aggregate-rules";
      rule.className = "panel-body";
      rule.textContent = `Two-leg aggregate rounds include ${rounds.join(", ")}. A shootout decides ties that remain level after extra time.`;
      $("#cp-rules .formats").before(rule);
    }
    text(
      "#rules-elo-copy",
      "Accepted matches affect Elo after an admin checks them off. " +
        "Competition multiplier: " +
        (c.settings.weights[
          c.kind === "knockout"
            ? "knockout"
            : c.kind === "groups"
              ? "group"
              : "league"
        ] ?? 1) +
        "×.",
    );
    const cards = $$("#cp-rules .format-card p");
    cards.at(-1).textContent =
      "An organizer or admin can accept a result, or both sides can confirm it. Recording a later bracket match locks any earlier results it depends on.";
    const { renderCompetitionOutlook } =
      await import("./competition-outlook.js");
    renderCompetitionOutlook(c);
    await management();
  }
  async function management() {
    $("#edit-round-lengths")?.remove();
    if (c.canManage && c.state === "active" && !APP.kinds.isTeamKind(APP.game.kind) &&
        c.fixtures.some((f) => !f.match_id && !["completed", "cancelled", "bye"].includes(f.status))) {
      const header = $("#cp-rules .panel-head");
      header.insertAdjacentHTML(
        "beforeend",
        button("Edit round best-of lengths", "round-lengths", 'id="edit-round-lengths"'),
      );
      $("#edit-round-lengths").onclick = () => {
        const dialog = UI.formDialog(
          "Round best-of lengths",
          '<div data-round-lengths></div>',
          async () => {
            await APP.api(`competitions/${id}/best-of`, {
              bestOfByStage: editor.read(),
            }, "PATCH");
            await load();
          },
        );
        const editor = mountBestOfEditor($("[data-round-lengths]", dialog), {
          values: c.settings.bestOfByStage,
          fixtures: c.fixtures,
        });
        editor.update({
          gameKind: APP.game.kind,
          format: c.format,
          elimination: c.settings.elimination,
          defaultBestOf: c.settings.bestOf,
          target: c.settings.target,
        });
      };
    }
    let panel = $("#registration-panel");
    if (!panel) {
      panel = document.createElement("section");
      panel.id = "registration-panel";
      panel.className = "panel settings-card";
      overviewPanel.append(panel);
    }
    const mutable = ["registration", "closed"].includes(c.state),
      open =
        c.state === "registration" &&
        c.deadline > Date.now() &&
        c.enrollment !== "selected";
    panel.innerHTML = `<div class="panel-head"><h2>${mutable ? "Entrants & registration" : "Competition entrants"}</h2><span class="chip">${UI.count(c.entries.length, "entry", "entries")}</span></div><div class="panel-body"><div class="form-actions">${open && !userEntry() ? button("Register", "register") : ""}${c.canManage && mutable ? button("Add entrants", "add-entry") + button("Edit rules", "rules") + button("Set seeds", "seeds") + (c.state === "registration" ? button("Close registration", "close") : "") + '<button class="btn btn-primary btn-sm" type="button" data-action="draw">Generate draw</button>' : ""}</div><div class="table-wrap"><table class="entrants-table"><thead><tr><th scope="col">Seed</th><th scope="col">Entrant</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${c.entries.map((e) => `<tr><td class="entrant-seed">${e.seed || "—"}</td><td class="entrant-name">${esc(name(e.id))}${c.format === "doubles" && e.players.length === 1 ? " · awaiting partner" : ""}</td><td class="entrant-actions">${mutable && (c.canManage || e.players.some((p) => p.id === APP.me?.player_id)) ? button("Withdraw", "withdraw", `data-entry="${e.id}"`) : ""}</td></tr>`).join("") || '<tr><td colspan="3">No entries yet.</td></tr>'}</tbody></table></div>${c.canManage && mutable && c.format === "doubles" ? button("Pair individual entries", "pair") : ""}</div>`;
    for (const [i, e] of c.entries.entries()) {
      const row = panel.querySelectorAll("tbody tr")[i];
      if (e.team_name) {
        const partners = document.createElement("small");
        partners.className = "entrant-roster";
        partners.textContent = e.players.map((player) => player.name).join(" + ");
        row.cells[1].append(partners);
      }
      for (const change of e.changes || []) {
        const detail = document.createElement("small");
        detail.style.display = "block";
        detail.textContent = change.incoming + " replaced " + change.outgoing;
        row.cells[1].append(detail);
      }
      if (e.withdrawn) {
        const detail = document.createElement("small");
        detail.textContent = "Withdrawn";
        row.cells[1].append(detail);
        continue;
      }
      if (APP.me?.approved && c.format === "doubles" && e.players.length === 2 &&
          (c.canManage || e.players.some((player) => player.id === APP.me.player_id))) {
        row.cells[2].insertAdjacentHTML("beforeend", button("Edit team name", "team-name"));
        $("[data-action=team-name]", row).onclick = () => UI.formDialog(
          "Team name",
          field("Team name", "teamName", e.team_name || "", "text", 'maxlength="60"') +
            '<p class="hint">Leave blank to use the players’ names.</p>',
          async (data) => {
            await APP.api(`competitions/${id}/entries/${e.id}/team-name`, { name: data.get("teamName") }, "PATCH");
            await load();
          },
        );
        row.cells[2].insertAdjacentHTML("beforeend", button("Team photos", "team-photos"));
        $("[data-action=team-photos]", row).onclick = async () => {
          const { mountMatchPhotoEditor } = await import("./match-photo-editor.js");
          const dialog = UI.dialog(`Team photos · ${name(e.id)}`, "<div></div>");
          mountMatchPhotoEditor($(".dialog-body > div", dialog),
            `competitions/${id}/entries/${e.id}/match-portraits`, { team: true }).open = true;
        };
      }
      if (
        c.canManage && APP.me?.approved && c.kind === "league" && c.state === "active"
      ) {
        row.cells[2].insertAdjacentHTML(
          "beforeend",
          button("Withdraw seat", "withdraw-seat"),
        );
        row.cells[2].querySelector("[data-action=withdraw-seat]").onclick =
          () => {
            const pending = c.fixtures.filter(
              (f) => f.status === "ready" && [f.a, f.b].includes(e.id),
            );
            const controls = pending
              .map((f) =>
                select(
                  f.label + " · vs " + name(f.a === e.id ? f.b : f.a),
                  "fixture_" + f.id,
                  [
                    ["hold", "Leave open for a successor"],
                    ["forfeit", "Award a withdrawal forfeit"],
                    ["no_contest", "Mark no contest"],
                  ],
                  "hold",
                ),
              )
              .join("");
            UI.formDialog(
              "Withdraw entrant",
              controls +
                "<p>Played results remain. A fixture between two withdrawn players becomes a no contest if it was previously awarded as a withdrawal forfeit.</p>",
              async (data) => {
                const fixtures = Object.fromEntries(
                  pending.map((f) => [
                    String(f.id),
                    data.get("fixture_" + f.id),
                  ]),
                );
                await APP.api(`competitions/${id}/entries/${e.id}/withdraw`, {
                  fixtures,
                });
                await load();
              },
            );
          };
      }
      if (
        !c.canManage ||
        c.kind !== "league" ||
        c.state !== "active" ||
        !c.fixtures.some(
          (f) =>
            [f.a, f.b].includes(e.id) && f.status === "ready" && !f.match_id,
        )
      )
        continue;
      row.cells[2].insertAdjacentHTML(
        "beforeend",
        button("Replace player", "replace-player"),
      );
      row.cells[2].querySelector("[data-action=replace-player]").onclick =
        async () => {
          const d = UI.formDialog(
            "Replace a player",
            select(
              "Leaving player",
              "outgoing",
              e.players.map((p) => [p.id, p.name]),
            ) +
              select("Replacement", "incoming", []) +
              field(
                "Transfer effective (optional)",
                "effective",
                "",
                "datetime-local",
              ) +
              "<p>The replacement takes this spot in unplayed fixtures. The entry keeps its standings. Earlier results and Elo stay with the players who played.</p>" +
              `<details><summary>Keep earlier fixtures with the original lineup</summary>${c.fixtures
                .filter(
                  (f) =>
                    f.status === "ready" &&
                    !f.match_id &&
                    [f.a, f.b].includes(e.id),
                )
                .map(
                  (f) =>
                    `<label class="check"><input type="checkbox" name="keep" value="${f.id}">${esc(f.label)} · vs ${esc(name(f.a === e.id ? f.b : f.a))}</label>`,
                )
                .join("")}</details>`,
            async (data) => {
              await APP.api(`competitions/${id}/entries/${e.id}/replace`, {
                outgoing: Number(data.get("outgoing")),
                incoming: Number(data.get("incoming")),
                keep: data.getAll("keep").map(Number),
                effective: data.get("effective")
                  ? new Date(data.get("effective")).getTime()
                  : undefined,
              });
              await load();
            },
          );
          await UI.picker(d.querySelector("[name=incoming]"));
        };
    }
    panel.classList.toggle("competition-entrants-compact", !mutable);
    if (c.canManage && mutable && c.kind === "league") {
      const form = $(".form-actions", panel);
      form.insertAdjacentHTML(
        "beforeend",
        button("Conferences and schedule", "conferences"),
      );
      $('[data-action="conferences"]', form).onclick = async () => {
        const { configureConferences } = await import("./conference-setup.js");
        configureConferences(c, load);
      };
    }
    if (c.canManage && mutable && c.kind === "groups") {
      const form = $(".form-actions", panel);
      $('[data-action="draw"]', form).insertAdjacentHTML("beforebegin", button("Assign groups", "assign-groups"));
      $('[data-action="assign-groups"]', form).onclick = async () => {
        const { configureGroups } = await import("./assignment-board.js");
        configureGroups(c, load);
      };
    }
    if (!mutable) {
      const table = $(".table-wrap", panel);
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = `Competition entrants · ${UI.count(c.entries.length, "entry", "entries")}`;
      details.append(summary, table);
      panel.replaceChildren(details);
    }
    $("[data-action=register]", panel)?.addEventListener("click", () => {
      if (!APP.me) return APP.login();
      entryDialog(false);
    });
    $("[data-action=add-entry]", panel)?.addEventListener("click", () =>
      entryDialog(true),
    );
    $$("[data-action=withdraw]", panel).forEach(
      (b) =>
        (b.onclick = async () => {
          try {
            await APP.api(
              `competitions/${id}/entries/${b.dataset.entry}`,
              {},
              "DELETE",
            );
            await load();
          } catch (e) {
            UI.toast(e.message);
          }
        }),
    );
    for (const action of ["close", "draw"])
      $(`[data-action=${action}]`, panel)?.addEventListener(
        "click",
        async () => {
          try {
            if (
              action === "draw" &&
              !confirm(
                "Generate the draw? Entries, pairs and scoring rules will be fixed.",
              )
            )
              return;
            await APP.api(`competitions/${id}/${action}`, {});
            await load();
          } catch (e) {
            UI.toast(e.message);
          }
        },
      );
    $("[data-action=pair]", panel)?.addEventListener("click", () => {
      const es = c.entries
        .filter((e) => e.players.length === 1)
        .map((e) => [e.id, name(e.id)]);
      UI.formDialog(
        "Assign doubles partners",
        select("First entry", "a", es) + select("Second entry", "b", es),
        async (f) => {
          await APP.api(`competitions/${id}/pair`, {
            a: Number(f.get("a")),
            b: Number(f.get("b")),
          });
          await load();
        },
      );
    });
    $("[data-action=seeds]", panel)?.addEventListener("click", () => {
      const seedDialog = UI.formDialog(
        "Seed order",
        c.entries
          .map((e, i) =>
            field(
              name(e.id),
              "seed-" + e.id,
              e.seed || i + 1,
              "number",
              'min="1" required',
            ),
          )
          .join(""),
        async (f) => {
          await APP.api(`competitions/${id}/seeds`, {
            seeds: c.entries.map((e) => ({
              id: e.id,
              seed: Number(f.get("seed-" + e.id)),
            })),
          });
          await load();
        },
      );
      seedDialog.classList.add(
        "competition-settings-dialog",
        "competition-seed-dialog",
      );
    });
    $("[data-action=rules]", panel)?.addEventListener("click", async () => {
      const pickleball =
        APP.game.kind === "pickleball" ? await import("./pickleball.js") : null;
      let tieEditor, extraTieEditor, bestOfEditor;
      const ruleDialog = UI.formDialog(
        "Competition rules",
        field("Name", "name", c.name) +
          select(
            "Competition type",
            "kind",
            [
              ["league", "League / round robin"],
              ["groups", "Groups → knockout"],
              ["knockout", "Knockout"],
            ],
            c.kind,
          ) +
          select(
            "Match format",
            "format",
            UI.hasDoubles(APP.game.kind)
              ? [
                  ["singles", "Singles"],
                  ["doubles", "Doubles"],
                ]
              : [["singles", "Singles"]],
            c.format,
          ) +
          select(
            "Registration",
            "enrollment",
            [
              ["selected", "Selected"],
              ["open", "Open"],
              ["both", "Selected + open"],
            ],
            c.enrollment,
          ) +
          (c.state === "registration"
            ? field(
                "Signup deadline",
                "deadline",
                c.deadline
                  ? new Date(
                      c.deadline - new Date().getTimezoneOffset() * 60000,
                    )
                      .toISOString()
                      .slice(0, 16)
                  : "",
                "datetime-local",
              )
            : "") +
          select(
            "Elimination",
            "elimination",
            [
              ["single", "Single"],
              ["double", "Double"],
            ],
            c.settings.elimination,
          ) +
          `<label class="check"><input type="checkbox" name="thirdPlace" ${c.settings.thirdPlace ? "checked" : ""}>Third-place match</label>` +
          select(
            "Round robin legs",
            "legs",
            [
              [1, "Single"],
              [2, "Home and away"],
            ],
            c.settings.legs,
          ) +
          `<label class="check"><input type="checkbox" name="playoffs" ${c.settings.playoffs ? "checked" : ""}>League playoffs</label>` +
          select(
            "Seeding",
            "seeding",
            [
              ["elo", "Elo"],
              ["random", "Random"],
              ["manual", "Manual order"],
              ["preseeded", "Numbered seeds"],
            ],
            c.settings.seeding,
          ) +
          (pickleball
            ? select(
                "Best of",
                "bestOf",
                bestOfLengths(APP.game.kind, c.format).map((n) => [n, n]),
                c.settings.bestOf,
              )
            : select(
                "Best of",
                "bestOf",
                bestOfLengths(APP.game.kind, c.format).map((n) => [n, n]),
                c.settings.bestOf,
              )) +
          "<div data-best-of-stage-editor></div><div data-aggregate-editor></div>" +
          field(
            "Group count",
            "groupCount",
            c.settings.groupCount,
            "number",
            'min="1"',
          ) +
          field(
            "Qualifiers per group",
            "advance",
            c.settings.advance,
            "number",
            'min="1"',
          ) +
          field(
            "Additional best-placed qualifiers",
            "extraCount",
            c.settings.extraCount || 0,
            "number",
            'min="0" max="64"',
          ) +
          field(
            "From finishing position",
            "extraPlace",
            c.settings.extraPlace || 3,
            "number",
            'min="2"',
          ) +
          field(
            "Playoff qualifiers",
            "playoffCount",
            c.settings.playoffCount,
            "number",
            'min="2"',
          ) +
          (["tt", "pickleball"].includes(APP.game.kind)
            ? select(
                "Points per game",
                "target",
                [[11, 11], ...(pickleball ? [[15, 15]] : []), [21, 21]],
                c.settings.target,
              )
            : "") +
          (APP.game.kind === "tennis"
            ? `<label class="check"><input type="checkbox" name="matchTiebreak" ${c.settings.matchTiebreak ? "checked" : ""}>Doubles: final match tiebreak</label>`
            : "") +
          (pickleball ? pickleball.scoringHelp : "") +
          "<div data-tiebreak-editor></div><div data-extra-tiebreak-editor></div>" +
          select(
            "Tie resolution",
            "tieResolution",
            [
              ["admin", "Admin decision"],
              ["match", "Extra match"],
            ],
            c.settings.tieResolution,
          ),
        async (f) => {
          await APP.api(
            `competitions/${id}`,
            {
              name: f.get("name"),
              kind: f.get("kind"),
              format: f.get("format"),
              enrollment: f.get("enrollment"),
              ...(f.get("deadline")
                ? { deadline: new Date(f.get("deadline")).getTime() }
                : {}),
              settings: {
                ...c.settings,
                legs: Number(f.get("legs")),
                elimination: f.get("elimination"),
                thirdPlace: f.has("thirdPlace"),
                playoffs: f.has("playoffs"),
                target: Number(f.get("target") || 11),
                matchTiebreak: f.has("matchTiebreak"),
                seeding: f.get("seeding"),
                bestOf: Number(f.get("bestOf")),
                bestOfByStage: bestOfEditor.read(),
                aggregateRounds: aggregateEditor.read(),
                groupCount: Number(f.get("groupCount")),
                advance: Number(f.get("advance")),
                extraCount:
                  f.get("kind") === "groups" ? Number(f.get("extraCount")) : 0,
                extraPlace: Number(f.get("extraPlace")),
                extraTieBreaks: extraTieEditor.read(),
                playoffCount: Number(f.get("playoffCount")),
                tieBreaks: tieEditor.read(),
                tieResolution: f.get("tieResolution"),
              },
            },
            "PATCH",
          );
          await load();
        },
      );
      ruleDialog.classList.add(
        "competition-settings-dialog",
        "competition-rules-dialog",
      );
      bestOfEditor = mountBestOfEditor(
        $("[data-best-of-stage-editor]", ruleDialog),
        { values: c.settings.bestOfByStage || {} },
      );
      const aggregateEditor = mountAggregateRounds(
        $("[data-aggregate-editor]", ruleDialog),
        c.settings.aggregateRounds,
      );
      tieEditor = mountTiebreakEditor($("[data-tiebreak-editor]", ruleDialog), {
        kind: APP.game.kind,
        values: c.settings.tieBreaks,
        explicitOrder: Boolean(c.leagueCalendar),
      });
      extraTieEditor = mountTiebreakEditor(
        $("[data-extra-tiebreak-editor]", ruleDialog),
        {
          kind: APP.game.kind,
          values: c.settings.extraTieBreaks || ["difference", "for"],
          crossGroup: true,
        },
      );
      function updateRuleFields() {
        const kind = $("#field-kind", ruleDialog).value;
        const format = $("#field-format", ruleDialog).value;
        const bestOf = $("#field-bestOf", ruleDialog);
        const lengths = bestOfLengths(APP.game.kind, format);
        if ([...bestOf.options].map((option) => Number(option.value)).join() !== lengths.join()) {
          const current = Number(bestOf.value);
          bestOf.replaceChildren(...lengths.map((length) =>
            new Option(String(length), String(length)),
          ));
          bestOf.value = lengths.includes(current) ? current : 3;
        }
        const scoringSettings = {
          gameKind: APP.game.kind,
          kind,
          playoffs: $('[name="playoffs"]', ruleDialog).checked,
          elimination: $("#field-elimination", ruleDialog).value,
          format,
          defaultBestOf: Number(bestOf.value),
          target: Number($("#field-target", ruleDialog)?.value || 11),
          thirdPlace: $('[name="thirdPlace"]', ruleDialog).checked,
          bracketEntrants: kind === "knockout" ? c.entries.length
            : kind === "league" ? Number($("#field-playoffCount", ruleDialog).value)
              : Number($("#field-groupCount", ruleDialog).value) * Number($("#field-advance", ruleDialog).value) +
                Number($("#field-extraCount", ruleDialog).value || 0),
        };
        bestOfEditor.update(scoringSettings);
        aggregateEditor.update(scoringSettings);
        const playoffs = $('[name="playoffs"]', ruleDialog);
        for (const key of ["groupCount", "advance", "extraCount", "extraPlace"])
          $("#field-" + key, ruleDialog).closest(".field").hidden =
            kind !== "groups";
        $("[data-extra-tiebreak-editor]", ruleDialog).hidden =
          kind !== "groups" ||
          !Number($("#field-extraCount", ruleDialog).value);
        playoffs.closest("label").hidden = kind !== "league";
        $("#field-playoffCount", ruleDialog).closest(".field").hidden =
          kind !== "league" || !playoffs.checked;
        $("#field-elimination", ruleDialog).closest(".field").hidden =
          kind === "league" && !playoffs.checked;
        const thirdPlace = $('[name="thirdPlace"]', ruleDialog);
        thirdPlace.disabled =
          (kind === "league" && !playoffs.checked) ||
          $("#field-elimination", ruleDialog).value === "double";
        thirdPlace.closest("label").hidden = thirdPlace.disabled;
        $("#field-legs", ruleDialog).closest(".field").hidden =
          kind === "knockout";
        $("[data-tiebreak-editor]", ruleDialog).hidden = kind === "knockout";
        $("#field-tieResolution", ruleDialog).closest(".field").hidden =
          kind === "knockout";
        $("#field-format", ruleDialog).closest(".field").hidden = ![
          "tennis",
          "smash",
          "pickleball",
        ].includes(APP.game.kind);
        $("#field-bestOf", ruleDialog).closest(".field").hidden =
          APP.kinds.isTeamKind(APP.game.kind);
        const matchTiebreak = $('[name="matchTiebreak"]', ruleDialog);
        if (matchTiebreak)
          matchTiebreak.closest("label").hidden =
            $("#field-format", ruleDialog).value !== "doubles";
        const deadline = $("#field-deadline", ruleDialog);
        if (deadline)
          deadline.closest(".field").hidden =
            $("#field-enrollment", ruleDialog).value === "selected";
      }
      ruleDialog.addEventListener("change", updateRuleFields);
      if (pickleball)
        pickleball.bindScoring(
          $("#field-bestOf", ruleDialog),
          $("#field-target", ruleDialog),
        );
      updateRuleFields();
    });
    $("#delete-comp").hidden = !(c.canAdmin || (c.canManage && mutable));
    $("#delete-comp").onclick = () => {
      const d = UI.formDialog(
        "Delete competition permanently",
        `<p>This permanently deletes <strong>${esc(c.name)}</strong>, its registrations, fixtures, results, score history and related notifications. Affected Elo ratings will be recalculated. This cannot be undone.</p>` +
          field(
            "Type the competition name to confirm",
            "confirmName",
            "",
            "text",
            'required autocomplete="off"',
          ) +
          `<p>Enter: <strong>${esc(c.name)}</strong></p>`,
        async (data) => {
          const confirmName = data.get("confirmName");
          if (confirmName !== c.name)
            throw new Error(
              "Type the competition name exactly to confirm deletion.",
            );
          await APP.api("competitions/" + id, { confirmName }, "DELETE");
          location.href = APP.url("game", { view: "competitions" });
        },
      );
      const submit = $(".btn-primary", d);
      submit.textContent = "Delete permanently";
      submit.classList.replace("btn-primary", "btn-danger");
      submit.type = "submit";
      $(".form-actions", d).insertAdjacentHTML(
        "afterbegin",
        button("Cancel", "cancel-delete"),
      );
      $("[data-action=cancel-delete]", d).onclick = () => d.close();
    };
    for (const pending of c.qualificationPending || []) {
      if (
        c.fixtures.some((f) =>
          ["knockout", "semifinal", "final"].includes(f.stage),
        )
      )
        continue;
      const { pool, rows, count } = pending;
      const extra = pool.startsWith("@");
      const canResolve = c.canAdmin || (c.leagueCalendar && c.canManage);
      const box = document.createElement("div");
      box.className = "notice-strip";
      box.innerHTML = `<span>${esc(pending.label || `Qualification tie${pool ? ": group " + pool : ""}`)}. ${extra || c.settings.tieResolution === "admin" ? "Resolve the tie and record a reason." : "An extra match can settle the boundary."}</span>${canResolve ? button("Resolve", "resolve") : ""}${!extra && c.canManage && c.settings.tieResolution === "match" ? button("Schedule tiebreak", "tiebreak") : ""}`;
      panel.append(box);
      $("[data-action=tiebreak]", box)?.addEventListener("click", async () => {
        try {
          await APP.api(`competitions/${id}/tiebreak`, { pool });
          await load();
        } catch (e) {
          UI.toast(e.message);
        }
      });
      $("[data-action=resolve]", box)?.addEventListener("click", () =>
        UI.formDialog(
          "Resolve qualification",
          rows
            .filter(
              (r) =>
                pending.fixed.includes(r.entry) ||
                pending.allowed.includes(r.entry),
            )
            .map(
              (r, i) =>
                `<label class="check"><input type="checkbox" name="qualifier" value="${r.entry}" ${i < count ? "checked" : ""}>${esc(name(r.entry))}${pending.fixed.includes(r.entry) ? " · already secured" : ""}</label>`,
            )
            .join("") + field("Reason", "reason", "", "text", "required"),
          async (f) => {
            await APP.api(`competitions/${id}/qualify`, {
              pool,
              entries: f.getAll("qualifier").map(Number),
              reason: f.get("reason"),
            });
            await load();
          },
        ),
      );
    }
  }
  async function entryDialog(manager) {
    const pair = c.format === "doubles";
    const d = UI.formDialog(
      manager ? "Add competition entry" : "Register for competition",
      (manager
        ? UI.playerTagFilter("add-entry-tag") + select("Player", "player", [], null)
        : "<p>" + esc(APP.me.name) + "</p>") +
        (pair
          ? select(
              "Partner (optional)",
              "partner",
              [["", "Register individually"]],
              null,
            )
          : ""),
      async (f) => {
        const ids = [manager ? Number(f.get("player")) : APP.me.player_id];
        if (pair && f.get("partner")) ids.push(Number(f.get("partner")));
        await APP.api(`competitions/${id}/entries`, { players: ids });
        await load();
      },
    );
    const tag = $("#field-add-entry-tag", d);
    const pickerOptions = tag ? { groups: () => tag.value } : {};
    if (manager) await UI.picker($("[name=player]", d), pickerOptions);
    if (pair) await UI.picker($("[name=partner]", d), pickerOptions);
  }
  window.addEventListener("records-changed", () =>
    load().catch((e) => UI.toast(e.message)),
  );
  await load();
  if (APP.me && c.game === APP.slug) await APP.api(`competitions/${id}/viewed`, {});
});
