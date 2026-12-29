<template>
  <div class="system-health-view page">
    <ApplicationHeader title="System Health" back-to="/admin" back-label="Admin" />
    <h2 class="page-subtitle">Container metrics, disk usage, and database statistics</h2>

    <!-- One treatment for the three things this read can be doing (#5302).
         Before that, a total failure rendered the heading, the Refresh button
         and nothing else — indistinguishable from a healthy system with no data
         yet — and the catch arm put `err.message` on the page.

         The copy switches on the state (#5312). It did not, and this was the
         one call site where that mattered: every other page pins its `state`
         to a literal, so static words are correct there, while this one passes
         a variable and so said "System health did not load" under an empty
         state's icon. `MessageBoardView.vue` is the pattern. -->
    <ReadState
      v-if="readState !== 'ready'"
      :state="readState"
      :heading="readState === 'failed' ? 'System health did not load' : 'No system data yet'"
      :message="
        readState === 'failed'
          ? 'None of the system endpoints answered. The services may be restarting, or the monitor sidecar may be down.'
          : 'The endpoints answered but reported nothing to show. The monitor sidecar may still be starting up.'
      "
      :still-works="
        readState === 'failed'
          ? 'The rest of the admin area is unaffected — this page reads its own endpoints.'
          : ''
      "
      skeleton="block"
      height="12rem"
      @retry="fetchAll"
    />

    <!-- Overall status. It names what it covers (system_3 #11003, UX walk AA1;
         D2, D4): the server's own status says nothing about containers or
         disk, so while any read has failed it says which, in the warning
         treatment, and a bare "OK" appears only when every read returned. -->
    <div
      v-if="readState === 'ready' && failedReads.length > 0"
      class="status-banner degraded"
      data-test="status-banner-partial"
    >
      <span class="status-dot degraded"></span>
      <span class="status-label">{{ partialBanner }}</span>
      <!-- Beside the verdict, not four phone screens below it (system_3
           #11007, UX walk AA5). -->
      <!-- A read failed, so this re-reads after a failure: "Try again", as
           every admin card and banner says it; "Refresh" stays on the verdict
           banner below, where nothing failed (system_3 #12884, ack c82621). -->
      <AspButton class="btn-refresh lone-retry" variant="secondary" size="sm" data-test="status-banner-partial-retry" :disabled="retrying" @click="tryAgain">{{ retrying ? 'Trying again…' : 'Try again' }}</AspButton>
    </div>

    <template v-if="health && !failures.health">
      <!-- `status` is guarded, not assumed (#5317). Unguarded,
           `health.status.toUpperCase()` throws on any 200 whose body omits it —
           and a thrown render does not fall back, it FREEZES: Vue stops
           updating the component and whatever was on screen at the time, in
           practice the loading skeleton, stays there forever. A page whose job
           is reporting health should not be the thing that breaks when a health
           check answers oddly. Same fault class as #5312, which existed because
           this file read a shape the server had stopped serving; the shape has
           already moved under it once. -->
      <div v-if="failedReads.length === 0" class="status-banner" :class="health.status || 'unknown'">
        <span class="status-dot" :class="health.status || 'unknown'"></span>
        <span class="status-label">{{ (health.status || 'unknown').toUpperCase() }}</span>
        <AspButton class="btn-refresh" variant="secondary" size="sm" @click="fetchAll">Refresh</AspButton>
      </div>
    </template>

    <!-- Server, then the one Database card (system_3 #12880, UX walk AA-4: one
         home per fact). The database check's pill used to be a card of its
         own, near empty, with a second "Database" card further down holding
         the statistics; the pill now heads the statistics card. -->
    <div v-if="failures.health || health || failures.db || dbStats" class="health-grid">
      <!-- Server: its read failed, so the card keeps its heading and says so. -->
      <div v-if="failures.health" class="health-card" data-test="read-failed-health">
        <h3>Server</h3>
        <p class="read-failed">{{ failures.health }}</p>
        <AspButton class="lone-retry" variant="secondary" size="sm" @click="fetchAll">Try again</AspButton>
      </div>

      <!-- Server checks. `/health` serves `{status, service, checks}` and
           nothing else: the Server and Memory cards that used to sit here read
           `commit`, `uptime`, `go_version` and `memory.*`, which this endpoint
           deliberately does not send (CWE-200, #3865). They rendered nothing in
           production because `health` was undefined; wiring the real shape
           without removing them would have rendered `undefined MB` instead,
           which is worse. What IS served is shown (#5312). -->
      <template v-else-if="health">
        <div class="health-card">
          <h3>Server</h3>
          <div class="info-rows">
            <div class="info-row"><span class="info-label">Service</span><span class="info-value mono">{{ health.service || '—' }}</span></div>
            <div class="info-row"><span class="info-label">Checked at</span><span class="info-value">{{ checkedAt }}</span></div>
          </div>
        </div>

        <!-- A check other than the database's keeps a card of its own. -->
        <div class="health-card" v-for="(value, name) in otherChecks" :key="name">
          <h3>
            {{ capitalize(name) }}
            <span class="status-badge" :class="value">{{ value }}</span>
          </h3>
        </div>
      </template>

      <!-- Database: the connection check's pill, then the statistics or why
           they could not be read. -->
      <div
        v-if="dbCheck || failures.db || dbStats"
        class="health-card"
        :data-test="failures.db ? 'read-failed-db' : 'database-card'"
      >
        <h3>
          Database
          <span v-if="dbCheck" class="status-badge" :class="dbCheck" data-test="database-check">{{ dbCheck }}</span>
        </h3>
        <template v-if="failures.db">
          <p class="read-failed">{{ failures.db }}</p>
          <AspButton class="lone-retry" variant="secondary" size="sm" @click="fetchAll">Try again</AspButton>
        </template>
        <template v-else-if="dbStats">
          <div class="db-summary">
            <span>{{ pluralize(dbStats.table_count, 'table') }}</span>
            <span>{{ pluralize(dbStats.total_rows, 'row') }}</span>
            <span>{{ formatMB(dbStats.total_size_mb) }}</span>
          </div>
          <!-- Folded behind a count, closed by default: 59 near-identical rows
               used to push Refresh four phone screens down (system_3 #11007,
               UX walk AA5). Largest first once opened (sortedDbTables), each
               row's figure kept on one line (formatMB's own fix, plus the wrap
               behaviour §3.133 already built for a long volume path). Native
               <details> needs no open-state tracking of its own and survives
               the 15s auto-refresh since this element itself is never re-created. -->
          <details class="db-tables-disclosure">
            <summary class="db-tables-summary" data-test="db-tables-summary">
              {{ pluralize(dbStats.table_count, 'table') }}
            </summary>
            <div class="info-rows">
              <div v-for="t in sortedDbTables" :key="t.name" class="info-row info-row--wrap">
                <span class="info-label mono">{{ t.name }}</span>
                <span class="info-value">{{ pluralize(t.rows, 'row') }} ({{ formatMB(t.size_mb) }})</span>
              </div>
            </div>
          </details>
        </template>
      </div>
    </div>

    <!-- Disk Overview. A failed read keeps the heading and says so; an
         empty list used to hide the section, so a disk that could not be read
         looked like no section at all (#11003). -->
    <div v-if="failures.disk" class="health-card wide" data-test="read-failed-disk">
      <h3>Disk Usage</h3>
      <p class="read-failed">{{ failures.disk }}</p>
      <AspButton class="lone-retry" variant="secondary" size="sm" @click="fetchAll">Try again</AspButton>
    </div>
    <template v-else-if="disks.length > 0">
      <div class="health-card wide">
        <h3>Disk Usage</h3>
        <div v-for="d in disks" :key="d.mount" class="disk-bar-container">
          <div class="disk-bar-header">
            <span class="disk-bar-label">{{ d.label }}</span>
            <span class="disk-label">{{ d.used_gb }} / {{ d.total_gb }} GB ({{ d.percent_used }}%)</span>
          </div>
          <div class="disk-bar">
            <div class="disk-bar-fill" :style="{ width: d.percent_used + '%' }"></div>
          </div>
        </div>
        <div class="disk-details">
          <div class="disk-stat">
            <span class="info-label">Images</span>
            <span class="info-value">{{ images.total_count }} ({{ formatMB(images.total_size_mb) }})</span>
          </div>
        </div>
      </div>
    </template>

    <!-- Containers. Each card also carries the nightly usage rollup's line and,
         where the server says it can act, a Stop or Start control (system_3
         #10558; design c65900, security c65887, design_conventions §3.144).
         The control is absent, not disabled, where `controllable` is not true:
         the allowlist lives on the monitor and is never copied here. -->
    <!-- A failed read fills the place of what it failed to read, and the
         heading does not move between states (system_3 #12880, design ack
         c82482; UX walk AA-4): the heading stays in the section header, with
         no count or note since there is none, and the failure is a card where
         the grid of containers would be. It was a bare sentence and button
         between two cards. -->
    <template v-if="failures.containers">
      <div class="section-header">
        <h3>Containers</h3>
      </div>
      <div class="health-card wide" data-test="read-failed-containers">
        <p class="read-failed">{{ failures.containers }}</p>
        <AspButton class="lone-retry" variant="secondary" size="sm" @click="fetchAll">Try again</AspButton>
      </div>
    </template>
    <template v-else-if="containers.length > 0">
      <div class="section-header">
        <h3>Containers</h3>
        <span class="container-count">{{ runningCount }} / {{ containers.length }} running</span>
        <span class="usage-as-of" data-test="usage-as-of">{{ usageHeader }}</span>
      </div>
      <p class="section-note">Services without a Stop button keep the cell running and can't be stopped from here.</p>
      <div class="container-grid">
        <div
          v-for="c in containers"
          :key="c.name"
          class="container-card"
          :class="{ stopped: c.status !== 'running' }"
          :data-test="`container-${c.name}`"
        >
          <div class="container-header">
            <span class="container-dot" :class="c.status === 'running' ? 'healthy' : 'unhealthy'"></span>
            <span class="container-name">{{ serviceName(c.name) }}</span>
            <span class="container-status">{{ c.status }}</span>
          </div>

          <template v-if="c.status === 'running'">
            <!-- CPU -->
            <div class="metric-row">
              <span class="metric-label">CPU</span>
              <div class="metric-bar">
                <div class="metric-bar-fill cpu" :style="{ width: Math.min(c.cpu_percent, 100) + '%' }"></div>
              </div>
              <span class="metric-value">{{ c.cpu_percent }}%</span>
            </div>

            <!-- Memory -->
            <div class="metric-row">
              <span class="metric-label">MEM</span>
              <div class="metric-bar">
                <div class="metric-bar-fill mem" :style="{ width: Math.min(c.memory_percent || 0, 100) + '%' }"></div>
              </div>
              <span class="metric-value">{{ c.memory_usage_mb }} MB</span>
            </div>

            <!-- Network -->
            <div class="metric-row network">
              <span class="metric-label">NET</span>
              <span class="metric-value">{{ c.network_rx_mb }} MB in / {{ c.network_tx_mb }} MB out</span>
            </div>

            <div class="container-uptime">{{ c.uptime }}</div>
          </template>

          <!-- The image's size, not the container's disk: volumes keep their
               own section (D2), so this says IMAGE. -->
          <div v-if="c.disk_mb != null" class="metric-row image" data-test="container-image">
            <span class="metric-label">IMAGE</span>
            <span class="metric-value">{{ formatMB(c.disk_mb) }}</span>
          </div>

          <p v-if="usageLine(c)" class="usage-line" data-test="usage-line">{{ usageLine(c) }}</p>

          <div v-if="c.controllable === true" class="container-control">
            <AspButton
              v-if="c.status === 'running'"
              variant="secondary"
              :disabled="Boolean(busy(c).action)"
              data-test="container-stop"
              @click="askStop(c)"
            >
              {{ busy(c).action === 'stop' ? 'Stopping…' : 'Stop' }}
            </AspButton>
            <AspButton
              v-else
              variant="secondary"
              :disabled="Boolean(busy(c).action)"
              data-test="container-start"
              @click="control(c, 'start')"
            >
              {{ busy(c).action === 'start' ? 'Starting…' : 'Start' }}
            </AspButton>
            <p v-if="busy(c).caption" class="control-caption" data-test="control-caption">{{ busy(c).caption }}</p>
            <p v-if="busy(c).error" class="control-error" role="alert" data-test="control-error">{{ busy(c).error }}</p>
          </div>
        </div>
      </div>
    </template>

    <!-- Stop asks first, naming the service and what stops working; Start is
         the undo and asks nothing (security c65887). The usage line is in the
         dialog so the evidence is in front of them when they decide. -->
    <AspModal
      :open="Boolean(stopTarget)"
      :title="stopTarget ? `Stop ${serviceName(stopTarget.name)}?` : 'Stop?'"
      size="sm"
      @update:open="(open) => (open ? null : (stopTarget = null))"
    >
      <!-- Test hook on the body: AspModal's root is a <Teleport>. -->
      <div v-if="stopTarget" data-test="stop-confirm">
        <p>
          {{ serviceName(stopTarget.name) }} will be unreachable until you start it again. It stays stopped
          until you start it here or until the next deploy.
        </p>
        <p v-if="usageLine(stopTarget)" class="confirm-usage">{{ usageLine(stopTarget) }}</p>
      </div>
      <template #footer>
        <AspButton variant="secondary" data-test="stop-cancel" @click="stopTarget = null">Cancel</AspButton>
        <AspButton variant="destructive" data-test="stop-confirm-button" @click="confirmStop">
          {{ stopTarget ? `Stop ${serviceName(stopTarget.name)}` : 'Stop' }}
        </AspButton>
      </template>
    </AspModal>

    <!-- Volumes -->
    <template v-if="volumes.length > 0 && !failures.disk">
      <div class="health-card wide">
        <h3>Volumes</h3>
        <div class="info-rows">
          <div v-for="v in volumes" :key="v.name" class="info-row info-row--wrap">
            <span class="info-label mono">{{ v.name }}</span>
            <!-- A directory monitor cannot enter has no honest size; say so
                 rather than print a dash or a 0 (system_3 #10568, c65612). -->
            <span v-if="v.unreadable" class="info-value info-value--unreadable" data-test="volume-unreadable">monitor can't read it</span>
            <span v-else class="info-value">{{ formatMB(v.size_mb) }}</span>
          </div>
        </div>
      </div>
    </template>

  </div>
</template>

<script>
import ApplicationHeader from '../../components/applications/ApplicationHeader.vue';
import axios from 'axios';
import ReadState from '../../components/ReadState.vue';
import { AspButton, AspModal } from '@aspirant/design-system';
import { HEALTH_READS, partialVerdict } from './healthVerdict.js';
import { utcStamp } from '../../utils/utcStamp.js';

// The rollup's readable service name for a container, by the same rule as
// aspirant-server's serviceNameFromContainer (handlers/service_usage_rollup.go):
// this cell's compose project prefix and instance suffix come off, and a name
// that does not match keeps its raw form rather than being mangled. Calls
// still use the raw container name.
const CONTAINER_NAME = /^aspirant-online-(.+)-\d+$/;
export function serviceNameFromContainer(name) {
  const m = CONTAINER_NAME.exec(name || '');
  return m ? m[1] : name;
}

// After a 202, the status word comes only from a re-read of /containers, never
// from the click (D2): every 2 s, for up to 30 s.
const POLL_EVERY_MS = 2000;
const POLL_FOR_MS = 30000;

const DAY = { day: 'numeric', month: 'short', timeZone: 'UTC' };
const formatDay = (iso) => new Date(iso).toLocaleDateString('en-GB', DAY);

// A full date, time and zone, not "4:17:01 AM" with neither (system_3 #11007,
// UX walk AA5), in the house spelling `YYYY-MM-DD HH:MM UTC` (§3.120 Q5,
// #11010), not the viewer's locale.
const formatCheckedAt = (d) => utcStamp(d);

// The reads that each have their own section. The usage read is an addition
// to the containers, not a section, and keeps its own quiet failure.
// One list with the Admin tile's (healthVerdict.js, system_3 #12877).
const READS = HEALTH_READS;
const LABEL = { health: 'server health', containers: 'containers', disk: 'disk usage', db: 'database statistics' };


// Words for a failed read, keyed on what answered, never err.message (D2).
// Containers and disk come through the server from the monitor, so a gateway
// error there is the monitor not answering.
export function readFailure(key, err) {
  const read = READS.find((r) => r.key === key);
  const res = err && err.response;
  let why;
  if (!res) why = 'no answer came back';
  else if (res.status === 502 || res.status === 503 || res.status === 504) why = `the ${read.source} did not answer`;
  else why = `the server answered with an error (${res.status})`;
  return `Could not read ${LABEL[key]}: ${why}.`;
}

export default {
  components: {
    ApplicationHeader,
    AspButton,
    AspModal,
    ReadState,
  },
  data() {
    return {
      loading: true,
      // The partial banner's Try again while its re-read is in flight.
      retrying: false,
      error: null,
      health: null,
      checkedAt: '',
      containers: [],
      disks: [],
      volumes: [],
      images: { total_count: 0, total_size_mb: 0 },
      dbStats: null,
      // Per read that failed on the latest fetch: the sentence the page shows.
      // Absent means that read returned (#11003).
      failures: {},
      refreshInterval: null,
      // The latest nightly rollup run (GET /system/service-usage). `read` is
      // false until a read answers, so a failed read says nothing rather than
      // "no requests".
      usage: { read: false, asOf: null, services: [] },
      // Per container name: { action: 'stop'|'start'|null, caption, error }.
      controls: {},
      stopTarget: null,
    };
  },
  computed: {
    // One computed block. There were two, and an object literal keeps only
    // the last key of a name, so runningCount was silently dropped and the
    // header read " / 14 running" (system_3 #10558).
    runningCount() {
      return this.containers.filter(c => c.status === 'running').length;
    },
    usageByService() {
      const by = {};
      for (const row of this.usage.services) {
        if (row.kind === 'container') by[row.service_name] = row;
      }
      return by;
    },
    usageHeader() {
      if (!this.usage.read) return '';
      return this.usage.asOf ? `Usage as of ${formatDay(this.usage.asOf)}` : 'No usage read yet';
    },
    // Four-way, and the order matters: a page that is refreshing on its 30s
    // timer already has data, so `loading` only wins on the first read. `empty`
    // is reachable in principle (every endpoint answers, none has anything to
    // say) and must not look like the failure above it.
    readState() {
      if (this.loading) return 'loading';
      if (this.error) return 'failed';
      // "Nothing to show" only when nothing failed: a failed read is a thing
      // to show, in its own section (#11003).
      if (this.failedReads.length === 0 && !this.health && !this.containers.length && !this.disks.length && !this.dbStats) return 'empty';
      return 'ready';
    },
    failedReads() {
      return READS.filter((r) => this.failures[r.key]);
    },
    // "Server and database OK. Containers and disk could not be read."
    partialBanner() {
      return partialVerdict(this.health && !this.failures.health ? this.health : null, this.failedReads.map((r) => r.noun));
    },
    // Largest first (system_3 #11007): the question this card answers is "how
    // big is the database", so the table worth noticing sorts to the top
    // whether that is a lot of rows or a lot of bytes.
    // The database check's word, shown on the Database card (#12880).
    dbCheck() {
      if (!this.health || this.failures.health) return null;
      return this.health.checks?.database || null;
    },
    otherChecks() {
      return Object.fromEntries(Object.entries(this.health?.checks || {}).filter(([name]) => name !== 'database'));
    },
    sortedDbTables() {
      return [...(this.dbStats?.tables || [])].sort(
        (a, b) => (b.size_mb || 0) - (a.size_mb || 0) || (b.rows || 0) - (a.rows || 0)
      );
    },
  },
  methods: {
    formatMB(mb) {
      if (mb == null) return '—';
      // A non-breaking space keeps the figure and its unit on one line
      // (§3.122 P3): on a long table name this used to split as
      // "0.1 / MB" (system_3 #11007, UX walk AA5).
      if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
      return mb.toFixed(1) + ' MB';
    },
    // "1 rows" (system_3 #11007): a count only pluralises past one.
    pluralize(n, singular) {
      return `${(n ?? 0).toLocaleString()} ${n === 1 ? singular : singular + 's'}`;
    },
    capitalize(s) {
      return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
    },
    serviceName(name) {
      return serviceNameFromContainer(name);
    },
    // One line, dates only (security c64843). Null is "no signal", never a
    // false "never used" (D2). Feature rows have no container and are not shown.
    usageLine(c) {
      if (!this.usage.read || !this.usage.asOf) return '';
      const row = this.usageByService[serviceNameFromContainer(c.name)];
      if (!row || row.request_count == null) return 'No usage signal for this service';
      if (row.request_count === 0 || !row.last_used_at) return 'No requests in the last 30 days';
      const n = row.request_count;
      let line = `Last used ${formatDay(row.last_used_at)} · ${n.toLocaleString('en-GB')} ${n === 1 ? 'request' : 'requests'} in 30 days`;
      if (row.request_count_member != null) line += `, ${row.request_count_member.toLocaleString('en-GB')} by members`;
      return line;
    },
    busy(c) {
      return this.controls[c.name] || { action: null, caption: '', error: '' };
    },
    askStop(c) {
      this.stopTarget = c;
    },
    confirmStop() {
      const c = this.stopTarget;
      this.stopTarget = null;
      if (c) this.control(c, 'stop');
    },
    // Words keyed on the server's error code, never err.message (c65900).
    controlError(err, action) {
      const res = err && err.response;
      const code = res && res.data && res.data.error && res.data.error.code;
      const didnt = `The ${action} didn't go through`;
      if (!res) return `${didnt}: the monitor didn't answer.`;
      if (code === 'control_disabled') return "Start and stop aren't set up on this cell yet.";
      if (code === 'not_controllable') return "This service can't be started or stopped from here.";
      // monitor_auth_failed is #10641's mapping of the monitor's 401; a bare
      // 401 is the same fault before that lands.
      if (code === 'monitor_auth_failed' || res.status === 401) return "The monitor refused the server's credentials.";
      if (res.status === 404) return 'No container by that name now. Refresh the page.';
      if (code === 'docker_error') return `${didnt}: Docker refused it.`;
      if (res.status === 502 || res.status === 503 || res.status === 504) return `${didnt}: the monitor didn't answer.`;
      return `${didnt}. Refresh to check.`;
    },
    async readContainers() {
      try {
        const res = await axios.get('/api/system/containers');
        this.containers = res.data.containers || [];
      } catch (err) {
        console.error('Container re-read failed:', err);
      }
    },
    async control(c, action) {
      const name = c.name;
      if (this.busy(c).action) return;
      const before = c.status;
      this.controls[name] = { action, caption: '', error: '' };
      try {
        await axios.post(`/api/system/containers/${encodeURIComponent(name)}/${action}`);
      } catch (err) {
        this.controls[name] = { action: null, caption: '', error: this.controlError(err, action) };
        await this.readContainers();
        return;
      }
      const deadline = Date.now() + POLL_FOR_MS;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
        // The page was left mid-action: nobody is here to read the status,
        // so the re-reads stop (system_3 #10643).
        if (this.left) return;
        await this.readContainers();
        const now = this.containers.find((x) => x.name === name);
        if (!now || now.status !== before) {
          this.controls[name] = { action: null, caption: '', error: '' };
          return;
        }
        if (Date.now() >= deadline) {
          const verb = action === 'stop' ? 'Stop' : 'Start';
          this.controls[name] = {
            action: null,
            caption: `${verb} sent; the monitor still reports ${now.status}. Refresh to check.`,
            error: '',
          };
          return;
        }
      }
    },
    // The partial banner's Try again: one re-read of every endpoint, disabled
    // and reading "Trying again…" until it has answered (§3.188 Decision 1's
    // busy state, system_3 #12884).
    async tryAgain() {
      if (this.retrying) return;
      this.retrying = true;
      try {
        await this.fetchAll();
      } finally {
        this.retrying = false;
      }
    },
    async fetchAll() {
      this.loading = this.disks.length === 0;
      this.error = null;
      try {
        const [healthRes, containersRes, diskRes, dbRes, usageRes] = await Promise.allSettled([
          axios.get('/api/health'),
          axios.get('/api/system/containers'),
          axios.get('/api/system/disk'),
          axios.get('/api/system/db-stats'),
          axios.get('/api/system/service-usage'),
        ]);

        if (healthRes.status === 'fulfilled') {
          // `/health` serves `{status, service, checks}` flat — read live at
          // 2026-09-06T04:52Z. It has never served the commit/uptime/memory
          // fields this page's cards were written against: `misc.go:14-18`
          // records them being dropped from this unauthenticated surface under
          // CWE-200 (#3865), and names this file as a reader of fields it does
          // not serve. Reading `.data.data` therefore left `health` undefined
          // and the whole banner block silently unrendered in production
          // (#5312). Reading the flat body renders what is actually served;
          // the rows for the unserved fields are gone rather than printing
          // `undefined MB` at an operator.
          this.health = healthRes.value.data;
          this.checkedAt = formatCheckedAt(new Date());
        }

        if (containersRes.status === 'fulfilled') {
          this.containers = containersRes.value.data.containers || [];
        }

        if (diskRes.status === 'fulfilled') {
          this.disks = diskRes.value.data.disks || [];
          this.volumes = diskRes.value.data.volumes || [];
          this.images = diskRes.value.data.images || { total_count: 0, total_size_mb: 0 };
        }

        if (dbRes.status === 'fulfilled') {
          this.dbStats = dbRes.value.data.data;
        }

        // `{status, data: {as_of, services}}`; `as_of: null` before the first
        // nightly run. A failed read leaves the last good one in place.
        if (usageRes.status === 'fulfilled') {
          const d = (usageRes.value.data && usageRes.value.data.data) || {};
          this.usage = { read: true, asOf: d.as_of || null, services: d.services || [] };
        }

        const failures = {};
        [
          ['health', healthRes],
          ['containers', containersRes],
          ['disk', diskRes],
          ['db', dbRes],
        ].forEach(([key, r]) => {
          if (r.status === 'rejected') failures[key] = readFailure(key, r.reason);
        });
        this.failures = failures;

        // Show error only if all requests failed. The usage read is an
        // addition to the containers, not a page of its own, so it does not
        // count toward "nothing answered".
        const allFailed = [healthRes, containersRes, diskRes, dbRes].every(r => r.status === 'rejected');
        if (allFailed) {
          this.error = 'all-endpoints-failed';
        }
      } catch (err) {
        // The transport detail goes to the console, where it helps; the page
        // says what happened in words the operator can act on (#5302).
        console.error('System health fetch failed unexpectedly:', err);
        this.error = 'unexpected';
      }
      this.loading = false;
    },
  },
  mounted() {
    this.fetchAll();
    this.refreshInterval = setInterval(() => this.fetchAll(), 30000);
  },
  beforeUnmount() {
    clearInterval(this.refreshInterval);
    // Not reactive on purpose: only the poll in `control()` reads it.
    this.left = true;
  },
};
</script>

<style scoped>
/* The shell's .app-main carries the one gutter and .page the one title y
   (system_3 #9192, #9501): no root padding, no 100vh box (it scrolled 64 px
   past the content), nothing centred at page level (§3.114). */
.system-health-view {
  width: 100%;
  max-width: 900px;
  margin: 0;
  color: var(--text-on-light);
}

.page-subtitle {
  color: var(--text-muted);
  font-weight: normal;
  margin-bottom: var(--space-xl);
}

.loading-text {
  color: var(--text-muted);
  font-size: var(--text-lg);
  margin-top: var(--space-2xl);
}

/* A failed read inside a dark card takes the card's ink (#11003). Every
   failed read is in a card now (#12880). Words, not colour, carry the
   failure (D2). */
.read-failed {
  color: inherit;
  margin: 0 0 var(--space-md) 0;
}

.error-text {
  color: var(--feedback-error);
  margin-bottom: var(--space-lg);
}

/* Status Banner */
.status-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-xl);
  border-radius: var(--radius-lg);
  margin-bottom: var(--space-xl);
  font-weight: 600;
  font-size: var(--text-lg);
}

.status-banner.healthy {
  background-color: var(--surface-elevated);
  border: 2px solid var(--feedback-success);
  color: var(--feedback-success);
}

/* The warning treatment: the design system's warning tint and the ink made
   for it (TOKENS.md, #1970). Brand amber on the elevated ground measured well
   under AA in light, and a partial-failure banner is read first (#11003). */
.status-banner.degraded {
  background-color: var(--surface-elevated);
  background-image: linear-gradient(var(--feedback-warning-bg), var(--feedback-warning-bg));
  border: 2px solid var(--feedback-warning);
  color: var(--feedback-warning-text);
}

/* `ok` is what the server actually sends — `{"status":"ok"}`, read live
   2026-09-06T04:52Z. Only `healthy` and `degraded` were styled, so the banner
   has been rendering as bare unstyled text for the one value it receives: no
   box, no border, no dot. It looked deliberate in the frame and was not.
   `unknown` is the guarded fallback added with #5317 and gets the muted
   treatment on purpose — an unrecognised status is not a healthy one. */
.status-banner.ok {
  background-color: var(--surface-elevated);
  border: 2px solid var(--feedback-success);
  color: var(--feedback-success);
}

.status-banner.unknown {
  background-color: var(--surface-elevated);
  border: 2px solid var(--border-subtle);
  color: var(--text-muted);
}

.status-label {
  /* A 12rem start, not `auto`: with `auto` the label starts as its whole
     sentence, which at 390 is wider than the row, so the wrap put the words
     on a new line and left the dot alone above them (system_3 #12884, UX
     walk AA-5). The words now wrap beside the dot; the button drops under
     them when the row is too narrow. */
  flex: 1 1 12rem;
  min-width: 0;
  /* The dot and the words share the first line's baseline, so the dot stays
     on the first line when the words wrap to two or three. */
  align-self: baseline;
}

.status-dot {
  flex-shrink: 0;
  align-self: baseline;
  width: 12px;
  height: 12px;
  border-radius: var(--radius-full);
  display: inline-block;
}

.status-dot.healthy {
  background-color: var(--feedback-success);
}

.status-dot.degraded {
  background-color: var(--feedback-warning-text);
}

.status-dot.ok {
  background-color: var(--feedback-success);
}

.status-dot.unknown {
  background-color: var(--text-muted);
}

/* Health Grid */
.health-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  /* Each card its own height: the Database card grows when its table list
     opens, and Server is not stretched to an empty match (#12880). */
  align-items: start;
  gap: var(--space-lg);
  width: 100%;
  margin-bottom: var(--space-lg);
}

/* Status Badge */
.status-badge {
  font-size: var(--text-xs);
  padding: var(--space-2xs) var(--space-sm);
  border-radius: var(--radius-sm);
  font-weight: 600;
  text-transform: uppercase;
}

/* White text on a status fill needs the fill's -solid step to clear 4.5:1
   (D9): white is 2.67:1 on --feedback-success and 3.59:1 on
   --feedback-error, but 5.13:1 on --feedback-success-solid and 5.62:1 on
   --feedback-error-solid. AspButton's danger fill took the same step
   (system_3 #14320, UX walk AA.1). */
.status-badge.healthy,
.status-badge.connected {
  background-color: var(--feedback-success-solid);
  color: var(--text-on-dark);
}

/* `/health`'s only check (`database`) sends exactly "connected", "error" or
   "unavailable" (aspirant-server handlers/misc.go). "error" had no rule, so
   it fell through to the h3's own heading ink and read as a bare amber word,
   not a status pill (system_3 #11007, folded in from design_agent c68758 on
   #11003). */
.status-badge.unhealthy,
.status-badge.unavailable,
.status-badge.error {
  background-color: var(--feedback-error-solid);
  color: var(--text-on-dark);
}

/* Shared card styles */
/* The card is dark in both themes, so it owns its own ink (§3.18) instead of
   inheriting the page's: --text-muted derives from currentColor, and with no
   color set here that was the page ink, #424242, which is the card's own
   colour in light theme (system_3 #10578). */
.health-card {
  background-color: var(--surface-card);
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-xl);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.health-card.wide {
  width: 100%;
}

.health-card h3 {
  color: var(--text-heading-card);
  font-size: var(--text-md);
  font-weight: var(--font-weight-bold);
  margin: 0 0 var(--space-md) 0;
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

/* Disk bar */
.disk-bar-container {
  margin-bottom: var(--space-md);
}

.disk-bar-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: var(--space-2xs);
}

.disk-bar-label {
  color: var(--text-on-dark);
  font-size: var(--text-sm);
  font-weight: 600;
}

.disk-bar {
  height: 20px;
  background-color: var(--surface-card-inner);
  border-radius: var(--radius-sm);
  overflow: hidden;
  margin-bottom: var(--space-xs);
}

.disk-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--feedback-success), var(--brand-primary));
  border-radius: var(--radius-sm);
  transition: width 0.5s ease;
}

.disk-label {
  color: var(--text-muted);
  font-size: var(--text-sm);
}

.disk-details {
  display: flex;
  gap: var(--space-xl);
}

.disk-stat {
  display: flex;
  gap: var(--space-sm);
}

/* Section header */
.section-header {
  display: flex;
  align-items: baseline;
  gap: var(--space-md);
  width: 100%;
  margin-bottom: var(--space-md);
}

.section-header h3 {
  /* A section heading on the page ground, not in a card, so it takes the
     page's heading ink, as the h1 and h2 do, and not the amber made for
     headings on the dark card: that amber was 1.41:1 on the light page
     (system_3 #14320, UX walk AA.1; §1.2, D9). The size is the section
     step (§3.120 Q1, #11010). */
  color: var(--text-on-light);
  font-size: var(--text-lg);
  margin: 0;
}

.container-count {
  color: var(--text-muted);
  font-size: var(--text-sm);
}

.usage-as-of {
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin-left: auto;
}

.section-note {
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin: 0 0 var(--space-md) 0;
}

.usage-line {
  color: var(--text-muted);
  font-size: var(--text-xs);
  margin: var(--space-xs) 0 0 0;
}

/* The control sits at the card foot, on the card's own content gutter. */
.container-control {
  margin-top: var(--space-md);
}

.control-caption,
.control-error {
  font-size: var(--text-xs);
  margin: var(--space-xs) 0 0 0;
}

.control-caption {
  color: var(--text-muted);
}

/* The card is dark in both themes (§3.18). */
.control-error {
  color: var(--feedback-error-text-on-dark, var(--feedback-error));
}

.confirm-usage {
  color: var(--text-muted);
}

/* Container grid */
.container-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-md);
  width: 100%;
  margin-bottom: var(--space-lg);
}

