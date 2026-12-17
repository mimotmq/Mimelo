import { assert } from "./db.js";
import { calendarWeeks, easternMidnight } from "../static/js/league-calendar.js";

// Twenty doubles teams: two conferences, each with divisions A and B of five.
// Gameweek 1 is a round robin inside each division and fixes ranks 1-5. In
// each of Gameweeks 2-6 every conference plays two standard groups, and the
// four teams of one rank (one per division) form the Swiss group. Gameweek 7
// is one session where each Major duo meets a Minor duo.
export const DIVISION_SIZE = 5;
export const ROTATION_GAMES = { division: 8, conference: 10, cross: 4 };
const WEEK_KINDS = ["division", "groups", "groups", "groups", "groups", "groups", "makeup", "session"];

// Ranks per standard group as [division A ranks, division B ranks].
export const STANDARD_GROUPS = [
  [[[2, 3], [4, 5]], [[4, 5], [2, 3]]],
  [[[1, 4], [3, 5]], [[3, 5], [1, 4]]],
  [[[1, 5], [2, 4]], [[2, 4], [1, 5]]],
  [[[1, 3], [2, 5]], [[2, 5], [1, 3]]],
  [[[1, 2], [3, 4]], [[3, 4], [1, 2]]],
];

// Four teams on two courts: the first round pairs 0v1 and 2v3.
const FOUR_TEAM_ROUNDS = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];

export function validateRotationLayout(layout) {
  const { calendar, conferences, games } = layout;
  assert(conferences.length === 2 && conferences.every((conference) => conference.divisions.length === 2 &&
    conference.divisions.every((division) => division.entries.length === DIVISION_SIZE)),
  "Rotating groups need two conferences, each with two divisions of five teams.");
  assert(Array.isArray(calendar.weeks) && calendar.weeks.length === WEEK_KINDS.length &&
    calendar.weeks.every((week, index) => week?.kind === WEEK_KINDS[index]),
  "Rotating groups need Gameweek 1, five group weeks, a bye week and the league session, in that order.");
  const weeks = calendarWeeks(calendar);
  assert(weeks.every((week, i) => week.opens < week.closes && (i === 0 || week.opens >= weeks[i - 1].closes)),
    "Game weeks need valid dates in order without overlaps.");
  const session = calendar.weeks.at(-1);
  assert(session.start === session.end, "The league session is one day.");
  const rain = easternMidnight(calendar.sessionRainDay);
  const playoffs = easternMidnight(calendar.playoffDay), playoffRain = easternMidnight(calendar.rainDay);
  assert(weeks.at(-1).closes <= rain && rain < playoffs && playoffs < playoffRain,
    "Set the session rain date, then the playoff day and its rain date.");
  assert(Object.entries(ROTATION_GAMES).every(([key, count]) => games[key] === count),
    "Rotating groups play 8 division, 10 conference and 4 Swiss games per team.");
  assert(["conference", "combined"].includes(calendar.playoffMode), "Choose a playoff bracket format.");
  assert(!layout.playoffSeeds && !layout.crossovers.length,
    "Rotating groups set every fixture. Playoff seeds are computed from results.");
  const qualifiers = layout.divisionQualifiers;
  assert(Number.isInteger(qualifiers) && qualifiers >= 1 && qualifiers <= DIVISION_SIZE,
    "Each division needs enough teams for its automatic playoff slots.");
  assert(Number.isInteger(layout.wildcards) && 2 * qualifiers + layout.wildcards <= 2 * DIVISION_SIZE,
    "A conference cannot qualify more teams than it has entrants.");
}

// Circle method; with five teams one sits out each round.
function roundRobin(ids) {
  const seats = ids.length % 2 ? [...ids, null] : [...ids];
  const pairs = [];
  for (let round = 0; round < seats.length - 1; round++) {
    for (let i = 0; i < seats.length / 2; i++) {
      const a = seats[i], b = seats[seats.length - 1 - i];
      if (a && b) pairs.push([a, b]);
    }
    seats.splice(1, 0, seats.pop());
  }
  return pairs;
}

