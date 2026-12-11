import { useEffect, useState } from "react";
import ai from "../api/ai";

const getErrorMessage = (error) =>
  error.response?.data?.detail || "Agent activity could not be loaded.";

const formatDate = (value) => value ? new Date(value).toLocaleString() : "—";

export default function AgentActivityPage() {
  const [workflows, setWorkflows] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    ai.get("/activity?limit=50")
      .then(({ data }) => setWorkflows(data))
      .catch((requestError) => setError(getErrorMessage(requestError)))
      .finally(() => setLoading(false));
  }, []);

  const inspectWorkflow = async (workflowId) => {
    setDetailLoading(true);
    setError("");
    try {
      const { data } = await ai.get(`/activity/${workflowId}`);
      setSelected(data);
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="page-stack agent-activity-page">
      <section className="scheduling-header">
        <p className="hero-copy">Inspect persisted workflows, tool calls, approvals, latency, and outcomes.</p>
        <span className="status-pill ok">Live database records</span>
      </section>

      {error ? <p className="feedback-banner error">{error}</p> : null}
      {loading ? <div className="empty-state">Loading workflow activity...</div> : null}
      {!loading && workflows.length === 0 ? (
        <div className="empty-state">No agent workflows have been recorded yet.</div>
      ) : null}

      <section className="activity-layout">
        <div className="activity-list">
          {workflows.map((workflow) => (
            <button
              type="button"
              className={`activity-row ${selected?.workflow?.workflowId === workflow.workflowId ? "selected" : ""}`}
              key={workflow.workflowId}
              onClick={() => inspectWorkflow(workflow.workflowId)}
            >
              <div className="activity-row-main">
                <span className={`activity-status-dot ${workflow.status}`} />
                <div>
                  <strong>{workflow.userRequest}</strong>
                  <p>{workflow.intent || "Unclassified"} · {formatDate(workflow.createdAt)}</p>
                </div>
              </div>
              <div className="activity-row-metrics">
                <span>{workflow.status}</span>
                <small>{workflow.approvalStatus} approval</small>
                <small>{workflow.executionDurationMs || 0} ms · {workflow.eventCount} events</small>
              </div>
            </button>
          ))}
        </div>

        <aside className="activity-detail panel">
          {detailLoading ? <p>Loading execution timeline...</p> : null}
          {!detailLoading && !selected ? <p>Select a workflow to inspect its execution timeline.</p> : null}
          {!detailLoading && selected ? (
            <>
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Workflow</p>
                  <h2>{selected.workflow.status}</h2>
                </div>
              </div>
              <dl className="activity-facts">
                <dt>ID</dt><dd>{selected.workflow.workflowId}</dd>
                <dt>Intent</dt><dd>{selected.workflow.intent || "—"}</dd>
                <dt>Agent</dt><dd>{selected.workflow.currentAgent}</dd>
                <dt>Approval</dt><dd>{selected.workflow.approvalStatus}</dd>
                <dt>Retries</dt><dd>{selected.workflow.retryCount}</dd>
                <dt>Outcome</dt><dd>{selected.workflow.finalOutcome || "—"}</dd>
              </dl>
              <div className="activity-timeline">
                {selected.logs.map((log) => (
                  <article key={log.id} className={`activity-log ${log.status}`}>
                    <span />
                    <div>
                      <strong>{log.agentName}</strong>
                      <p>{log.toolName || log.eventType} · {log.status}</p>
                      {log.errorMessage ? <p className="activity-error">{log.errorMessage}</p> : null}
                    </div>
                    <small>{log.durationMs != null ? `${log.durationMs} ms` : "—"}</small>
                  </article>
                ))}
              </div>
            </>
          ) : null}
        </aside>
      </section>
    </div>
  );
}