.container-card {
  background-color: var(--surface-card);
  color: var(--text-on-dark);
  border: 2px solid var(--border-card);
  border-radius: var(--radius-xl);
  padding: var(--space-lg);
}

.container-header {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin-bottom: var(--space-md);
}

.container-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  flex-shrink: 0;
}

.container-dot.healthy {
  background-color: var(--feedback-success);
}

.container-dot.unhealthy {
  background-color: var(--feedback-error);
}

.container-name {
  color: var(--text-on-dark);
  font-weight: 600;
  font-size: var(--text-sm);
  flex: 1;
}

.container-status {
  color: var(--text-muted);
  font-size: var(--text-xs);
  text-transform: uppercase;
}

/* Metric rows */
.metric-row {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin-bottom: var(--space-xs);
}

.metric-label {
  color: var(--text-muted);
  font-size: var(--text-xs);
  width: 30px;
  flex-shrink: 0;
  font-weight: 600;
}

.metric-bar {
  flex: 1;
  height: 6px;
  background-color: var(--surface-card-inner);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.metric-bar-fill {
  height: 100%;
  border-radius: var(--radius-sm);
  transition: width 0.5s ease;
}

.metric-bar-fill.cpu {
  background-color: var(--brand-primary);
}

.metric-bar-fill.mem {
  background-color: var(--feedback-success);
}

.metric-value {
  color: var(--text-muted);
  font-size: var(--text-xs);
  min-width: 60px;
  text-align: right;
  font-family: monospace;
}

.metric-row.network {
  justify-content: space-between;
}

.metric-row.network .metric-value {
  min-width: auto;
}

.container-uptime {
  color: var(--text-muted);
  font-size: var(--text-xs);
  margin-top: var(--space-xs);
  text-align: right;
}

/* Info rows */
.info-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.info-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  padding: var(--space-2xs) 0;
  border-bottom: 1px solid var(--surface-card-inner);
}

