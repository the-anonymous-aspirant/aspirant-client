// What GET /api/health covers, in words: the server itself plus every check it
// reports ("Server and database OK"). Shared by the System Health page's
// partial banner and the Admin home tile (system_3 #11009, #12877), so the two
// cannot word one reading differently. It names its coverage on purpose: the server's
// status says nothing about containers or disk, and a bare "OK" here is the
// over-claim #11003 removed from the page.

export const joinNames = (names) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export function serverVerdict(health) {
  const covers = ['Server', ...Object.keys((health && health.checks) || {})];
  return `${joinNames(covers)} ${((health && health.status) || 'unknown').toUpperCase()}`;
}

// The page's four reads, each with its own section (system_3 #11003). The
// Admin tile makes the same four, so a read the page reports as failed is
// never left off the tile that opens it (system_3 #12877, UX walk AA-1, D2).
export const HEALTH_READS = [
  { key: 'health', noun: 'server health', source: 'server', url: '/api/health' },
  { key: 'containers', noun: 'containers', source: 'monitor', url: '/api/system/containers' },
  { key: 'disk', noun: 'disk', source: 'monitor', url: '/api/system/disk' },
  { key: 'db', noun: 'database statistics', source: 'server', url: '/api/system/db-stats' },
];

// "Server and database OK. Containers and disk could not be read." `health`
// is the server's reading, or null when its own read failed; `failedNouns`
// names the reads that failed, at least one.
export function partialVerdict(health, failedNouns) {
  const sentences = [];
  if (health) sentences.push(`${serverVerdict(health)}.`);
  const failed = joinNames(failedNouns);
  sentences.push(`${failed.charAt(0).toUpperCase()}${failed.slice(1)} could not be read.`);
  return sentences.join(' ');
}