const typeOf = ([ca, da], [cb, db]) => ca !== cb ? "swiss" : da === db ? "division" : "conference";

// Each placeholder names its sides by [conference, division, rank].
export function rotationSchedule(layout) {
  const weeks = calendarWeeks(layout.calendar);
  const fixtures = [];
  for (const [c, conference] of layout.conferences.entries())
    for (const [d, division] of conference.divisions.entries())
      for (const [a, b] of roundRobin(division.entries))
        fixtures.push({ round: 1, label: `${weeks[0].label} · ${conference.name} ${division.name}`, a, b,
          slot: { type: "division" } });
  const groupFixtures = (week, label, members) => {
    for (const pairs of FOUR_TEAM_ROUNDS)
      for (const [x, y] of pairs)
        fixtures.push({ round: week.week, label: `${week.label} · ${label}`, a: null, b: null,
          slot: { type: typeOf(members[x], members[y]), a: members[x], b: members[y] } });
  };
  for (const [index, groups] of STANDARD_GROUPS.entries()) {
    const week = weeks[index + 1];
    for (const [c, conference] of layout.conferences.entries())
      for (const [g, [ranksA, ranksB]] of groups.entries())
        groupFixtures(week, `${conference.name} group ${g + 1}`,
          [...ranksA.map((rank) => [c, 0, rank]), ...ranksB.map((rank) => [c, 1, rank])]);
    // Gameweek 2 is the rank 1 Swiss group, Gameweek 6 is rank 5.
    groupFixtures(week, "Swiss group", [[0, 0, index + 1], [0, 1, index + 1], [1, 0, index + 1], [1, 1, index + 1]]);
  }
  // Session group n is Major duo n (sides A and B) with a drawn Minor duo (C and D).
  const session = weeks.at(-1);
  for (const [round, pairs] of FOUR_TEAM_ROUNDS.entries())
    for (let duo = 1; duo <= DIVISION_SIZE; duo++)
      for (const [x, y] of pairs)
        fixtures.push({ round: session.week, label: `${session.label} · Round ${round + 1}`, a: null, b: null,
          sessionRound: round + 1, slot: { type: round ? "swiss" : "conference", duo, sides: ["ABCD"[x], "ABCD"[y]] } });
  return fixtures;
}

export const isGroupSlot = (slot) => Array.isArray(slot?.a);

// GW1 makeups may be played until the next gameweek opens.
export function rotationWindow(weeks, round) {
  return round === 1 ? { ...weeks[0], closes: weeks[1].opens } : weeks[round - 1];
}

export const DEFAULT_COURTS = 10;

// Court and wave for every session fixture. Each round has every team once, so
// splitting a round into waves of at most `courts` games never books a team
// twice in a wave, and Round 3 always comes last.
export function sessionCourts(fixtures, courts = DEFAULT_COURTS) {
  const plan = [];
  let wave = 0;
  for (const round of [1, 2, 3]) {
    const games = fixtures.filter((f) => f.session_round === round).sort((a, b) => a.id - b.id);
    for (let start = 0; start < games.length; start += courts) {
      wave++;
      games.slice(start, start + courts).forEach((f, index) => plan.push({ id: f.id, wave, court: index + 1 }));
    }
  }
  return plan;
}

// Major duo n meets a Minor duo of similar standing, never the Minor duo n it met in its Swiss group.
export function drawSessionDuos(majorValues, minorValues, pair) {
  const left = majorValues.map((pairingValue, i) => ({ entry: i + 1, pairingValue }));
  const right = minorValues.map((pairingValue, i) => ({ entry: i + 1, pairingValue }));
  const sameRank = left.map(({ entry }) => ({ a: entry, b: entry }));
  return pair(left, right, sameRank).map(([, minor]) => minor);
}