.info-row:last-child {
  border-bottom: none;
}

.info-label {
  color: var(--text-muted);
  font-size: var(--text-sm);
}

.info-value {
  color: var(--text-on-dark);
  font-size: var(--text-sm);
  text-align: right;
}

.info-value--unreadable {
  color: var(--text-muted);
  white-space: nowrap;
}

/* A row that cannot fit its label and its value on one line puts the value
   on the next line, right-aligned, so neither breaks mid-word (390px,
   c65622). Shared by Volumes (a long path) and the Database table list (a
   long table name, system_3 #11007) — one rule, two call sites. */
.info-row--wrap {
  flex-wrap: wrap;
  column-gap: var(--space-sm);
}

.info-row--wrap .info-value {
  margin-left: auto;
  white-space: nowrap;
}

.info-row--wrap .info-label {
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.mono {
  font-family: monospace;
  font-size: var(--text-xs);
}

/* DB summary */
/* In the half column the totals break between their three figures, never
   inside one (#12880, design c82482). */
.db-summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2xs) var(--space-xl);
  color: var(--text-muted);
  font-size: var(--text-sm);
  margin-bottom: var(--space-md);
  padding-bottom: var(--space-sm);
  border-bottom: 1px solid var(--surface-card-inner);
}

.db-summary > span {
  white-space: nowrap;
}

