// The Member area's app roster (#4184) — the ONE definition of the
// shared/personal split, consumed by the Member index page
// (views/MemberView.vue). The sidebar does NOT read it: since #4198 its nav is
// a single top-level "Member" link, because a per-app sub-nav duplicated these
// cards and swamped the nav (components/sidebar/Sidebar.vue:192-196). This
// header claimed both consumers until #4842 checked and corrected it.
// The operator ratified this classification verbatim on #3617;
// a hardcoded list is the sanctioned shape here (a per-app `scope` metadata
// field was explicitly ruled out of scope for ~12 apps).
//
// `route` is the path suffix under `/member/<section>/`; `icon` is an
// asset-manager key; `person` (personal apps only) is the human note on the
// intended user and stays out of the UI (#4198: the operator asked that user
// annotations not appear on cards or in the sidebar); `owner` is the machine
// key — the aspirant username the app belongs to.
//
// #4331 changed what the personal group MEANS. It was documented as "an IA
// grouping, not a permission"; the operator reported that Robert, logged in on
// /member, saw all five personal apps when he should see only his own. Personal
// is now a visibility boundary: `visiblePersonalApps()` below is what the index
// renders.
//
// `owner` is not invented here — four of the six are executable facts in
// `aspirant-server` `server/routes.go`, where the owner gate is
// `handlers.ValidateUserOrAdmin(<const>)`:
//   jobsOwnerUsername    = "vinoly"  (routes.go:19, gate at :245-246)
//   pushupsOwnerUsername = "robert"  (routes.go:25, gate at :235-237)
//   situpsOwnerUsername  = "robert"  (#7993; same robert+Admin gate as pushups)
//   luddeOwnerUsername   = "jenny"   (routes.go:33, gate at :198-201)
//   invoicesOwnerUsername = "vinoly" (system_3 #8367, #8633; one gate on the
//                                     whole /invoicing group, vinoly + Admin)
//   ChristmasPlayerUsername = "vinoly" (system_3 #13666; Play's routes are
//                                     vinoly + Admin, Control's Admin only)
// Värdeutlåtande has no username gate (per-user scoped inside the commander
// service by `owner_user_id`) and Den Stökiga Väggen has no server surface at
// all; both are `jenny` by the operator's #3617 rulings.
//
// THIS FILTER IS NOT ACCESS CONTROL. `user_name` comes from localStorage, which
// the user can edit; the boundary that matters is the server gate above, which
// 403s a non-owner whatever the client renders. What the filter removes is the
// visibility leak — cards advertising other people's apps — not the data.

export const SHARED_APPS = [
  { title: 'Files', description: 'Upload, download, and share files.', route: 'files', icon: 'files_icon' },
  { title: 'Message Board', description: 'Leave messages for the crew.', route: 'message-board', icon: 'message_board_icon' },
  { title: 'Translator', description: 'Translate text between languages', route: 'translator', icon: 'translator_icon' },
  { title: 'Goal Trees', description: 'Plan and track your goals', route: 'goals', icon: 'goal_trees_icon' },
  { title: 'Remarkable PDFs', description: 'Generate PDFs for your Remarkable tablet', route: 'remarkable-pdfs', icon: 'home_icon' },
  { title: 'Scratchpad', description: 'A personal note that syncs live across your devices', route: 'scratchpad', icon: 'scratchpad_icon' },
];

export const PERSONAL_APPS = [
  { title: 'Ludde Meal Tracker', description: "Track Ludde's meals. Bonus analytics included.", route: 'ludde-analytics', icon: 'ludde_meal_tracker_icon', person: 'sister (Ludde)', owner: 'jenny' },
  { title: 'Den Stökiga Väggen', description: 'Om bara någon kunde bringa ordning i kaoset...', route: '30-year-gift', icon: '30year_gift_icon', person: 'sister Jenny', owner: 'jenny' },
  { title: 'Värdeutlåtande', description: 'Fyll i värdeutlåtanden från PDF-underlag', route: 'valuation-statement', icon: 'vardeutlatande_icon', person: 'sister (värdering)', owner: 'jenny' },
  { title: 'Pappas pushups', description: '60 dagars utmaning — 1000 armhävningar', route: 'pappas-pushups', icon: 'pushups_icon', person: 'father', owner: 'robert' },
  { title: 'Pappas sit-ups', description: '57 dagar — 60 situps om dagen', route: 'pappas-sit-ups', icon: 'situps_icon', person: 'father', owner: 'robert' },
  { title: 'Jobs', description: 'Berlin part-time English-job feed across scraped boards', route: 'jobs', icon: 'jobs_icon', person: 'Viktor', owner: 'vinoly' },
  { title: 'Invoices', description: 'Record payments and issue invoices for your work', route: 'invoicing', icon: 'invoices_icon', person: 'Flower (freelance invoices)', owner: 'vinoly' },
  { title: 'Christmas cards', description: 'Seven picture cards; each word opens the next', route: 'christmas', icon: 'christmas_cards_icon', person: 'Flower (Christmas cards)', owner: 'vinoly' },
];

// The personal cards one identity may see. Admin sees the whole estate, which
// mirrors the server's `ValidateUserOrAdmin` — the owner OR an admin passes.
// Everyone else sees the apps they own, which is usually one and sometimes
// none (a member with no personal app gets no Personal section at all).
//
// Reads the identity the app already stores at login (`Login.vue` writes
// `user_name` / `user_role` to localStorage; FilesManager, EasterHunt and
// GameWordWeaver read them the same way), so this adds no request.
export function visiblePersonalApps(username, role) {
  if ((role || '').toLowerCase() === 'admin') return PERSONAL_APPS;
  if (!username) return [];
  return PERSONAL_APPS.filter((app) => app.owner === username);
}

// Whether this identity may open one personal app: the hub's own rule, so a
// page and its card never disagree (system_3 #12886). Like the filter above it
// is not access control; a page with a server surface is guarded there.
export function ownsPersonalApp(route, username, role) {
  return visiblePersonalApps(username, role).some((app) => app.route === route);
}
