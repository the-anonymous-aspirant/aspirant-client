import axios from 'axios';

const API_BASE = '/api/browser-flows';

// The status beside the message: no response (null) or 500 and above is the
// service being down, a 4xx is a refusal (system_3 design_conventions §3.188
// Decision 5, #13101). A string alone cannot tell the two apart.
function extractStatus(err) {
  return err.response?.status ?? null;
}

function extractError(err, fallback) {
  return (
    err.response?.data?.error?.message ||
    err.response?.data?.detail ||
    // `err.message ||` sat here. Every caller already passes product prose as
    // `fallback`, and axios always has a message, so the good copy was
    // unreachable (#5304).
    fallback
  );
}

export function useBrowserFlows() {
  async function listFlows() {
    try {
      const resp = await axios.get(API_BASE);
      return { flows: resp.data || [], error: null, status: null };
    } catch (err) {
      return {
        flows: [],
        error: extractError(err, 'Could not fetch flows'),
        status: extractStatus(err),
      };
    }
  }

  async function listRuns(flowId, { limit = 20, offset = 0 } = {}) {
    try {
      const resp = await axios.get(`${API_BASE}/${flowId}/runs`, {
        params: { limit, offset },
      });
      return {
        runs: resp.data.runs || [],
        total: resp.data.total ?? 0,
        limit: resp.data.limit ?? limit,
        offset: resp.data.offset ?? offset,
        error: null,
        status: null,
      };
    } catch (err) {
      return {
        runs: [],
        total: 0,
        limit,
        offset,
        error: extractError(err, 'Could not fetch runs'),
        status: extractStatus(err),
      };
    }
  }

  async function triggerRun(flowId) {
    try {
      const resp = await axios.post(`${API_BASE}/${flowId}/run`);
      return { run: resp.data, error: null, status: null };
    } catch (err) {
      return {
        run: null,
        error: extractError(err, 'Could not trigger run'),
        status: extractStatus(err),
      };
    }
  }

  async function cancelRun(flowId, runId) {
    try {
      const resp = await axios.post(`${API_BASE}/${flowId}/runs/${runId}/cancel`);
      return { run: resp.data, error: null, status: null };
    } catch (err) {
      return {
        run: null,
        error: extractError(err, 'Could not cancel run'),
        status: extractStatus(err),
      };
    }
  }

  async function getFlowHealth(flowId, { window: healthWindow = 20 } = {}) {
    try {
      const resp = await axios.get(`${API_BASE}/${flowId}/health`, {
        params: { window: healthWindow },
      });
      return { health: resp.data, error: null, status: null };
    } catch (err) {
      return {
        health: null,
        error: extractError(err, 'Could not fetch flow health'),
        status: extractStatus(err),
      };
    }
  }

  async function getRunDetail(flowId, runId) {
    try {
      const resp = await axios.get(`${API_BASE}/${flowId}/runs/${runId}`);
      return { run: resp.data, error: null, status: null };
    } catch (err) {
      return {
        run: null,
        error: extractError(err, 'Could not fetch run detail'),
        status: extractStatus(err),
      };
    }
  }

  return { listFlows, listRuns, triggerRun, cancelRun, getFlowHealth, getRunDetail };
}
