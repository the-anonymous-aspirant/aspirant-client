import { createRouter, createWebHistory } from 'vue-router';
import { clearForNavigation } from '../directives/overlayHistory';
import HomeView from '../views/HomeView.vue';
import MessageBoardView from '../views/member/shared/MessageBoardView.vue';
import ApplicationsView from '../views/applications/Applications.vue';
import QuizHubView from '../views/applications/QuizHub.vue';
import GameHubView from '../views/applications/GameHub.vue';
import GameRBGuesserView from '../views/applications/GameRBGuesser.vue';
import AdminView from '../views/admin/AdminView.vue';
import MemberView from '../views/MemberView.vue';
import LuddeAnalytics from '../views/member/personal/LuddeAnalytics.vue';
import GameWordWeaverView from '../views/applications/GameWordWeaver.vue';
import EmotionalExcellenceView from '../views/applications/EmotionalExcellence.vue';
import GameFlappyDuoView from '../views/applications/GameFlappyDuo.vue';
import GameTimelineTechView from '../views/applications/GameTimelineTech.vue';
import GameTimelinePeopleView from '../views/applications/GameTimelinePeople.vue';
import GameTimelineConflictsView from '../views/applications/GameTimelineConflicts.vue';
import TransparencyMapperView from '../views/applications/TransparencyMapper.vue';
import RemarkablePdfsView from '../views/member/shared/RemarkablePdfs.vue';
import UserAdmin from '../views/admin/UserAdmin.vue';
import Assets from '../views/admin/Assets.vue';
import VoiceCommander from '../views/admin/VoiceCommander.vue';
import SystemHealth from '../views/admin/SystemHealth.vue';
import ImportFailures from '../views/admin/ImportFailures.vue';
import EasterHuntView from '../views/applications/EasterHuntView.vue';
import QrGeneratorView from '../views/applications/QrGenerator.vue';
import FilesManagerView from '../views/member/shared/FilesManager.vue';
import SupportView from '../views/SupportView.vue';
import ProfileView from '../views/ProfileView.vue';
import ThirtyYearGiftView from '../views/member/personal/ThirtyYearGift.vue';
import Translator from '../views/member/shared/Translator.vue';
import Goals from '../views/member/shared/Goals.vue';
import ValuationStatement from '../views/member/personal/ValuationStatement.vue';
import JobsView from '../views/member/personal/JobsView.vue';
import InvoicingView from '../views/member/personal/InvoicingView.vue';
import Scratchpad from '../views/member/shared/Scratchpad.vue';
import Constellations from '../views/member/shared/Constellations.vue';
import ConstellationsRoom from '../views/member/shared/ConstellationsRoom.vue';
import Advisor from '../views/admin/Advisor.vue';
import BrowserFlows from '../views/admin/BrowserFlows.vue';
import RunForensic from '../views/admin/browser-flows/RunForensic.vue';
import LoginView from '../views/LoginView.vue';
import VerifyEmailView from '../views/VerifyEmailView.vue';
import ResetPasswordView from '../views/ResetPasswordView.vue';
import SignupView from '../views/SignupView.vue';
import ForgotPasswordView from '../views/ForgotPasswordView.vue';
import ResendVerificationView from '../views/ResendVerificationView.vue';
import NotFound from '../views/NotFound.vue';
import { TIER, tierOf } from '../lib/tiers.js';
import { lazyView, trackNavigation } from './lazyView.js';

