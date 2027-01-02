// Files area uploads in parts (system_3 #15417).
//
// One request carrying a whole file stops at 25 MB here (nginx) and at 100 MB
// whatever nginx allows (Cloudflare, per request). So a file goes to
// aspirant-server's upload-session API instead: open a session, send the file
// as parts of the size the server names (16 MiB), in order, each retried alone
// if it fails, then complete, which answers the stored file's sha256. The
// server refuses a part of the wrong length, a name already taken, and the
// quota, with a message this module hands back as the failure's reason.
import axios from 'axios';

export const MAX_PART_ATTEMPTS = 3;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The reason a failed request gives, in words a member can act on.
export function uploadErrorReason(err) {
  const res = err && err.response;
  if (!res) return 'the connection failed';
  // The API's own message (a string, or {message}), never axios's.
  const apiError = res.data?.error;
  const message = typeof apiError === 'string' ? apiError : apiError?.message;
  if (message) return message;
  if (res.status === 413) return 'a request was larger than the site accepts';
  return `the server answered ${res.status}`;
}

// A failed part is worth sending again only when the failure may pass: no
// answer at all, a server or gateway error, or a rate limit. A 4xx refusal
// (a bad name, the quota, a missing session) would only be refused again.
function worthRetrying(err) {
  const res = err && err.response;
  return !res || res.status >= 500 || res.status === 408 || res.status === 429;
}

// uploadInParts sends one file; scope is 'my' or 'shared'. onProgress is
// called with (bytesSent, totalBytes). Resolves to the server's
// {sha256, size, filename}; rejects with the failing request's error, after
// abandoning the session so its reservation does not hold the quota for 24 h.
export async function uploadInParts(file, { scope, path }, { onProgress, sleep = wait } = {}) {
  const opened = await axios.post('/api/files/uploads', {
    scope,
    path,
    filename: file.name,
    size: file.size,
  });
  const { id, part_size: partSize, parts } = opened.data.data;
  const sent = new Array(parts).fill(0);
  const report = () => {
    if (onProgress) onProgress(sent.reduce((a, b) => a + b, 0), file.size);
  };
  try {
    for (let n = 0; n < parts; n++) {
      const part = file.slice(n * partSize, Math.min(file.size, (n + 1) * partSize));
      for (let attempt = 1; ; attempt++) {
        try {
          await axios.put(`/api/files/uploads/${id}/parts/${n}`, part, {
            headers: { 'Content-Type': 'application/octet-stream' },
            onUploadProgress: (e) => {
              sent[n] = Math.min(e.loaded || 0, part.size);
              report();
            },
          });
          sent[n] = part.size;
          report();
          break;
        } catch (err) {
          sent[n] = 0;
          report();
          if (attempt >= MAX_PART_ATTEMPTS || !worthRetrying(err)) throw err;
          await sleep(1000 * attempt);
        }
      }
    }
    const done = await axios.post(`/api/files/uploads/${id}/complete`);
    return done.data.data;
  } catch (err) {
    axios.delete(`/api/files/uploads/${id}`).catch(() => {});
    throw err;
  }
}

// uploadEmpty sends a 0-byte file the old way: a session is for bytes, and
// the server refuses one of size 0.
export async function uploadEmpty(file, { scope, path }) {
  const base = scope === 'shared' ? '/api/files/shared/upload' : '/api/files/upload';
  const formData = new FormData();
  formData.append('file', file);
  const query = path ? `?path=${encodeURIComponent(path)}` : '';
  await axios.post(base + query, formData);
  return { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', size: 0, filename: file.name };
}
