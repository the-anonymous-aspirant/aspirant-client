<template>
  <div class="token-view page">
    <!-- With no code the heading says the state, not an act the page
         cannot do (UX walk AP-2, system_3 #12889), as SignupView does. -->
    <h1>{{ token ? 'Choose a new password' : 'This reset link is incomplete' }}</h1>
    <AspCard class="token-view-card" padding="md">
      <!-- The next step is a door, not a sentence (UX walk AP3, system_3
           #10979): "request a new one" was plain text on a page with nothing
           else on it. -->
      <template v-if="!token">
        <p class="message message--error" data-test="reset-no-code">
          This link is missing its reset code. Open the link from your email again, or
          <RouterLink to="/forgot-password" data-test="reset-request-new">request a new one</RouterLink>.
        </p>
      </template>

      <!-- A spent or expired link: the form cannot help any more, so the
           message and its door replace it. -->
      <template v-else-if="linkDead">
        <p class="message message--error" data-test="reset-link-dead">
          That link is invalid or has expired.
          <RouterLink to="/forgot-password" data-test="reset-request-new">Request a new reset link</RouterLink>.
        </p>
      </template>

      <template v-else-if="state === 'done'">
        <p class="message message--success">
          Your password has been changed. You can sign in now.
        </p>
        <RouterLink class="next" to="/login">Go to sign in</RouterLink>
      </template>

      <form v-else @submit.prevent="submit">
        <div class="form-group">
          <AspInput
            v-model="password"
            type="password"
            label="New password"
            name="new-password"
            autocomplete="new-password"
            required
          />
        </div>
        <div class="form-group">
          <AspInput
            v-model="confirmation"
            type="password"
            label="New password again"
            name="confirm-password"
            autocomplete="new-password"
            required
          />
        </div>
        <p class="hint">Between {{ MIN_LENGTH }} and {{ MAX_LENGTH }} characters.</p>
        <AspButton type="submit" class="action" :disabled="busy">
          {{ busy ? 'Saving…' : 'Change my password' }}
        </AspButton>
        <p v-if="error" class="message message--error">{{ error }}</p>
      </form>
    </AspCard>
  </div>
</template>

<script>
  import { AspCard, AspInput, AspButton } from '@aspirant/design-system';

  // The landing page for the reset link in a password-recovery email
  // (system_3 #5228, under #5119).
  //
  // Why a page rather than the mail linking at a GET endpoint: mail scanners
  // and link-preview fetchers follow links inside messages, and the reset token
  // is single-use — one prefetch would spend it and leave the person holding a
  // link that reports itself invalid. Here the page is unavoidable anyway,
  // since a new password has to be collected; on the confirmation side
  // (VerifyEmailView) it is a deliberate choice for the same reason.

  // Mirrors the server (server/handlers/signup.go). MAX_LENGTH is bcrypt's
  // limit and not a style preference: bcrypt ignores everything past 72 bytes,
  // so the server refuses a longer password rather than silently authenticating
  // someone by its first 72. Stating both bounds up front beats failing a
  // submission that has already cost a round trip.
  const MIN_LENGTH = 10;
  const MAX_LENGTH = 72;

  export default {
    name: 'ResetPasswordView',
    components: { AspCard, AspInput, AspButton },
    data() {
      return {
        password: '',
        confirmation: '',
        state: 'ready',
        busy: false,
        error: '',
        // The API refused the link itself (400): it is spent, expired or
        // never existed, which the API does not tell apart on purpose.
        linkDead: false,
        MIN_LENGTH,
        MAX_LENGTH,
      };
    },
    computed: {
      // Never echoed into the page: it is a live credential until it is spent.
      token() {
        const raw = this.$route.query.token;
        return typeof raw === 'string' && raw !== '' ? raw : '';
      },
    },
    methods: {
      async submit() {
        if (this.busy) return;

        // Checked here as well as on the server, and the order matters: the
        // token is single-use, so a mistyped password that reached the server
        // would burn the link and send the person back to their inbox for
        // another one. The server validates before consuming for the same
        // reason; this just saves the round trip.
        if (this.password !== this.confirmation) {
          this.error = 'The two passwords do not match.';
          return;
        }
        // Length in BYTES, matching bcrypt and the server's own check — a
        // password of emoji is longer than its character count suggests, and
        // `.length` would let it past here and fail there.
        const bytes = new TextEncoder().encode(this.password).length;
        if (bytes < MIN_LENGTH) {
          this.error = `Password must be at least ${MIN_LENGTH} characters.`;
          return;
        }
        if (bytes > MAX_LENGTH) {
          this.error = `Password must be at most ${MAX_LENGTH} characters.`;
          return;
        }

        this.busy = true;
        this.error = '';
        try {
          const response = await fetch('/api/password/reset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: this.token, password: this.password }),
          });
          if (!response.ok) {
            // One message for every bad-token case, as the API sends it —
            // expired, already used, never existed, minted for verification.
            // Telling them apart tells a guesser which attempts were
            // structurally right.
            // A 400 is the one bad-token answer: say it with the door to a new
            // link. Anything else keeps the server's own words.
            const body = await response.json().catch(() => null);
            if (response.status === 400) {
              this.linkDead = true;
              this.error = '';
            } else {
              this.error = body?.error?.message || 'That did not work. Try again.';
            }
            return;
          }
          this.state = 'done';
          this.password = '';
          this.confirmation = '';
        } catch {
          this.error = 'Could not reach the server. Check your connection and try again.';
        } finally {
          this.busy = false;
        }
      },
    },
  };
</script>

<style scoped>
  /* The form sits on the signature dark card (§1.2, §1.5; #9195). AspCard
     owns the surface, border, radius, inset and ink (--text-on-dark), so the
     fields resolve their card arm and links take `.card a`. The h1 stays the
     page's route title above it: --text-xl at the one title y every public
     route shares (#9193, #9192). */
  .token-view-card {
    width: 100%;
    max-width: 24rem;
  }

  .hint {
    margin: var(--space-2xs) 0 var(--space-sm);
    font-size: var(--text-sm);
    color: var(--text-muted, inherit);
  }

  .action {
    width: 100%;
  }

  /* Below 640px this is a labelled button alone in its slot, so it takes the
     44px touch target, at its natural width; unchanged from 640px up (§3.99
     as amended by system_3 #14491; UX walk AP:1, system_3 #15178). */
  @media (max-width: 639.98px) {
    .action {
      min-height: 44px;
    }
  }

  .message {
    margin-top: var(--space-sm);
  }

  .message--error {
    color: var(--feedback-error-text-on-dark);
  }

  .message--success {
    color: var(--feedback-success-on-dark);
  }

  /* Link ink from the global rule (#9191); a 24px standalone target (§3.99). */
  .next {
    display: inline-block;
    margin-top: var(--space-sm);
    min-height: 24px;
    line-height: 24px;
  }
</style>