/* Closed by default (system_3 #11007, §3.17's spirit): a native <details>
   needs no script for keyboard, focus ring or the open/close state itself. */
.db-tables-summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  color: var(--text-on-dark);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
  list-style: none;
}

/* The native marker, replaced with a caret that rotates open (same disclosure
   affordance as a details/summary elsewhere in the DS), so the row still
   reads as clickable without the browser's own bullet. */
.db-tables-summary::-webkit-details-marker {
  display: none;
}

.db-tables-summary::before {
  content: '▸';
  display: inline-block;
  margin-right: var(--space-sm);
  color: var(--text-muted);
  transition: transform var(--transition-moderate);
}

.db-tables-disclosure[open] .db-tables-summary::before {
  transform: rotate(90deg);
}

.db-tables-disclosure .info-rows {
  margin-top: var(--space-sm);
}

/* Refresh button — beside the verdict banner now, not the page's last
   element (system_3 #11007). Layout only — visuals from AspButton. */
.btn-refresh {
  margin-left: auto;
  flex-shrink: 0;
}

/* Mobile */
@media (max-width: 768px) {
  .health-grid {
    grid-template-columns: 1fr;
  }

  .container-grid {
    grid-template-columns: 1fr;
  }

  .disk-details {
    flex-direction: column;
    gap: var(--space-xs);
  }

  .db-summary {
    flex-direction: column;
    gap: var(--space-xs);
  }
}

/* Below 640px the control takes the card's full width (§3.114). */
@media (max-width: 639px) {
  .container-control :deep(button) {
    width: 100%;
  }

  .section-header {
    flex-wrap: wrap;
  }
}
/* Below 640px a Try again is the one control of its banner or failed card, a
   labelled button alone in its slot, so it takes the 44px touch target at its
   natural width; unchanged from 640px up (§3.99 as amended by system_3 #14491;
   UX walk AA:1, system_3 #15183). Under its container's class, as on
   ReadState (#14329): AspButton's own `.btn--size-sm` 24px minimum has a
   class's weight too, and loads later. */
@media (max-width: 639.98px) {
  .status-banner .lone-retry,
  .health-card .lone-retry {
    min-height: 44px;
  }
}
</style>
