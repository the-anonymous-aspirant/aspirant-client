<template>
  <div v-if="!loggedIn">
    <!-- One rendered state. The former `v-if="collapsed"` branch — a bespoke
         fixed-height sidebar-rail trigger — was unreachable: this component is
         mounted in exactly three places (`LoginView.vue:5`, `Sidebar.vue:226`,
         `Sidebar.vue:234`) and every one passed `:collapsed="false"`, with the
         prop itself defaulting to false. The `<transition>` went with it: with
         one always-present child it had nothing to cross-fade between. Removed
         in #4460 along with the prop and its three bindings. -->
    <div class="login-card">
      <form @submit.prevent="login">
        <!-- Both fields carry AspInput's own `label` prop rather than the
             hand-rolled <label for>: the component mints the id and wires
             `for` to the inner <input> itself, so the association cannot
             drift the way a hand-maintained pair can. That is also why
             neither field passes an `id` — an id arriving through $attrs
             lands on the inner input AFTER the component's own `:id`
             (mergeProps: later wins), which would leave `for` pointing at a
             node that no longer carries that id. The e2e selectors move to
             `input[name=...]` for the same reason.

             `name` + `autocomplete` are the caller's to set through the
             $attrs fallthrough seam (design ruling §3.85) — they are what
             makes a password manager offer to fill and to save this pair. -->
        <div class="form-group">
          <AspInput
            v-model="username"
            label="Username"
            name="username"
            autocomplete="username"
            required
            :surface="fieldSurface"
          />
        </div>
        <div class="form-group">
          <AspInput
            v-model="password"
            type="password"
            label="Password"
            name="password"
            autocomplete="current-password"
            required
            :surface="fieldSurface"
          />
        </div>
        <AspButton type="submit" class="login-button">Sign in</AspButton>
      </form>
      <!-- The way in for someone who has no account (#5338, under #5296).
           Placed in this SHARED component rather than on LoginView, and that
           is the whole decision: Sidebar.vue renders this same component for
           every anonymous visitor on every page (`v-if="!username &&
           !onLoginPage"`), whereas /login is reached mainly by being bounced
           off a gated route. The operator's ask in #5113 is "easy sign up for
           people without a user"; putting the link only on /login would hide
           it from the surface those people actually see. It sits inside the
           `!loggedIn` branch, so it never appears to a signed-in viewer. -->
      <!-- Neither link belongs on the admin sign-in (system_3 #9270): an admin
           account is not self-served, and recovery runs through /login. -->
      <!-- Not offered while sign-up is known to be closed (system_3 #10980):
           the page it opened said so and had no door for someone without an
           account. Unknown keeps it, as SignupView does. -->
      <p v-if="!admin && signupState !== 'closed'" class="signup-prompt">
        <RouterLink to="/signup" data-testid="signup-link">Create an account</RouterLink>
      </p>
      <!-- Beside the sign-up link and in the same shared component, for the
           same reason (#5339): Sidebar.vue renders this for every signed-out
           visitor on every page, and someone who cannot remember their
           password is by definition someone who cannot get past this form. -->
      <p v-if="!admin" class="forgot-prompt">
        <RouterLink to="/forgot-password" data-testid="forgot-link"
          >Forgot your password?</RouterLink
        >
      </p>
      <!-- The only other door to the resend page was a broken confirmation
           link (UX walk AP-1, system_3 #12889; design ack c82867). Same
           style and condition as the line above, so it shows in the rail
           too, where it may wrap. -->
      <p v-if="!admin" class="forgot-prompt">
        <RouterLink to="/resend-verification" data-testid="resend-link"
          >Didn't get your confirmation email?</RouterLink
        >
      </p>
      <p v-if="error" class="error-message">{{ error }}</p>
      <p v-if="success" class="success-message">{{ success }}</p>
    </div>
  </div>
  <div class="logout-card" v-else @click="toggleSidebar">
    <AspButton class="login-button" @click.stop="logout">Logout</AspButton>
  </div>
</template>

<script>
  import { AspInput, AspButton } from '@aspirant/design-system';

  import { toggleSidebar } from '../../global_state_manager.js';
  import { readSignupStatus, signupState } from '../../signupStatus.js';

  export default {
    components: { AspInput, AspButton },
    props: {
      loggedIn: {
        type: Boolean,
        required: true,
      },
      // The setter the fields resolve against (DS AspInput `surface`, §3.121).
      // The sidebar is a hand-rolled dark surface the DS cannot see, so its
      // mounts pass 'card'; /login leaves it 'auto' (#9191).
      fieldSurface: {
        type: String,
        default: 'auto',
      },
      // The admin sign-in (system_3 #8798, #9270). It posts to /admin/sign-in,
      // which sits inside the /admin Cloudflare Access application, so the
      // request carries the Access assertion aspirant-server needs before it
      // issues the Admin tier. /api/login gives an admin account Member only
      // while that gate is on.
      admin: {
        type: Boolean,
        default: false,
      },
    },
    setup() {
      return { signupState };
    },
    data() {
      return {
        username: '',
        password: '',
        role: '',
        error: '',
        success: '',
      };
    },
    mounted() {
      // The admin sign-in offers no sign-up, so it has nothing to ask.
      if (!this.admin) readSignupStatus();
    },
    methods: {
      toggleSidebar() {
        toggleSidebar(); // Use the imported function
      },
      async logout() {
        // The session is the server's HttpOnly auth_token cookie, which this
        // script cannot touch — clearing localStorage alone left a valid Admin
        // credential in the browser for the token's full 24h while the UI
        // showed a logged-out state (system_3 #2589). Only the server can end
        // it, so ask it to.
        try {
          await fetch('/api/logout', { method: 'POST' });
        } catch {
          // Offline or the request failed: fall through and clear local state
          // anyway. Leaving the UI logged-in because a network call failed
          // strands the user in a state they cannot get out of, and the cookie
          // expires on its own regardless.
        }

        this.username = '';
        this.password = '';
        this.role = '';
        this.error = '';
        this.success = '';

        localStorage.removeItem('user_name');
        localStorage.removeItem('user_role');
        this.$emit('logout');
      },
      async login() {
        try {
          const response = await fetch(this.admin ? '/admin/sign-in' : '/api/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              username: this.username,
              password: this.password,
            }),
          });

          if (!response.ok) {
            // Carry the server's own words when it sent any — a locked
            // account or a rate limit is something the person can act on, and
            // "wrong password" would be a lie in both cases.
            const body = await response.json().catch(() => null);
            const err = new Error(
              body?.error?.message || 'That username and password did not match. Check them and try again.',
            );
            err.rejected = true;
            throw err;
          }

          const data = await response.json();
          console.log('Login successful', data);
          this.success = 'Login successful!';
          this.error = '';
          this.role = data.data.role;
          this.username = data.data.username;

          localStorage.setItem('user_name', this.username);
          localStorage.setItem('user_role', this.role);
          this.$emit('login');
        } catch (err) {
          // Two failures, two sentences, and the difference matters (#5304).
          //
          // `err.rejected` is set above for a server that answered and said no
          // — that message is ours (or the API's) and is safe to show. Anything
          // else reaching here is `fetch` failing to complete: DNS, offline, a
          // dead connection. Telling that person their password is wrong would
          // be false, and telling them "TypeError: Failed to fetch" would be
          // useless, so it gets its own sentence.
          //
          // A first pass at this collapsed both arms into the credentials
          // message. The §3.90 capture is what caught it: the before frame
          // already read "Invalid username or password", because this file uses
          // `fetch` and threw that string itself — it was never an axios
          // message. The guard cannot tell a hand-thrown Error from a transport
          // one, and this is the site where that mattered.
          console.error('Login failed', err);
          this.error = err.rejected
            ? err.message
            : 'We could not reach the server. Check your connection and try again.';
          this.success = '';
        }
      },
    },
  };
</script>

<style scoped>
  /* Left, under a full-width button, on both mounts (§3.114; #9192): the
     form's fields and labels are left-aligned, so its links are too. */
  .signup-prompt {
    margin: var(--space-sm) 0 0;
    font-size: var(--text-sm);
  }

  /* No link ink of its own: the global link rule resolves it per setter (the
     /login page, or the dark sidebar), which a pinned page ink got wrong on
     the sidebar at 1:1 (#9191). Standalone links get a 24px target (§3.99). */
  .signup-prompt a,
  .forgot-prompt a {
    display: inline-block;
    min-height: 24px;
    line-height: 24px;
  }

  .forgot-prompt {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-sm);
  }

  .login-card {
    padding: var(--space-sm);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    max-width: 100%;
    width: 100%;
    margin: 0;
    transition: all var(--transition-moderate);
  }

  /* On /login the form is inside an AspCard (#9195), and the card is the box:
     no second inset or shadow inside it. The sidebar mount keeps the block
     above. */
  .card .login-card {
    padding: 0;
    box-shadow: none;
  }

  .login-card h1 {
    margin-bottom: var(--space-lg);
    font-size: var(--text-lg);
    color: var(--text-on-light);
  }

  /* AspInput owns both the control and its label now, so the three native-input
     rules that used to live here are gone: the box (border, radius, padding,
     full width) and the focus treatment are the component's, and its focus ring
     clears the WCAG 1.4.11 3:1 non-text floor that the old bare
     `border-color: var(--brand-primary)` swap did not.

     The label rule is deleted rather than retuned, and the `--brand-primary`
     ink it carried is deliberately NOT handed to the component. This form has
     two mounts — the sidebar strip and the dedicated /login page (#3342) — and
     the amber was only ever legible on one of them: measured on /login it
     rendered at 1.41:1 against the light page, under the 4.5:1 AA floor and
     barely visible. That predates this migration; the render walk is what
     surfaced it, because the suite reads colours and counts, never a ratio.

     AspInput's `.field__label` is `color: inherit` precisely for this case: it
     sets no background of its own, so the only ink that is correct on BOTH
     mounts is the one the surrounding surface already declared. Overriding it
     here would re-pin a single ink across two surfaces and reintroduce the
     defect on whichever one it does not suit. Measurements for both mounts are
     in the PR body. */
  .form-group {
    margin-bottom: var(--space-xs);
    text-align: left;
  }

  /* The Login (submit) and Logout buttons are the button-of-record family and
     are AspButtons now — DS owns their fill, ink, radius, focus and hover
     (#4295). The class falls through to the DS <button> root and is reduced to
     the one thing DS cannot know: this button spans its card's full width and
     keeps the small top gap from the field above it.

     They are now the ONLY buttons in this file. The collapsed-sidebar trigger
     this comment used to hold out as residue turned out to be unreachable —
     see the template — so #4460 deleted it rather than porting it. */
  .login-button {
    width: 100%;
    margin-top: var(--space-2xs);
  }

  /* Below 640px this is a labelled button alone in its slot, so it takes the
     44px touch target, at its natural width; unchanged from 640px up (§3.99
     as amended by system_3 #14491; UX walk AP:1, system_3 #15178). */
  @media (max-width: 639.98px) {
    .login-button {
      min-height: 44px;
    }
  }

  /* Both mounts are on --surface-card (the sidebar, and /login's AspCard), so
     the messages take the on-dark feedback inks: --feedback-error measured
     2.8:1 on the light theme's #424242 (#9195). */
  .error-message {
    color: var(--feedback-error-text-on-dark);
    margin-top: var(--space-xs);
    font-size: var(--text-sm);
  }

  .success-message {
    color: var(--feedback-success-on-dark);
    margin-top: var(--space-xs);
    font-size: var(--text-sm);
  }

  .login-card,
  .logout-card {
    cursor: pointer;
  }
</style>