// Views that pull a large library load when their route opens, not with the
// first page (system_3 #11650): pdfmake (KvittoMaker, the card generator),
// chart.js (the two Pappas trackers, a browser flow's detail, the SQL game)
// and vue-flow with dagre, marked and dompurify (a goal's tree). A static
// import here put each library in the first page's preloads, for every
// visitor, signed in or not. lazyView reloads the page once when a file fails
// to load after a release (system_3 #13575).
const GameSql = lazyView(() => import('../views/applications/GameSql.vue'));
// Ice Breaker (system_3 #15474): its canvas renderer and rules load with it.
const IceBreakerView = lazyView(() => import('../views/applications/IceBreakerView.vue'));
// The Ice Breaker admin console (#15476, §3.204 Decision 1): its own file, so a
// player on the game never downloads it.
const IceBreakerConsole = lazyView(() => import('../views/applications/IceBreakerConsole.vue'));
const GoalTreeCanvas = lazyView(() => import('../views/member/shared/GoalTreeCanvas.vue'));
const PappasPushups = lazyView(() => import('../views/member/personal/PappasPushups.vue'));
const PappasSitups = lazyView(() => import('../views/member/personal/PappasSitups.vue'));
const FlowDetail = lazyView(() => import('../views/admin/browser-flows/FlowDetail.vue'));
const KvittoMaker = lazyView(() => import('../views/admin/tools/KvittoMaker.vue'));
const CardgenApp = lazyView(() => import('../views/admin/cardgen/CardgenApp.vue'));
const ChristmasApp = lazyView(() => import('../views/admin/christmas/ChristmasApp.vue'));

// Access-tier gates (epic #5113-A2/A3). The guard below reads user_role and
// admits when its tier clears the route's minTier. tierOf accepts both the tier
// names the server now sends (Member/Viewer/Admin) and the legacy names on
// pre-migration sessions, so this matches the deployed server exactly. A route
// with no minTier is public.
const MEMBER_ROLES = { minTier: TIER.member };
const VIEWER = { minTier: TIER.viewer };
const ADMIN = { minTier: TIER.admin };

