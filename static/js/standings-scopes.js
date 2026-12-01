export function scopedStandings(overall, entries) {
  const included = new Set(entries);
  const rows = [];
  let tied = false;
  for (const row of overall) {
    tied = tied && Boolean(row.tiedWithPrevious);
    if (!included.has(row.entry)) continue;
    rows.push({ ...row, position: rows.length + 1, tiedWithPrevious: tied });
    tied = true;
  }
  return rows;
}

export function conferenceViews(overall, { conferences, divisions }) {
  const separateDivisions = divisions.filter((division) => !conferences.some((conference) => conference.label === division.label));
  const sectionViews = [...conferences, ...separateDivisions].map((section, index) => ({
    value: `section-${index}`, label: section.label, tables: [section],
  }));
  return [
    { value: "overall", label: "Overall league", tables: [{ label: "Overall league", rows: overall }] },
    { value: "conferences", label: "All conferences", tables: conferences },
    ...(separateDivisions.length ? [{ value: "divisions", label: "All divisions", tables: divisions }] : []),
    ...sectionViews,
  ];
}

export function conferenceStandings(layout, overall, fixtures = []) {
  const conferences = [], divisions = [];
  for (const conference of layout.conferences) {
    const sections = conference.divisions.map((division) => {
      const entries = new Set(division.entries);
      const rows = scopedStandings(overall, entries);
      const season = fixtures.filter((f) => f.stage === "league" && (entries.has(f.a) || entries.has(f.b)));
      if (rows.length && !rows[1]?.tiedWithPrevious && season.length && season.every((f) => f.status === "completed"))
        rows[0].divisionWinner = true;
      return {
        name: division.name,
        label: division.name === conference.name ? division.name : `${conference.name} · ${division.name}`,
        rows,
      };
    });
    const winners = new Set(sections.flatMap(({ rows }) => rows.filter((row) => row.divisionWinner).map((row) => row.entry)));
    conferences.push({
      name: conference.name,
      label: conference.name,
      rows: scopedStandings(overall, conference.divisions.flatMap((division) => division.entries))
        .map((row) => ({ ...row, divisionWinner: winners.has(row.entry) })),
    });
    divisions.push(...sections);
  }
  return { conferences, divisions };
}
