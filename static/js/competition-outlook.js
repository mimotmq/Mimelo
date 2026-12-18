import { tiebreakLabels } from "./competition-settings.js";
const labels = {
  qualified: "Qualified",
  eliminated: "Eliminated",
  champion: "Champion",
  contending: "Still in contention",
};
export function progressionBadge(row) {
  if (!row) return "";
  const state = row.status;
  return `<span class="progression-badges">${state !== "contending" ? `<span class="progression-badge" data-status="${state}">${labels[state]}</span>` : ""}${row.group_winner ? '<span class="progression-badge" data-status="winner">Group winner</span>' : ""}</span>`;
}
function percent(value, confirmed = false) {
  if (value == null) return "—";
  if (value === 0 && !confirmed) return "&lt;0.1%";
  if (value === 1 && !confirmed) return "&gt;99.9%";
  return (
    (value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%"
  );
}
export function renderCompetitionOutlook(c) {
  let section = document.querySelector("#competition-outlook");
  if (!section) {
    section = document.createElement("section");
    section.id = "competition-outlook";
    section.className = "panel competition-outlook";
    document.querySelector("#cp-overview").append(section);
  }
  const { esc } = UI,
    projection = c.projection;
  if (!projection?.available) {
    section.innerHTML = `<div class="panel-head"><h2>Competition outlook</h2></div><p class="panel-body muted">${esc(projection?.reason || "Chances will appear after the draw.")}</p>`;
    return;
  }
  if (c.settings.conferenceLayout && c.standings?.[""]?.length) {
    renderPlayoffPicture(c, section);
    return;
  }
  const entries = new Map(c.entries.map((e) => [e.id, e]));
  const rows = [...projection.rows].sort(
    (a, b) => b.title - a.title || a.entry - b.entry,
  );
  const qualifier = c.kind === "knockout" ? "Next win" : "Advance";
  const league = c.kind === "league";
  const qualified = new Set(c.regularSeasonQualifiers || []);
  const displayStatus = (row) => {
    if (!league) return row;
    const status =
      row.status === "champion"
        ? "champion"
        : qualified.has(row.entry) ||
            (c.regularSeasonQualifiers == null &&
              !c.settings.conferenceLayout?.playoffSeeds &&
              row.status === "qualified")
          ? "qualified"
          : "contending";
    return { ...row, status, group_winner: false };
  };
  const meter = (value, confirmed) =>
    `<div class="competition-chance"><b>${percent(value, confirmed)}</b><span class="competition-chance-track" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, (value || 0) * 100))}%"></span></span></div>`;
  section.innerHTML = `<div class="panel-head"><div><h2>Competition outlook</h2><p>Updated from accepted results and current Elo</p></div><span class="chip">Estimated chances</span></div><div class="competition-outlook-scroll"><table><thead><tr><th>${c.format === "doubles" ? "Pair" : "Player"}</th><th>Win title</th>${projection.qualification_label ? `<th>${qualifier}</th>` : ""}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr data-progress="${displayStatus(row).status}"><td>${UI.entrantLinks(entries.get(row.entry))}${progressionBadge(displayStatus(row))}</td><td>${meter(row.title, row.status === "eliminated" || row.status === "champion")}</td>${projection.qualification_label ? `<td>${meter(c.kind === "knockout" ? row.next_round : row.qualification, c.kind === "knockout" ? row.status === "eliminated" : row.status !== "contending")}</td>` : ""}</tr>`,
    )
    .join(
      "",
    )}</tbody></table></div><div class="competition-outlook-note">${league ? (c.settings.playoffs ? '<span><i data-status="qualified"></i>Regular-season qualifier</span>' : rows.some((row) => row.status === "champion") ? '<span><i data-status="qualified"></i>Champion confirmed</span>' : "") : '<span><i data-status="qualified"></i>Confirmed qualification / group winner</span><span><i data-status="eliminated"></i>Mathematically eliminated</span>'}<p>Percentages are estimates from simulated remaining results and configured tiebreaks. Confirmed labels use mathematical guarantees. Unresolved ties are split in estimates until decided. ${c.kind === "knockout" ? "“Next win” is the chance of winning the next match still to be played." : projection.qualification_label ? "“Advance” is the chance of reaching the knockout stage." : ""}</p></div>`;
  const extra = document.querySelector("#competition-extra-standings");
  extra?.remove();
  if (c.settings.extraCount && c.extraStandings.length) {
    const box = document.createElement("section");
    box.id = "competition-extra-standings";
    box.className = "panel competition-extra-standings";
    box.innerHTML = `<div class="panel-head"><h2>Best-placed qualifiers</h2><span class="chip">${c.settings.extraCount} advance from position ${c.settings.extraPlace}</span></div><p class="panel-body muted">Current candidates · raw points, then ${(c.settings.extraTieBreaks || []).map((key) => tiebreakLabels(APP.game.kind)[key]).join(" → ")}. Unresolved boundary ties require an admin decision.</p>${UI.standingsTable(c, c.extraStandings)}`;
    document.querySelector("#cp-table").append(box);
  }
}

const MOODS = { qualified: "win", champion: "win", eliminated: "loss" };
const MOOD_LABELS = { win: "Clinched", loss: "Eliminated", neutral: "Still alive" };
function chance(value, state) {
  if (value == null) return "—";
  if (state === "clinched") return "100%";
  if (state === "out") return "0%";
  if (value < 0.005) return value ? "<1%" : "0%";
  if (value > 0.995) return ">99%";
  return Math.round(value * 100) + "%";
}
// NFL.com-style playoff picture: one card per conference, grouped by current status.
function renderPlayoffPicture(c, section) {
  const { esc } = UI,
    projection = c.projection,
    layout = c.settings.conferenceLayout;
  const entries = new Map(c.entries.map((e) => [e.id, e]));
  const odds = new Map(projection.rows.map((row) => [row.entry, row]));
  const order = c.standings[""].filter((row) => odds.has(row.entry));
  const rank = new Map(order.map((row, i) => [row.entry, i]));
  const record = new Map(order.map((row) => [row.entry, row]));
  const byRank = (a, b) => rank.get(a) - rank.get(b);
  const qualifiedSet = new Set(c.regularSeasonQualifiers || []);
  const status = (id) => qualifiedSet.has(id) ? "qualified" : odds.get(id)?.status || "contending";
  const qualifiers = Math.max(1, layout.divisionQualifiers || 1);
  const face = (id) => {
    const mood = projection.faces?.[id]?.slot || MOODS[status(id)] || "neutral";
    const people = projection.faces?.[id]?.people ||
      (entries.get(id)?.players || []).map((p) => ({ name: p.name, photo: p.photo }));
    const shown = people.length ? people : [{ name: entries.get(id)?.name || "?" }];
    return `<span class="picture-face" data-mood="${mood}" data-count="${shown.length}" aria-hidden="true">${shown
      .map((p) => p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : UI.avatar(p.name, "picture-initials"))
      .join("")}</span>`;
  };
  const columns = [
    ["qualification", "Playoffs"],
    ["division", "Division"],
    ["conference", "Conf. title"],
    ["title", "Title"],
  ];
  const roles = new Map();
  const team = (id, seed) => {
    const row = odds.get(id), state = status(id), r = record.get(id) || {};
    const mood = MOODS[state] || "neutral";
    const cell = ([key, label]) => {
      const value = row[key];
      const fixed = key === "qualification" && state === "qualified" ? "clinched"
        : state === "eliminated" ? "out" : state === "champion" && key === "title" ? "clinched" : null;
      const shown = fixed === "clinched" ? 1 : fixed === "out" ? 0 : value ?? 0;
      return `<span class="picture-odd" data-key="${key}" style="--p:${shown.toFixed(3)}"><b>${chance(value, fixed)}</b><small>${label}</small></span>`;
    };
    return `<li class="picture-row" data-mood="${mood}">
      <span class="picture-seed">${seed ?? ""}</span>${face(id)}
      <span class="picture-team"><span class="picture-name">${UI.entrantLinks(entries.get(id))}</span>
      <span class="picture-meta"><span class="picture-record">${r.w ?? 0}-${r.l ?? 0}${r.d ? "-" + r.d : ""}</span>${roles.has(id) ? `<span class="picture-role">${esc(roles.get(id))}</span>` : ""}${mood !== "neutral" ? `<span class="picture-tag" data-mood="${mood}">${MOOD_LABELS[mood]}</span>` : ""}</span></span>
      <span class="picture-odds">${columns.map(cell).join("")}</span></li>`;
  };
  const group = (title, ids, seeds, note = "") => ids.length
    ? `<section class="picture-group"><h4>${esc(title)}${note ? ` <small>${esc(note)}</small>` : ""}</h4><ol class="picture-list">${ids.map((id) => team(id, seeds?.get(id))).join("")}</ol></section>`
    : "";
  const cards = layout.conferences.map((conf) => {
    const divisionIds = conf.divisions.map((div) => div.entries.filter((id) => odds.has(id)).sort(byRank));
    const all = divisionIds.flat().sort(byRank);
    const out = all.filter((id) => status(id) === "eliminated");
    const alive = (ids) => ids.filter((id) => !out.includes(id));
    const leaders = divisionIds.map((ids) => alive(ids)[0]).filter(Boolean).sort(byRank);
    const runnersUp = qualifiers > 1
      ? divisionIds.flatMap((ids) => alive(ids).filter((id) => !leaders.includes(id)).slice(0, qualifiers - 1)).sort(byRank)
      : [];
    const taken = new Set([...leaders, ...runnersUp]);
    const wildcards = alive(all).filter((id) => !taken.has(id)).slice(0, layout.wildcards || 0);
    wildcards.forEach((id) => taken.add(id));
    const hunt = alive(all).filter((id) => !taken.has(id));
    const rest = [...runnersUp, ...wildcards].sort(byRank);
    const seeds = new Map([...leaders, ...rest].map((id, i) => [id, i + 1]));
    conf.divisions.forEach((div, j) => {
      for (const id of divisionIds[j]) {
        if (leaders.includes(id)) roles.set(id, `Leads ${div.name}`);
        else if (runnersUp.includes(id)) roles.set(id, `${div.name} runner-up`);
        else roles.set(id, div.name);
      }
    });
    wildcards.forEach((id) => roles.set(id, "Wild card"));
    const favourite = [...all].sort((a, b) => (odds.get(b).conference ?? 0) - (odds.get(a).conference ?? 0) || byRank(a, b))[0];
    const fav = favourite && odds.get(favourite);
    const decided = fav?.conference === 1 && fav.status !== "contending";
    const champion = fav
      ? `<div class="picture-champion" data-mood="${decided ? "win" : "neutral"}">${face(favourite)}<span><small>${decided ? "Conference champion" : "Conference champion · favourite"}</small><b>${UI.entrantLinks(entries.get(favourite))}</b></span><span class="picture-champion-odds"><b>${decided ? "Won" : chance(fav.conference)}</b><small>${decided ? "" : "to win"}</small></span></div>`
      : "";
    return `<article class="picture-card"><header class="picture-card-head"><h3>${esc(conf.name)}</h3><span class="muted">${UI.count(all.length, "team")}</span></header>${champion}
      <div class="picture-columns" aria-hidden="true"><span>Seed</span><span></span><span>Team</span><span class="picture-odds">${columns.map(([, label]) => `<span>${label}</span>`).join("")}</span></div>
      ${group("Division leaders", leaders, seeds)}${group(qualifiers > 1 ? "Runners-up and wild cards" : "Wild cards", rest, seeds)}${group("In the hunt", hunt)}${group("Eliminated", out)}</article>`;
  });
  section.classList.add("playoff-picture");
  section.innerHTML = `<div class="panel-head"><div><h2>Playoff picture</h2><p>If the season ended today · chances from ${(projection.iterations || 2000).toLocaleString()} simulated seasons</p></div><span class="chip">Estimated chances</span></div>
    <div class="picture-legend"><span data-mood="win">Clinched</span><span data-mood="neutral">Still alive</span><span data-mood="loss">Eliminated</span></div>
    <div class="picture-cards">${cards.join("")}</div>
    <p class="picture-note">Seeds show where teams would land if the season ended today. Chances come from simulating every remaining game with current Elo and the league's tiebreaks. Clinched and eliminated use mathematical guarantees, and the faces follow them: a win photo for clinched, a loss photo for eliminated, and a neutral photo otherwise.</p>`;
}