const routes = [
  { path: '/', component: HomeView },
  { path: '/login', component: LoginView, meta: { title: 'Sign in' } },
  // The admin sign-in (system_3 #8798, #9270). Public: whoever needs it has no
  // Admin session yet. It lives under /admin so the /admin Cloudflare Access
  // application puts the PIN in front of it.
  { path: '/admin/login', component: LoginView, props: { admin: true }, meta: { title: 'Admin sign-in' } },
  // The landing pages for the two links a sign-up email can carry (system_3
  // #5228). Public by definition: whoever follows them has no session yet, and
  // in the recovery case cannot get one. They exist as PAGES rather than the
  // mail linking straight at a GET endpoint on the API because mail scanners
  // follow links inside messages and both tokens are single-use — one prefetch
  // would spend the token and leave the person holding a link that reports
  // itself invalid.
  { path: '/verify-email', component: VerifyEmailView, meta: { title: 'Verify email' } },
  { path: '/reset-password', component: ResetPasswordView, meta: { title: 'Reset password' } },
  // The other half of #10979's dead-link sentence (system_3 #11143-A2):
  // whoever's confirmation link is spent, expired or cut short had no way
  // to ask for a new one. Public for the same reason the landings are.
  { path: '/resend-verification', component: ResendVerificationView, meta: { title: 'New confirmation link' } },
  // The START of the same flow (#5338, under #5296). Public for the same
  // reason the two landings are: whoever needs it has no session. Note this
  // route carries NO minTier — a tier gate here would bounce exactly the
  // people it exists for. The site-wide kill-switch (#5289) is read by the
  // view and enforced by the server, not expressed as a route guard, because
  // a closed door should say so rather than 404.
  { path: '/signup', component: SignupView, meta: { title: 'Sign up' } },
  // The start of recovery (#5339). Public for the same reason as the rest of
  // this flow: whoever needs it cannot sign in, which is the whole problem.
  { path: '/forgot-password', component: ForgotPasswordView, meta: { title: 'Forgot password' } },
  { path: '/admin', component: AdminView, meta: { ...ADMIN, title: 'Admin' } },
  { path: '/admin/users', component: UserAdmin, meta: { ...ADMIN, title: 'Users' } },
  { path: '/admin/assets', component: Assets, meta: { ...ADMIN, title: 'Assets' } },
  { path: '/admin/voice-commander', component: VoiceCommander, meta: { ...ADMIN, title: 'Voice Commander' } },
  { path: '/admin/system-health', component: SystemHealth, meta: { ...ADMIN, title: 'System Health' } },
  { path: '/admin/import-failures', component: ImportFailures, meta: { ...ADMIN, title: 'Failed imports' } },
  { path: '/admin/advisor', component: Advisor, meta: { ...ADMIN, title: 'Advisor' } },
  { path: '/admin/browser-flows', component: BrowserFlows, meta: { ...ADMIN, title: 'Browser Flows' } },
  { path: '/admin/browser-flows/:id', component: FlowDetail, meta: { ...ADMIN, title: 'Browser Flows' } },
  { path: '/admin/browser-flows/:id/runs/:run_id', component: RunForensic, meta: { ...ADMIN, title: 'Browser Flows' } },
  { path: '/admin/tools/kvitto', component: KvittoMaker, meta: { ...ADMIN, title: 'Kvitto Maker' } },
  // The admin-only card editor (system_3 #8634 / #8645, operator decision 1).
  // :tab is one of the shell's sections; the server gates every /cardgen/* route.
  // :id (#8753, §3.52) addresses one template or card inside the templates /
  // cards sections, so an editor survives a reload and a link can land on it.
  { path: '/admin/cardgen/:tab?/:id?', component: CardgenApp, meta: { ...ADMIN, title: 'Card Editor' } },
  // The Christmas cards moved to the player's Personal apps (system_3 #13666);
  // old links land on the same section there.
  { path: '/admin/christmas', redirect: '/member/personal/christmas' },
  { path: '/admin/christmas/control', redirect: '/member/personal/christmas/control' },

  // /about was the starter template's swatch board; retired (system_3 #9254,
  // operator ruling c57325). Old links land on the home page, not the 404.
  { path: '/about', redirect: '/' },

  { path: '/applications', component: ApplicationsView, meta: { ...VIEWER, title: 'Applications' } },
  { path: '/applications/emotional-excellence', component: EmotionalExcellenceView, meta: { ...VIEWER, title: 'Emotional Excellence' } },
  { path: '/applications/transparencymapper', component: TransparencyMapperView, meta: { ...VIEWER, title: 'Transperator' } },
  { path: '/applications/qr-generator', component: QrGeneratorView, meta: { ...VIEWER, title: 'QR Generator' } },

  // Constellations (#4587) moved from the member area onto the applications
  // page at the viewer tier (#5113-B1 / operator D2) — a signed-up viewer can
  // create/join/play. The room component is a placeholder here (#4598/B3);
  // #4601 mounts the board. Server enforces the per-room membership boundary.
  { path: '/applications/constellations', component: Constellations, meta: { ...VIEWER, title: 'Constellations' } },
  { path: '/applications/constellations/room/:code', component: ConstellationsRoom, meta: { ...VIEWER, title: 'Constellations' } },

  // Quiz routes
  { path: '/applications/quizzes', component: QuizHubView, meta: { ...VIEWER, title: 'Quiz Center' } },
  { path: '/quizzes', component: QuizHubView, meta: { ...VIEWER, title: 'Quiz Center' } },
  { path: '/quizzes/rbguesser', component: GameRBGuesserView, meta: { ...VIEWER, title: 'RGB Guesser' } },
  { path: '/quizzes/sql', component: GameSql, meta: { ...VIEWER, title: 'Personality Test: SQL' } },
  { path: '/quizzes/timeline-tech', component: GameTimelineTechView, meta: { ...VIEWER, title: 'Innovation Quiz' } },
  { path: '/quizzes/timeline-people', component: GameTimelinePeopleView, meta: { ...VIEWER, title: 'People Quiz' } },
  { path: '/quizzes/timeline-conflicts', component: GameTimelineConflictsView, meta: { ...VIEWER, title: 'Conflict Quiz' } },

  // Game routes
  { path: '/applications/games', component: GameHubView, meta: { ...VIEWER, title: 'Game Center' } },
  { path: '/games', component: GameHubView, meta: { ...VIEWER, title: 'Game Center' } },
  { path: '/games/wordweaver', component: GameWordWeaverView, meta: { ...VIEWER, title: 'WordWeaver' } },
  { path: '/games/flappyduo', component: GameFlappyDuoView, meta: { ...VIEWER, title: 'Flappy Duo' } },
  { path: '/games/easter-hunt', component: EasterHuntView, meta: { ...MEMBER_ROLES, title: 'Easter Egg Hunt' } },
  // Everyone signed in plays (c101149 on #14753); not yet listed in the Game Center (#15475).
  { path: '/games/ice-breaker', component: IceBreakerView, meta: { ...VIEWER, title: 'Ice Breaker' } },
  { path: '/games/ice-breaker/console', component: IceBreakerConsole, meta: { ...ADMIN, title: 'Ice Breaker console' } },

  // Member area (#4184): the former /trusted area, renamed and split into a
  // Shared sub-area (logged-in, multi-person / general utilities) and a
  // Personal sub-area (apps built for one specific person). Every entry keeps
  // the member gate.
  { path: '/member', component: MemberView, meta: { ...MEMBER_ROLES, title: 'Member' } },

  // Shared
  { path: '/member/shared/files', component: FilesManagerView, meta: { ...MEMBER_ROLES, title: 'Files' } },
  { path: '/member/shared/message-board', component: MessageBoardView, meta: { ...MEMBER_ROLES, title: 'Message Board' } },
  { path: '/member/shared/translator', component: Translator, meta: { ...MEMBER_ROLES, title: 'Translator' } },
  { path: '/member/shared/goals', component: Goals, meta: { ...MEMBER_ROLES, title: 'Goal Trees' } },
  { path: '/member/shared/goals/:id', component: GoalTreeCanvas, meta: { ...MEMBER_ROLES, title: 'Goal Trees' } },
  { path: '/member/shared/remarkable-pdfs', component: RemarkablePdfsView, meta: { ...MEMBER_ROLES, title: 'Remarkable PDFs' } },
  { path: '/member/shared/scratchpad', component: Scratchpad, meta: { ...MEMBER_ROLES, title: 'Scratchpad' } },
  // Constellations moved to /applications/constellations (#5113-B1); redirect
  // the old member-area bookmarks, carrying the room code through.
  { path: '/member/shared/constellations', redirect: '/applications/constellations' },
  {
    path: '/member/shared/constellations/room/:code',
    redirect: (to) => `/applications/constellations/room/${to.params.code}`,
  },

  // Personal
  { path: '/member/personal/ludde-analytics', component: LuddeAnalytics, meta: { ...MEMBER_ROLES, title: 'Ludde Meal Time Tracker (LMTT)' } },
  { path: '/member/personal/30-year-gift', component: ThirtyYearGiftView, meta: { ...MEMBER_ROLES, title: 'Den Stökiga Väggen' } },
  { path: '/member/personal/valuation-statement', component: ValuationStatement, meta: { ...MEMBER_ROLES, title: 'Värdeutlåtande' } },
  { path: '/member/personal/pappas-pushups', component: PappasPushups, meta: { ...MEMBER_ROLES, title: 'Pappas pushups' } },
  { path: '/member/personal/pappas-sit-ups', component: PappasSitups, meta: { ...MEMBER_ROLES, title: 'Pappas sit-ups' } },
  { path: '/member/personal/jobs', component: JobsView, meta: { ...MEMBER_ROLES, title: 'Jobs' } },
  { path: '/member/personal/invoicing', component: InvoicingView, meta: { ...MEMBER_ROLES, title: 'Invoices' } },
  // The Christmas cards (system_3 #12582, #13666): the player plays; an admin
  // also has Control. :tab is Play (absent) or control. The server gates Play
  // to the player and Admin, and Control to Admin.
  { path: '/member/personal/christmas/:tab(control)?', component: ChristmasApp, meta: { ...MEMBER_ROLES, title: 'Christmas cards' } },

  // Redirects for the old /trusted/* bookmarks (and remarkable-pdfs, which moved
  // out of /applications). One per moved route so existing links keep working;
  // the goals/:id redirect carries the param through.
  { path: '/trusted', redirect: '/member' },
  { path: '/trusted/ludde-analytics', redirect: '/member/personal/ludde-analytics' },
  { path: '/trusted/files', redirect: '/member/shared/files' },
  { path: '/trusted/message-board', redirect: '/member/shared/message-board' },
  { path: '/trusted/30-year-gift', redirect: '/member/personal/30-year-gift' },
  { path: '/trusted/translator', redirect: '/member/shared/translator' },
  { path: '/trusted/goals', redirect: '/member/shared/goals' },
  { path: '/trusted/goals/:id', redirect: (to) => `/member/shared/goals/${to.params.id}` },
  { path: '/trusted/valuation-statement', redirect: '/member/personal/valuation-statement' },
  { path: '/trusted/pappas-pushups', redirect: '/member/personal/pappas-pushups' },
  { path: '/trusted/pappas-sit-ups', redirect: '/member/personal/pappas-sit-ups' },
  { path: '/trusted/jobs', redirect: '/member/personal/jobs' },
  { path: '/trusted/scratchpad', redirect: '/member/shared/scratchpad' },
  { path: '/applications/remarkable-pdfs', redirect: '/member/shared/remarkable-pdfs' },

  { path: '/support', component: SupportView, meta: { title: 'Support' } },

  // Own profile — any authenticated user (the three real roles). An anonymous
  // visitor has no cached user_role and is bounced to '/' by the guard below;
  // the server enforces the real boundary on /api/profile regardless.
  { path: '/profile', component: ProfileView, meta: { ...VIEWER, title: 'Your profile' } },

  // Catch-all for unknown paths. Kept public (no role meta) so anonymous
  // visitors see a graceful 404 instead of being silently redirected to /.
  // The nginx layer 301s known renames before they reach Vue (see
  // default.conf); this is the safety net for typos and unmapped paths.
  { path: '/:pathMatch(.*)*', component: NotFound, meta: { title: 'Page not found' } },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// First, so a lazy route's loader knows which navigation it serves (#13575).
trackNavigation(router);

// When the route path actually changes, tear down any overlay left open across
// the navigation without unwinding history — the navigation restructures the
// history stack itself, so an overlay's history.back() here would undo it. (#4172)
router.beforeEach((to, from) => {
  if (to.path !== from.path) {
    clearForNavigation();
  }
  return true;
});

router.beforeEach((to) => {
  const minTier = to.meta.minTier;
  if (minTier == null) return true; // public route — no gate

  // Cached display state, not a credential: the session is an HttpOnly
  // cookie this script cannot read (system_3 #2564). This guard only keeps
  // the UI honest — it is trivially bypassed from devtools and always was,
  // so every gated route stays enforced server-side by the /api/ auth
  // middleware and, for the embedded surfaces, the nginx auth_request gate.
  // tierOf(null) is the blocked tier, so an anonymous visitor is bounced.
  const role = localStorage.getItem('user_role');

  // No cached identity at all: an anonymous visitor, or one whose session the
  // 401 interceptor just cleared. Send them to log in — not home — and carry
  // the target so they return after authenticating (#5925). A logged-in visitor
  // who simply lacks the tier is a permissions bounce, handled below by going
  // home, and must NOT be routed to login.
  //
  // An admin route goes to the admin sign-in instead, and so does a session
  // below the admin tier (#9270): while the Cloudflare Access gate is on,
  // /login gives an admin account Member, and /admin/login is how that person
  // reaches the Admin tier. It grants nothing to anyone else; the server
  // decides.
  const adminRoute = minTier >= TIER.admin;
  if (role == null || (adminRoute && tierOf(role) < minTier)) {
    return { path: adminRoute ? '/admin/login' : '/login', query: { redirect: to.fullPath } };
  }

  if (tierOf(role) < minTier) {
    return '/';
  }
  return true;
});

// One static <title> (index.html) served every page alike, 404 included
// (system_3 #10982, UX walk AP6). A route without its own meta.title keeps
// that default, so this is additive: it does not change any page this task's
// evidence did not name.
router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · The Aspirant` : 'The Aspirant';
});

export default router;
