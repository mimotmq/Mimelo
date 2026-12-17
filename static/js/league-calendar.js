export const STAGED_LEAGUE = "staged-swiss";
export const DEFAULT_STANDINGS = ["pct", "points_difference", "points_for"];
export const UVA_CALENDAR = {
  weeks: [
    { kind: "division", start: "2027-02-01", end: "2027-02-07" },
    { kind: "crossover", start: "2027-02-08", end: "2027-02-14" },
    { kind: "crossover", start: "2027-02-15", end: "2027-02-21" },
    { kind: "crossover", start: "2027-02-22", end: "2027-02-28" },
    { kind: "swiss", start: "2027-03-01", end: "2027-03-05" },
    { kind: "crossover", start: "2027-03-15", end: "2027-03-21" },
    { kind: "crossover", start: "2027-03-22", end: "2027-03-28" },
    { kind: "crossover", start: "2027-03-29", end: "2027-04-04" },
    { kind: "makeup", start: "2027-04-05", end: "2027-04-11" },
    { kind: "division", start: "2027-04-12", end: "2027-04-18" },
    { kind: "swiss", start: "2027-04-19", end: "2027-04-23" },
  ],
  makeupStart: "2027-04-05",
  seedLock: "2027-04-23",
  playoffDay: "2027-04-25",
  rainDay: "2027-05-02",
  swissOrder: "standings",
  playoffMode: "conference",
};

// 20 teams: GW1 division round robins, five weeks of four-team groups, a bye
// week for makeups, then one league-wide session before a combined playoff.
export const ROTATION_GROUPS = "rotation-groups";
export const ROTATION_CALENDAR = {
  template: ROTATION_GROUPS,
  weeks: [
    { kind: "division", start: "2027-02-01", end: "2027-02-07" },
    { kind: "groups", start: "2027-03-15", end: "2027-03-21" },
    { kind: "groups", start: "2027-03-22", end: "2027-03-28" },
    { kind: "groups", start: "2027-03-29", end: "2027-04-04" },
    { kind: "groups", start: "2027-04-05", end: "2027-04-11" },
    { kind: "groups", start: "2027-04-12", end: "2027-04-18" },
    { kind: "makeup", start: "2027-04-19", end: "2027-04-25" },
    { kind: "session", start: "2027-04-28", end: "2027-04-28" },
  ],
  sessionRainDay: "2027-04-29",
  seedLock: "2027-04-29",
  playoffDay: "2027-05-01",
  rainDay: "2027-05-02",
  swissOrder: "standings",
  playoffMode: "combined",
};
export const isRotationCalendar = (calendar) => calendar?.template === ROTATION_GROUPS;

const east = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });
export function easternMidnight(day, following = false) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const utc = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== day) return NaN;
  const midnight = utc + (following ? 86400000 : 0);
  const offset = east.formatToParts(midnight + 5 * 3600000).find((part) => part.type === "timeZoneName").value.slice(3);
  return Date.parse(new Date(midnight).toISOString().slice(0, 10) + "T00:00:00" + offset);
}

export function calendarWeeks(calendar) {
  if (isRotationCalendar(calendar)) {
    let gameweek = 0;
    return calendar.weeks.map(({ kind, start, end }, index) => ({
      week: index + 1, kind,
      label: kind === "makeup" ? "Bye week" : "Gameweek " + ++gameweek,
      opens: easternMidnight(start), closes: easternMidnight(end, true),
    }));
  }
  const counts = { division: 0, crossover: 0, swiss: 0 };
  const labels = { division: "Division play", crossover: "Conference crossover", swiss: "Swiss round" };
  return calendar.weeks.map(({ kind, start, end }, index) => ({
    week: index + 1, kind, label: kind === "makeup" ? "Makeup week" : labels[kind] + " " + ++counts[kind],
    opens: easternMidnight(start), closes: easternMidnight(end, true),
  }));
}
