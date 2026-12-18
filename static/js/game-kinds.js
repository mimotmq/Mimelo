// Shared by the server and the browser. Team kinds record a catalog team for
// each side, whose overall shifts expected results; draw kinds allow ties.
export const TEAM_KINDS = ["fc", "madden"];
export const DRAW_KINDS = ["fc", "madden"];
export const isTeamKind = (kind) => TEAM_KINDS.includes(kind);
export const hasDraws = (kind) => DRAW_KINDS.includes(kind);

export const KIND_RULES = {
  fc: {
    // One goal is one scoring unit.
    marginUnit: 1,
    blowout: 3,
    strengthPerOverall: 20,
    // Prior draw rate used before a game has its own history.
    drawPrior: 0.2,
    categories: ["men", "women"],
    drawLabel: "D",
    drawName: "Draw",
  },
  madden: {
    // A touchdown and extra point; field goals count as part of a unit.
    marginUnit: 7,
    blowout: 21,
    strengthPerOverall: 20,
    drawPrior: 0.02,
    categories: ["current", "all-time", "classic", "pro-bowl"],
    drawLabel: "T",
    drawName: "Tie",
  },
};

export const CATEGORY_LABELS = {
  men: "Men",
  women: "Women",
  current: "Current",
  "all-time": "All-Time",
  classic: "Classic",
  "pro-bowl": "Pro Bowl",
};

export const teamCategories = (kind) => KIND_RULES[kind]?.categories || [];
export const categoryLabel = (category) =>
  CATEGORY_LABELS[category] ||
  String(category || "").replace(/(^|[-\s])\w/g, (c) => c.toUpperCase());
export const drawLabel = (kind) => KIND_RULES[kind]?.drawLabel || "D";
export const drawName = (kind) => KIND_RULES[kind]?.drawName || "Draw";

// Elo margin multiplier for score-per-side games. A one-unit win is 1.15,
// three units 1.30, capped at 1.6. Madden scales by touchdowns so a 7-point
// game counts like a one-goal football match.
export function scoreMargin(kind, a, b) {
  const unit = KIND_RULES[kind]?.marginUnit || 1;
  return Math.min(1.6, 1 + Math.log2(1 + Math.abs(a - b) / unit) * 0.15);
}

export const teamStrength = (kind, overalls) =>
  isTeamKind(kind) && overalls
    ? (overalls[0] - overalls[1]) * KIND_RULES[kind].strengthPerOverall
    : 0;
