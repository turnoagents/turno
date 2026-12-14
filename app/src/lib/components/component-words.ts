import i18n from "@/i18n";

/**
 * The build's own words for the components an Admin screen lists.
 *
 * A title is the build's and is translated unconditionally. A description is edited on the
 * component's page, so it is translated only while it still matches the sentence this build ships:
 * once somebody writes their own, the screen shows theirs, in whatever language they wrote it.
 */
const TITLES: Record<string, string> = {
  showAreaChart: "Area chart",
  showBarChart: "Bar chart",
  showLineChart: "Line chart",
  showPieChart: "Donut chart",
  showProgress: "Progress against target",
  showRecord: "Record",
  showMetrics: "Headline figures",
  showChecklist: "Checklist",
  showNotice: "Notice",
  showTable: "Data table",
  showQuote: "Quotation",
  showActivityReport: "Activity report",
};

const DESCRIPTIONS: Record<string, string> = {
  showAreaChart:
    "The same as showLineChart with the area under each line filled. Use for volume or accumulation rather than for a rate.",
  showBarChart:
    "Show values as a bar chart. Use when comparing a handful of named things, teams, months, categories. Not for a trend over time, which is showLineChart. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
  showLineChart:
    "Show one or more series over an ordered axis, usually time. Every series must have one value per label.",
  showPieChart:
    "Show how a whole is divided, as a donut with a legend. Use only when the parts sum to something meaningful, and prefer a bar chart above about six slices. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
  showProgress:
    "Show values against their targets as progress bars. Use for 'are we there yet' questions, budget spent against budget, done against planned. A point may link to the page its figure came from, such as the record or the search, when you have that address; never make one up.",
  showRecord:
    "Show one thing and its fields, an order, a person, a ticket. Use when there are several fields worth reading side by side; a fact or two about it belong in a Markdown reply.",
  showMetrics:
    "Show up to six headline figures, each with an optional movement. Use for figures somebody reads at a glance, not for a written summary. A figure may link to the page it came from, such as the record or the report, when you have that address; never make one up.",
  showChecklist:
    "Show the tasks or steps of a piece of work and which are finished, such as a release plan or an onboarding list. Only for work somebody ticks off. Not for presenting information: findings, options, recommendations and ordinary lists of points belong in a Markdown reply. The person cannot tick these here, so do not use it to ask for anything.",
  showNotice:
    "Show a distinct actionable alert needing the person's attention, such as a failed scheduled task requiring intervention or a new issue blocking their work. Also use when the person explicitly asks for a notice card. Answer ordinary questions, explanations, summaries, recommendations and short lists directly in Markdown, including important emails or deadlines. Importance, a caveat or several paragraphs alone does not justify a notice. Do not use this to wrap or repeat a routine answer. Body and supporting points support Markdown.",
  showTable:
    "Show a sortable table to compare records, plans, or other structured facts. Use when there are enough rows or fields that a Markdown list would be hard to compare. Supply up to eight columns and 100 rows, with exactly one cell per column. Use numbers for quantities so sorting is numeric. Show only data you have; do not invent rows.",
  showQuote:
    "Show a quotation with its attribution. Use when the exact words matter, something a person said, or a line from a document you were given.",
  showActivityReport:
    "Show what this deployment has actually been doing, read from its own records rather than from anything you know. Use for 'what have the Bots been up to' and 'what has been refused'. You choose the report and the period; the figures are read for you and you will not see them.",
};

export function componentTitle(name: string, title: string): string {
  return name in TITLES ? i18n.t(TITLES[name]) : title;
}

export function componentDescription(
  name: string,
  description: string | null,
): string | null {
  if (description === null) return null;
  return DESCRIPTIONS[name] === description
    ? i18n.t(DESCRIPTIONS[name])
    : description;
}
