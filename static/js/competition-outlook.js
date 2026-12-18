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
  }
  // Leagues keep their title race in its own tab; other formats show it on the overview.
  const host = document.querySelector(c.kind === "league" && document.querySelector("#cp-outlook") ? "#cp-outlook" : "#cp-overview");
  if (section.parentElement !== host) host.id === "cp-overview" ? host.append(section) : host.prepend(section);
  renderOutlookBody(c, section);
  if (c.kind === "league") renderPlayoffChances(c, host);
}
function renderOutlookBody(c, section) {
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
  section.classList.remove("playoff-picture");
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
  section.innerHTML = `<div class="panel-head"><div><h2>${league ? (c.settings.playoffs ? "Playoff race" : "Title race") : "Competition outlook"}</h2><p>Updated from accepted results and current Elo</p></div><span class="chip">Estimated chances</span></div><div class="competition-outlook-scroll"><table><thead><tr><th>${c.format === "doubles" ? "Pair" : "Player"}</th><th>Win title</th>${projection.qualification_label ? `<th>${qualifier}</th>` : ""}</tr></thead><tbody>${rows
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
// A value is settled when every team is certainly in or certainly out.
const settled = (values) => values.every((v) => v == null || v === 0 || v === 1);
function faceFor(c, status) {
  const { esc } = UI,
    projection = c.projection,
    entries = new Map(c.entries.map((e) => [e.id, e]));
  return (id) => {
    const mood = projection.faces?.[id]?.slot || MOODS[status(id)] || "neutral";
    const people = projection.faces?.[id]?.people ||
      (entries.get(id)?.players || []).map((p) => ({ name: p.name, photo: p.photo }));
    const shown = people.length ? people : [{ name: entries.get(id)?.name || "?" }];
    return `<span class="picture-face" data-mood="${mood}" data-count="${shown.length}" aria-hidden="true">${shown
      .map((p) => p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : UI.avatar(p.name, "picture-initials"))
      .join("")}</span>`;
  };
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
  // Published seeds are the real playoff field; before that the projection decides.
  const fixedSeeds = layout.playoffSeeds || null;
  const field = fixedSeeds ? new Set(fixedSeeds) : null;
  const status = (id) => {
    const row = odds.get(id);
    if (row?.status === "champion") return "champion";
    if (field) return field.has(id) ? "qualified" : "eliminated";
    return row?.status || "contending";
  };
  const playoffOut = (id) => field?.has(id) && odds.get(id)?.status === "eliminated";
  const face = faceFor(c, (id) => (playoffOut(id) ? "eliminated" : status(id)));
  const single = layout.conferences.every((conf) => conf.divisions.length === 1);
  const qualifiers = Math.max(1, layout.divisionQualifiers || 1);
  const rows = [...odds.values()];
  // Show only the races that are still open; settled ones appear as tags.
  const columns = [
    ["qualification", "Playoffs"],
    ...(single ? [["division", "Conf. winner"]] : [["division", "Division"], ["top_seed", "No. 1 seed"]]),
    ["title", "Title"],
  ].filter(([key]) => !settled(rows.map((row) => row[key])))
    // Once the field is set, title odds live in the playoff chances table instead.
    .filter(([key]) => key !== "title" || !rows.some((row) => row.reach));
  const roles = new Map();
  const team = (id, seed) => {
    const row = odds.get(id), state = status(id), r = record.get(id) || {};
    const mood = playoffOut(id) ? "loss" : MOODS[state] || "neutral";
    const cell = ([key, label]) => {
      const value = row[key];
      const fixed = key === "qualification" && state === "qualified" ? "clinched"
        : state === "eliminated" || (key === "title" && playoffOut(id)) ? "out"
        : state === "champion" && key === "title" ? "clinched" : null;
      const shown = fixed === "clinched" ? 1 : fixed === "out" ? 0 : value ?? 0;
      return `<span class="picture-odd" data-key="${key}" style="--p:${shown.toFixed(3)}"><b>${chance(value, fixed)}</b><small>${label}</small></span>`;
    };
    const tag = playoffOut(id) ? "Out of playoffs" : state === "champion" ? "Champion" : MOOD_LABELS[mood];
    return `<li class="picture-row" data-mood="${mood}">
      <span class="picture-seed">${seed ?? ""}</span>${face(id)}
      <span class="picture-team"><span class="picture-name">${UI.entrantLinks(entries.get(id))}</span>
      <span class="picture-meta"><span class="picture-record">${r.w ?? 0}-${r.l ?? 0}${r.d ? "-" + r.d : ""}</span>${roles.has(id) ? `<span class="picture-role">${esc(roles.get(id))}</span>` : ""}${mood !== "neutral" ? `<span class="picture-tag" data-mood="${mood}">${tag}</span>` : ""}</span></span>
      ${columns.length ? `<span class="picture-odds" style="--cols:${columns.length}">${columns.map(cell).join("")}</span>` : ""}</li>`;
  };
  const group = (title, ids, seeds) => ids.length
    ? `<section class="picture-group"><h4>${esc(title)}</h4><ol class="picture-list">${ids.map((id) => team(id, seeds?.get(id))).join("")}</ol></section>`
    : "";
  const globalSeeds = fixedSeeds ? new Map(fixedSeeds.map((id, i) => [id, i + 1])) : null;
  const cards = layout.conferences.map((conf) => {
    const divisionIds = conf.divisions.map((div) => div.entries.filter((id) => odds.has(id)).sort(byRank));
    const all = divisionIds.flat().sort(byRank);
    let leaders, rest, hunt, out, seeds;
    if (field) {
      const inField = all.filter((id) => field.has(id));
      leaders = divisionIds.map((ids) => ids.find((id) => field.has(id))).filter(Boolean);
      leaders.sort((a, b) => globalSeeds.get(a) - globalSeeds.get(b));
      rest = inField.filter((id) => !leaders.includes(id)).sort((a, b) => globalSeeds.get(a) - globalSeeds.get(b));
      hunt = [];
      out = all.filter((id) => !field.has(id));
      seeds = globalSeeds;
    } else {
      out = all.filter((id) => status(id) === "eliminated");
      const alive = (ids) => ids.filter((id) => !out.includes(id));
      leaders = divisionIds.map((ids) => alive(ids)[0]).filter(Boolean).sort(byRank);
      const runnersUp = qualifiers > 1
        ? divisionIds.flatMap((ids) => alive(ids).filter((id) => !leaders.includes(id)).slice(0, qualifiers - 1))
        : [];
      const taken = new Set([...leaders, ...runnersUp]);
      // Clinched teams always hold a playoff place, then the best records fill the rest.
      const open = Math.max(0, (layout.wildcards || 0));
      const candidates = alive(all).filter((id) => !taken.has(id))
        .sort((a, b) => Number(status(b) === "qualified") - Number(status(a) === "qualified") || byRank(a, b));
      const wildcards = candidates.slice(0, Math.max(open, candidates.filter((id) => status(id) === "qualified").length));
      wildcards.forEach((id) => taken.add(id));
      rest = [...runnersUp, ...wildcards].sort(byRank);
      hunt = alive(all).filter((id) => !taken.has(id));
      seeds = new Map([...leaders, ...rest].map((id, i) => [id, i + 1]));
      runnersUp.forEach((id) => roles.set(id, "Runner-up"));
    }
    conf.divisions.forEach((div, j) => {
      for (const id of divisionIds[j]) if (!roles.has(id) && !single) roles.set(id, div.name);
    });
    if (!single) leaders.forEach((id) => roles.set(id, `Leads ${conf.divisions.find((d) => d.entries.includes(id))?.name}`));
    return `<article class="picture-card" data-odds="${columns.length}"><header class="picture-card-head"><h3>${esc(conf.name)}</h3><span class="muted">${UI.count(all.length, "team")}</span></header>
      <div class="picture-columns" aria-hidden="true"${columns.length ? "" : " hidden"}><span>Seed</span><span></span><span>Team</span><span class="picture-odds" style="--cols:${columns.length}">${columns.map(([, label]) => `<span>${label}</span>`).join("")}</span></div>
      ${group(conf.divisions.length === 1 ? "Conference leader" : "Division leaders", leaders, seeds)}${group(conf.divisions.length === 1 ? "Playoff places" : !layout.wildcards ? "Division qualifiers" : qualifiers > 1 ? "Runners-up and wild cards" : "Wild cards", rest, seeds)}${group("In the hunt", hunt)}${group(field ? "Missed the playoffs" : "Eliminated", out)}</article>`;
  });
  section.classList.add("playoff-picture");
  section.innerHTML = `<div class="panel-head"><div><h2>Playoff picture</h2><p>${field ? "Final regular-season seeds" : "If the season ended today"}</p></div><span class="chip">Estimated chances</span></div>
    <div class="picture-cards">${cards.join("")}</div>
    <p class="picture-note">Estimated from ${(projection.iterations || 2000).toLocaleString()} simulations using current Elo and the league's tiebreaks.</p>`;
}
function roundName(left) {
  const [long, short] = left === 1 ? ["Champion", "Win"] : left === 2 ? ["Final", "Final"]
    : left === 4 ? ["Semi-finals", "SF"] : left === 8 ? ["Quarter-finals", "QF"] : [`Last ${left}`, `L${left}`];
  return `<abbr title="${long}"><span class="round-long">${long}</span><span class="round-short" aria-hidden="true">${short}</span></abbr>`;
}
// Each playoff team's chance of reaching every remaining round, separate from the picture.
export function renderPlayoffChances(c, host) {
  let section = document.querySelector("#playoff-chances");
  const projection = c.projection,
    rows = (projection?.rows || []).filter((row) => row.reach?.some((v) => v > 0) ||
      (c.settings.conferenceLayout?.playoffSeeds || c.regularSeasonQualifiers || []).includes(row.entry));
  const rounds = rows.find((row) => row.reach)?.reach.length || 0;
  if (!projection?.available || !c.settings.playoffs || !rounds || !rows.length) {
    section?.remove();
    return;
  }
  if (!section) {
    section = document.createElement("section");
    section.id = "playoff-chances";
    section.className = "panel playoff-chances";
  }
  host.append(section);
  const entries = new Map(c.entries.map((e) => [e.id, e]));
  // Drop rounds every remaining team is already sure to reach.
  const shown = Array.from({ length: rounds }, (_, k) => k)
    .filter((k) => k === rounds - 1 || rows.some((row) => row.status !== "eliminated" && row.reach[k] < 1));
  const out = (row) => row.status === "eliminated";
  const sorted = [...rows].sort((a, b) => Number(out(a)) - Number(out(b)) ||
    b.title - a.title || (b.reach.at(-2) ?? 0) - (a.reach.at(-2) ?? 0) || a.entry - b.entry);
  const face = faceFor(c, (id) => (rows.find((row) => row.entry === id)?.status === "eliminated" ? "eliminated" : "qualified"));
  const cell = (row, k) => {
    const value = row.reach[k];
    if (out(row)) return `<td class="muted">—</td>`;
    return `<td><span class="picture-odd" style="--p:${value.toFixed(3)}"><b>${chance(value, value === 1 ? "clinched" : null)}</b></span></td>`;
  };
  section.innerHTML = `<div class="panel-head"><div><h2>Playoff chances</h2><p>Chance of reaching each round</p></div><span class="chip">Estimated chances</span></div>
    <div class="competition-outlook-scroll"><table class="playoff-chances-table"><thead><tr><th>${c.format === "doubles" ? "Pair" : "Player"}</th>${shown.map((k) => `<th>${roundName(2 ** (rounds - 1 - k))}</th>`).join("")}</tr></thead><tbody>${sorted
      .map((row) => `<tr data-out="${out(row)}"><td><span class="playoff-chances-team">${face(row.entry)}<span>${UI.entrantLinks(entries.get(row.entry))}${out(row) ? '<span class="picture-tag" data-mood="loss">Knocked out</span>' : ""}</span></span></td>${shown.map((k) => cell(row, k)).join("")}</tr>`)
      .join("")}</tbody></table></div>`;
}
