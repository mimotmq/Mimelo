import { assert, integer } from "./db.js";
import { conferenceSchedule } from "./conferences.js";
import { STAGED_LEAGUE, calendarWeeks, easternMidnight, isRotationCalendar } from "../static/js/league-calendar.js";
import { validateRotationLayout, rotationSchedule, rotationWindow } from "./rotation-groups.js";

export function isStagedLeague(c) {
  return c.settings.conferenceLayout?.preset === STAGED_LEAGUE;
}

export function isRotationLeague(c) {
  return isStagedLeague(c) && isRotationCalendar(c.settings.conferenceLayout.calendar);
}

export function validateStagedLayout(layout) {
  if (isRotationCalendar(layout.calendar)) return validateRotationLayout(layout);
  const { calendar, conferences, games } = layout;
  // stagedSchedule builds every fixture up front: bound the quotas before it runs.
  assert(games && ["division", "conference", "cross"].every((k) => Number.isInteger(games[k]) && games[k] >= 0 && games[k] <= 64),
    "Enter 0–64 games per category.");
  assert(calendar && Array.isArray(calendar.weeks) && calendar.weeks.length && calendar.weeks.length <= 64,
    "Enter 1–64 game weeks.");
  assert(calendar.weeks.every((week) => week && ["division", "crossover", "swiss", "makeup"].includes(week.kind)),
    "Choose a schedule type for each week.");
  const weeks = calendarWeeks(calendar);
  assert(weeks.every((week, i) => week.opens < week.closes && (i === 0 || week.opens >= weeks[i - 1].closes)),
    "Game weeks need valid dates in order without overlaps.");
  const makeupWeeks = weeks.filter((week) => week.kind === "makeup");
  assert(makeupWeeks.length <= 1, "Choose one makeup week.");
  const lock = easternMidnight(calendar.seedLock, true);
  const playoffs = easternMidnight(calendar.playoffDay), rain = easternMidnight(calendar.rainDay);
  assert(weeks.at(-1).closes <= lock && lock <= playoffs && playoffs < rain,
    "Set the seed lock, playoff and rain dates after the game weeks.");
  if (!makeupWeeks.length) {
    const makeup = easternMidnight(calendar.makeupStart);
    assert(weeks.at(-1).closes <= makeup && makeup < lock, "Set legacy makeups after the last game week and before the seed lock.");
  }
  assert(["standings", "elo"].includes(calendar.swissOrder), "Choose how to rank teams for Swiss pairings.");
  assert(["conference", "combined"].includes(calendar.playoffMode), "Choose a playoff bracket format.");
  assert(!layout.playoffSeeds && !layout.crossovers.length,
    "Use the week editor for the staged schedule. Playoff seeds are computed from results.");
  const qualifiers = integer(layout.divisionQualifiers, 1, 32);
  const sizes = conferences.map((conference) => conference.divisions.reduce((n, division) => n + division.entries.length, 0));
  const swiss = weeks.filter((week) => week.kind === "swiss");
  assert(swiss.length === games.cross, "Add one Swiss week for each interconference game per pair.");
  if (swiss.length) {
    assert(sizes.length === 2 && sizes[0] === sizes[1] && swiss.length <= sizes[0], "Swiss play needs two equal conferences and enough distinct opponents.");
    if (calendar.swissOrder === "standings") {
      const firstSwiss = swiss[0].week;
      assert(weeks.some((week) => week.week < firstSwiss && (week.kind === "division" ? games.division : week.kind === "crossover" && games.conference)),
        "Put scored fixtures before the first standings-based Swiss week, or start with Elo.");
    }
  }
  for (const [i, conference] of conferences.entries()) {
    assert(conference.divisions.every((division) => division.entries.length >= qualifiers),
      "Each division needs enough teams for its automatic playoff slots.");
    assert(conference.divisions.length * qualifiers + layout.wildcards <= sizes[i],
      "A conference cannot qualify more teams than it has entrants.");
  }
  for (const [kind, count] of [["division", games.division], ["crossover", games.conference]])
    assert(!count || weeks.some((week) => week.kind === kind), "Add weeks for every scheduled matchup type.");
  if (games.division || games.conference) stagedSchedule(layout);
}

function distribute(matches, weeks) {
  const last = Math.max(0, ...matches.map((match) => match.round));
  return matches.map((match) => {
    const week = weeks[Math.floor((match.round - 1) * weeks.length / last)];
    return { ...match, round: week.week, label: week.label };
  });
}

