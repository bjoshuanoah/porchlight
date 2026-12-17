// PORCH-234: the left panel's tab-of-record derivation, ONE production
// form for both riders — the surface's mount (the entry default) and the
// deep-link echo. The reported defect: the echo re-derived the all-false
// route props (the plain /agent landing) as the projects tab and reverted
// the member's own conversations-tab click, so the first click only
// flashed and a second was required. The choreography lives beside these
// helpers in agent.jsx: selectPanel arms the click with the landing key
// the navigate itself produces (propsKeyOfTab), and the echo yields when
// the landed key is that armed landing — genuine external prop changes
// still derive (the deep links seed their tab; the projects default
// carries on entry).

/** The route-prop class of record ("boolean|boolean|boolean"): the class
 * the deep-link echo sees, keyed the same way on both ends. */
export function propsKeyOf(workspaceActive, jobsActive, projectsActive) {
  return `${Boolean(workspaceActive)}|${Boolean(jobsActive)}|${Boolean(projectsActive)}`;
}

/** The landing class of a tab selection: the route props the tab's own
 * navigate produces — the conversations home base lands the plain
 * /agent class (all-false). */
export function propsKeyOfTab(tab) {
  return propsKeyOf(tab === "workspace", tab === "jobs", tab === "projects");
}

/** The tab of record for a landed class: the deep links seed their own
 * tab; every other class (including the plain /agent landing) derives the
 * projects tab — the entry default of record (the promoted main tab, the
 * Dec 16 reshape). */
export function panelTabOfProps(workspaceActive, jobsActive, _projectsActive) {
  if (workspaceActive) return "workspace";
  if (jobsActive) return "jobs";
  return "projects";
}
