<script>
  import { ref, computed, onMounted } from 'vue';
  import { useRoute } from 'vue-router';
  import {
    debugMode,
    toggleDebugMode,
    collapsed,
    toggleSidebar,
    sidebarWidth,
    isMobile,
    sidebarHidden,
    bumpAuthVersion,
  } from '../../global_state_manager.js';
  import axios from 'axios';
  import SidebarLink from './SidebarLink.vue';
  import Login from './Login.vue';
  import UserAvatar from '../UserAvatar.vue';
  import assetManager from '../../asset_manager';
  import { meetsTier, TIER } from '../../lib/tiers.js';

  export default {
    name: 'Sidebar',
    components: { SidebarLink, Login, UserAvatar },
    props: {},
    setup() {
      const route = useRoute();
      // The /login page (system_3 #3342) renders its own copy of this same
      // Login form as the page's focus. Leaving the sidebar's copy visible
      // too would put two forms with the same input ids on screen at once —
      // confusing, and invalid HTML besides. Only the anonymous-state form
      // is suppressed; a logged-in visitor who navigates to /login is
      // bounced elsewhere by LoginView's own guard before this matters.
      // `route` is reactive (vue-router), so this stays correct across SPA
      // navigation into and out of /login, not just on a fresh mount.
      // #5338: `/signup` joins `/login` here, for the reason this suppression
      // already had — a page whose whole job is an auth form should not also
      // carry a second, different auth form in the rail beside it. On /signup
      // that was literally two `name="username"` inputs on one screen,
      // competing for the same intent.
      // #9270: `/admin/login`, the admin sign-in, for the same reason; there
      // a rail form would also post to the other endpoint.
      // #12889 (UX walk AP-3): every account page, so the recovery and
      // link-landing pages match /forgot-password, their twin.
      const AUTH_PAGES = [
        '/login',
        '/admin/login',
        '/signup',
        '/forgot-password',
        '/resend-verification',
        '/reset-password',
        '/verify-email',
      ];
      const onAuthPage = computed(() => AUTH_PAGES.includes(route.path));
      const username = ref(localStorage.getItem('user_name'));
      const userRole = ref(localStorage.getItem('user_role'));
      // Display label for the who-am-I strip. The role IDENTIFIER stays
      // 'Trusted' in code and on the wire — renaming it is a breaking change
      // (see router.js MEMBER_ROLES) — but the area is surfaced to the user as
      // "Member" (#4184), so the trusted tier reads "Member" under their name
      // rather than the internal identifier (#4223 item 1, operator ask #1544).
      // Admin/Guest keep their own labels.
      const roleLabel = computed(() =>
        userRole.value === 'Trusted' ? 'Member' : userRole.value
      );
      // Nav visibility by access tier (epic #5113-A3), matching the router
      // guard and the deployed server: Member link at member+, Admin link at
      // admin. meetsTier accepts both tier names and legacy names.
      const canSeeMember = computed(() => meetsTier(userRole.value, TIER.member));
      const canSeeAdmin = computed(() => meetsTier(userRole.value, TIER.admin));
      const aspiringHandImageUrl = ref('');
      // The logged-in user's own avatar URL (#4170), used both as the Profile
      // sidebar entry's icon and in the who-am-I strip. '' ⇒ the default_user
      // glyph / initials fallback.
      const profileAvatarUrl = ref('');

      // Add refs for sidebar icons - initialize as null instead of empty string
      const homeIconUrl = ref(null);
      const applicationsIconUrl = ref(null);
      const memberIconUrl = ref(null);
      const adminIconUrl = ref(null);
      const supportIconUrl = ref(null);
      const defaultUserIconUrl = ref(null);

      // Add loading state ref
      const imagesLoaded = ref(false);
      // The logo's url arrived but its bytes did not decode as an image
      // (system_3 #15199): the tile then shows the monogram, as when no url
      // arrives at all, not the browser's broken-image mark.
      const logoFailed = ref(false);

      // Fetch the logged-in user's own avatar for the sidebar. Best-effort: a
      // 401 (not logged in) or any error just leaves the placeholder in place.
      const fetchProfileAvatar = async () => {
        if (!localStorage.getItem('user_name')) {
          profileAvatarUrl.value = '';
          return;
        }
        try {
          const res = await axios.get('/api/profile');
          const data = res.data && 'data' in res.data ? res.data.data : res.data;
          profileAvatarUrl.value = (data && data.avatar_url) || '';
        } catch (error) {
          profileAvatarUrl.value = '';
        }
      };

      const refreshUserData = () => {
        console.log('Refreshing user data');
        username.value = localStorage.getItem('user_name');
        userRole.value = localStorage.getItem('user_role');
        bumpAuthVersion();
        fetchProfileAvatar();
      };

      // Each image loads on its own (#9194): a rejected asset leaves only its
      // own item on SidebarLink's default image. These used to be awaited in
      // turn inside one try, so the first rejection skipped every later
      // assignment (and the avatar fetch), and the whole nav fell back.
      const images = [
        [aspiringHandImageUrl, 'aspiring_hand'],
        [homeIconUrl, 'nav_home_icon'],
        [applicationsIconUrl, 'applications'],
        [memberIconUrl, 'family'],
        [adminIconUrl, 'admin'],
        [defaultUserIconUrl, 'default_user'],
        [supportIconUrl, 'coffemug'],
      ];

      onMounted(async () => {
        const results = await Promise.allSettled(images.map(([, name]) => assetManager.getAsset(name)));
        results.forEach((result, i) => {
          if (result.status === 'fulfilled') images[i][0].value = result.value;
        });
        imagesLoaded.value = true;

        // Load the logged-in user's avatar (if any) for the Profile entry.
        await fetchProfileAvatar();
      });

      // #5330: the mirror of the HomeView release removed in the same change.
      // This one is latent rather than live — the sidebar sits outside
      // <router-view> and does not unmount during a session — but it is the
      // same unsafe shape: seven revocations against a flat, un-refcounted,
      // process-wide cache whose entries other mounted views hold, including
      // two names (`default_user`, `home_icon`) that share a hash with a
      // second name. Removed rather than left as a trap.

      return {
        collapsed,
        toggleSidebar,
        sidebarWidth,
        debugMode,
        toggleDebugMode,
        username,
        userRole,
        roleLabel,
        canSeeMember,
        canSeeAdmin,
        refreshUserData,
        aspiringHandImageUrl,
        homeIconUrl,
        applicationsIconUrl,
        memberIconUrl,
        adminIconUrl,
        supportIconUrl,
        defaultUserIconUrl,
        profileAvatarUrl,
        imagesLoaded,
        logoFailed,
        isMobile,
        sidebarHidden,
        onAuthPage,
      };
    },
  };