export function stagedSchedule(layout) {
  if (isRotationCalendar(layout.calendar)) return rotationSchedule(layout);
  const weeks = calendarWeeks(layout.calendar);
  const byKind = (kind) => weeks.filter((week) => week.kind === kind);
  const scheduled = [];
  const base = { ...layout, crossovers: [] };
  if (layout.games.division) {
    const division = conferenceSchedule({ ...base, games: { division: layout.games.division, conference: 0, cross: 0 } });
    scheduled.push(...distribute(division, byKind("division")));
  }
  if (layout.games.conference) {
    for (const conference of layout.conferences) {
      const [a, b] = conference.divisions.map((division) => division.entries);
      const count = layout.games.conference;
      let fixtures;
      if (conference.divisions.length === 2 && a.length === b.length) {
        fixtures = Array.from({ length: count }, (_, index) =>
          a.map((entry, seed) => ({ a: entry, b: b[(seed + index + 1) % b.length], round: index + 1 }))).flat();
      } else {
        fixtures = conferenceSchedule({ ...base, conferences: [conference], games: { division: 0, conference: count, cross: 0 } });
      }
      scheduled.push(...distribute(fixtures, byKind("crossover")));
    }
  }
  const size = layout.conferences[0].divisions.reduce((n, division) => n + division.entries.length, 0);
  for (const week of byKind("swiss")) {
    for (let i = 0; i < size; i++) scheduled.push({ round: week.week, a: null, b: null, label: week.label });
  }
  return scheduled.sort((a, b) => a.round - b.round);
}

export function stagedCalendar(c) {
  const calendar = c.settings.conferenceLayout.calendar;
  const playoff = c.settings.useRainDate ? calendar.rainDay : calendar.playoffDay;
  const weeks = calendarWeeks(calendar);
  // Moving the league session to its rain date moves every session fixture.
  if (isRotationCalendar(calendar) && c.settings.useSessionRainDate)
    Object.assign(weeks.at(-1), { opens: easternMidnight(calendar.sessionRainDay), closes: easternMidnight(calendar.sessionRainDay, true) });
  const makeup = weeks.find((week) => week.kind === "makeup");
  const seedLock = easternMidnight(calendar.seedLock, true);
  return {
    weeks,
    makeups: makeup?.opens ?? easternMidnight(calendar.makeupStart),
    makeupCloses: makeup?.closes ?? seedLock,
    seedLock,
    playoffs: { opens: easternMidnight(playoff), closes: easternMidnight(playoff, true) },
  };
}

// The game week a league fixture belongs to, before any makeup move.
export function stagedWeekWindow(c, round) {
  const weeks = stagedCalendar(c).weeks;
  return isRotationLeague(c) ? rotationWindow(weeks, round) : weeks[round - 1];
}

export function stagedFixtureWindow(c, fixture) {
  const calendar = stagedCalendar(c);
  if (fixture.stage !== "league") return calendar.playoffs;
  const week = isRotationLeague(c)
    ? rotationWindow(calendar.weeks, fixture.round)
    : calendar.weeks[fixture.round - 1];
  if (isStagedMakeup(calendar, week, fixture.scheduled))
    return { opens: calendar.makeups, closes: calendar.makeupCloses };
  return week;
}

export function isStagedMakeup(calendar, week, time) {
  return time != null && time >= week.closes && time >= calendar.makeups && time < calendar.makeupCloses;
}

// Minimum-cost bipartite matching. A forbidden edge is costlier than any feasible draw.
export function pairSwissTeams(left, right, previous = []) {
  if (!previous.length) return left.map((row, index) => [row.entry, right[index].entry]);
  const used = new Set(previous.map(({ a, b }) => a + "/" + b));
  const n = left.length;
  const potentialLeft = Array(n + 1).fill(0), potentialRight = Array(n + 1).fill(0);
  const matched = Array(n + 1).fill(0), from = Array(n + 1).fill(0);
  const cost = (a, b) => used.has(a.entry + "/" + b.entry) ? 1e9 : Math.abs(a.pairingValue - b.pairingValue);
  for (let i = 1; i <= n; i++) {
    matched[0] = i;
    const visited = Array(n + 1).fill(false), distances = Array(n + 1).fill(Infinity);
    let column = 0;
    do {
      visited[column] = true;
      const row = matched[column];
      let delta = Infinity, next = 0;
      for (let j = 1; j <= n; j++) {
        if (visited[j]) continue;
        const distance = cost(left[row - 1], right[j - 1]) - potentialLeft[row] - potentialRight[j];
        if (distance < distances[j]) {
          distances[j] = distance;
          from[j] = column;
        }
        if (distances[j] < delta) {
          delta = distances[j];
          next = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (visited[j]) {
          potentialLeft[matched[j]] += delta;
          potentialRight[j] -= delta;
        } else distances[j] -= delta;
      }
      column = next;
    } while (matched[column]);
    do {
      const prior = from[column];
      matched[column] = matched[prior];
      column = prior;
    } while (column);
  }
  const pairs = Array(n);
  for (let j = 1; j <= n; j++) {
    const a = left[matched[j] - 1], b = right[j - 1];
    assert(!used.has(a.entry + "/" + b.entry), "No Swiss draw avoids every rematch.");
    pairs[matched[j] - 1] = [a.entry, b.entry];
  }
  return pairs;
}