</script>

<template>
  <div class="sidebar" :class="{ 'show': isMobile && !sidebarHidden }" :style="{ width: sidebarWidth }">
    <!-- The logo's box is held from first paint (system_3 #9581, D13): an
         unsized v-if image gave the container no height until the asset
         resolved, and then pushed the whole nav down 143px. The placeholder
         takes the logo's own class, so its size is the logo's. -->
    <div class="logo-container">
      <img
        v-if="aspiringHandImageUrl && !logoFailed"
        :src="aspiringHandImageUrl"
        alt="The Aspirant"
        class="aspiring-hand-logo"
        :class="{ collapsed: collapsed, 'rotate-side': !collapsed }"
        @click="toggleSidebar"
        @error="logoFailed = true"
      />
      <div
        v-else-if="!imagesLoaded"
        class="aspiring-hand-logo logo-pending"
        :class="{ collapsed: collapsed, 'rotate-side': !collapsed }"
        aria-hidden="true"
      ></div>
      <!-- The logo did not arrive (no url once the batch settled, or bytes
           that did not decode): the site's mark as one letter on the brand
           ground, in the same held box (system_3 #15199, UX walk AA.5, design
           ack c99507). Never while pending, so a cold load never swaps "A"
           for the logo. Named once: the tile is the image, the letter is
           hidden. -->
      <div
        v-else
        class="aspiring-hand-logo logo-monogram"
        :class="{ collapsed: collapsed, 'rotate-side': !collapsed }"
        role="img"
        aria-label="The Aspirant"
        data-test="logo-monogram"
        @click="toggleSidebar"
      >
        <span class="logo-monogram__letter" aria-hidden="true">A</span>
      </div>
    </div>

    <div class="nav-links">
      <SidebarLink :pending="!imagesLoaded" :image="homeIconUrl" icon="home" to="/">Home</SidebarLink>
      <!-- Marked on every page below it too: the quizzes and games live at
           /quizzes and /games (system_3 #11000). Member and Admin are marked
           on every page below them the same way (#14329, UX walk AA.2). -->
      <SidebarLink
        :pending="!imagesLoaded"
        :image="applicationsIconUrl"
        icon="applications"
        to="/applications"
        :match="['/applications', '/quizzes', '/games']"
        >Applications</SidebarLink
      >
      <!-- Member area (#4184): renamed from "Trusted"; the same role gate. A
           single top-level link to the member index, like Applications — the
           app catalog lives on the main-page card grid, not a per-app sidebar
           tree (#4198: the earlier Shared/Personal sub-nav duplicated the cards
           and swamped the nav). -->
      <template v-if="canSeeMember">
        <SidebarLink
          :pending="!imagesLoaded"
          :image="memberIconUrl"
          icon="family"
          to="/member"
          :match="['/member']"
          >Member</SidebarLink
        >
      </template>
      <SidebarLink
        v-if="canSeeAdmin"
        :pending="!imagesLoaded"
        :image="adminIconUrl"
        icon="admin"
        to="/admin"
        :match="['/admin']"
        :except="['/admin/login']"
        >Admin</SidebarLink
      >
      <SidebarLink
        :pending="!imagesLoaded"
        :image="supportIconUrl"
        icon="support"
        to="/support"
        >Support</SidebarLink
      >
      <!-- The Profile entry was removed (#4201): the same avatar already
           appears in the who-am-I strip below, so a second copy here was
           redundant. That bottom avatar is now the single, clickable surface. -->
    </div>

    <!-- The transition's child stays keyed on `collapsed` alone. Toggling it on
         the route as well started a leave transition at first paint (the route
         resolves after mount), which never finished in the off-canvas phone
         drawer and left a second login form in the DOM. The bordered section
         inside renders only when it has content (#9582, UX walk AC4): on /login
         and /signup with nobody signed in, an empty one still drew its top
         border as an orphan rule under the nav. -->
    <transition name="sidebar-login-transition" mode="out-in">
      <div v-if="!collapsed" class="auth-slot">
        <div v-if="username || !onAuthPage" class="auth-section">
          <div v-if="!username && !onAuthPage">
            <Login @login="refreshUserData" @logout="refreshUserData" :loggedIn="false" field-surface="card"></Login>
          </div>
          <div v-else-if="username" class="user-info">
            <router-link to="/profile" class="user-avatar-link" aria-label="Your profile">
              <UserAvatar :avatar-url="profileAvatarUrl" :name="username" :size="48" />
            </router-link>
            <p class="user-detail">{{ username }}</p>
            <p class="user-role">{{ roleLabel }}</p>
            <Login @login="refreshUserData" @logout="refreshUserData" :loggedIn="true" field-surface="card"></Login>
          </div>
        </div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
  /* The nav column centres its icon-over-label links. It inherited that from
     #app until #9192 moved the page gutter off #app, so it states it here. */
  .sidebar {
    text-align: center;
  }

  .collapse-icon {
    font-size: var(--text-lg);
    position: absolute;
    top: 0;
    right: 0;
    padding: var(--space-xs);
    cursor: pointer;
    color: var(--text-on-dark);
    transition: var(--transition-layout);
  }

  .rotate-side {
    transform: rotate(90deg);
  }

  .sidebar-header {
    padding: var(--space-xl);
  }

  .debug-button {
    position: absolute;
    bottom: 60px;
    left: var(--space-sm);
    padding: var(--space-2xs) var(--space-sm);
    border: none;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background-color var(--transition-moderate);
  }

  .debug-button:hover {
    background-color: var(--border-subtle);
  }

  .auth-section {
    text-align: center;
    padding: var(--space-sm) var(--space-sm) 0;
    border-top: 1px solid var(--border-subtle);
    margin-top: var(--space-2xl);
    /* .sidebar's own ambient color (App.vue) is --brand-primary, which the
       sign-in form's labels inherit (AspInput's field__label is `color:
       inherit` by design). AspCard, the other mount of the same form, sets
       --text-on-dark (white); this section matches that so both mounts agree
       (system_3 #10982, UX walk AP6). .user-detail/.user-role below keep
       their own explicit ink regardless. */
    color: var(--text-on-dark);
  }

  .user-info {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2xs);
  }

  /* The who-am-I avatar is the single Profile entry point (#4201) — clickable,
     keyboard-focusable, with a hover/focus affordance so it reads as a link. */
  .user-avatar-link {
    display: inline-flex;
    border-radius: 50%;
    cursor: pointer;
    transition: opacity var(--transition-moderate);
  }

  .user-avatar-link:hover {
    opacity: 0.85;
  }

  .user-avatar-link:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
  }

  .user-detail {
    color: var(--text-on-dark);
    font-size: var(--text-sm);
    font-weight: 600;
    margin: 0;
  }

  .user-role {
    color: var(--brand-primary);
    font-size: var(--text-xs);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin: 0 0 var(--space-xs);
  }

  .nav-links {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    flex-grow: 1;
    overflow-y: auto;
    padding-top: var(--space-md);
    scrollbar-width: thin;
    scrollbar-color: var(--brand-accent) var(--surface-card);
  }

  .nav-links::-webkit-scrollbar {
    width: 6px;
  }

  .nav-links::-webkit-scrollbar-track {
    background: var(--surface-card);
    border-radius: 3px;
  }

  .nav-links::-webkit-scrollbar-thumb {
    background-color: var(--brand-accent);
    border-radius: 3px;
  }

  .nav-links::-webkit-scrollbar-thumb:hover {
    background-color: var(--brand-primary);
  }

  .logo-container {
    display: flex;
    justify-content: center;
    align-items: center;
    transition: all var(--transition-layout);
    padding-top: 30px;
    padding-bottom: var(--space-md);
  }

  .aspiring-hand-logo {
    height: auto;
    /* The asset's own proportions (aspiring_hand, 864x1648), so the box has
       its final height before the image arrives (#9581). */
    aspect-ratio: 864 / 1648;
    display: block;
    margin: 0 auto;
    background-color: var(--brand-primary);
    border-radius: 10%;
    transition: all var(--transition-layout);
    width: 75px;
  }

  /* The monogram (system_3 #15199, design ack c99507): the box keeps the
     logo's held size and brand ground, so nothing below it moves. One bold
     letter in the site's face, dark ink on the amber (P12, 5.60:1 in both
     themes), about half the tile's visible height: 75px tall when the
     expanded tile lies on its side, 86px when collapsed. It replaces the
     neutral stuck box of #10999: a mark, not an empty tile. */
  .logo-monogram {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-on-fixed-light);
  }

  .logo-monogram__letter {
    font-weight: var(--font-weight-bold);
    font-size: 37px;
    line-height: 1;
  }

  /* Upright on the expanded tile, which is turned a quarter. */
  .logo-monogram.rotate-side .logo-monogram__letter {
    transform: rotate(-90deg);
  }

  .logo-monogram.collapsed .logo-monogram__letter {
    font-size: 43px;
  }

  .aspiring-hand-logo.collapsed {
    width: 45px;
    height: auto;
  }

  .fade-enter-active,
  .fade-leave-active {
    transition: opacity var(--transition-layout);
  }
  .fade-enter, .fade-leave-to {
    opacity: 0;
  }

  .sidebar-login-transition-enter-active,
  .sidebar-login-transition-leave-active {
    transition: all var(--transition-moderate);
  }

  .sidebar-login-transition-enter-from,
  .sidebar-login-transition-leave-to {
    opacity: 0;
    transform: scale(0.9);
  }

  /* Mobile styles */
  @media (max-width: 767.98px) {
    .sidebar {
      transform: translateX(-100%);
      transition: transform var(--transition-moderate);
    }

    .sidebar.show {
      transform: translateX(0);
    }

    /* The drawer scrolls as one panel; the nav has no scroller of its own
       (§3.122 P2: below 768px inner scrollers end; design ack c82944 on
       system_3 #12889). The nav used to shrink to make room for the sign-in
       block and cut its last link at the divider with no sign of more: 10px
       of "Support" at 390x844, 135px at 390x667. Now the nav keeps its full
       height and the panel runs off the bottom of the screen instead. The
       panel's height and its `overflow-y: auto` come from App.vue's
       `.sidebar` rule (fixed, top 0, bottom 0). `contain` keeps a scroll at
       the drawer's end from scrolling the page behind it. */
    .sidebar {
      overscroll-behavior: contain;
    }

    .nav-links {
      flex-shrink: 0;
      overflow-y: visible;
    }
  }
</style>
