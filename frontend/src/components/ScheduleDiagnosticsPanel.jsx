import { useState } from "react";
import { Link } from "react-router-dom";
import { buildDiagnosticsViewModel } from "../utils/scheduleDiagnostics";

export function ScheduleDiagnosticsPanel({
  scheduleResult,
  candidateNameById,
  onSelectTab,
}) {
  const [expandedKeys, setExpandedKeys] = useState({});
  const viewModel = buildDiagnosticsViewModel({
    scheduleResult,
    candidateNameById,
  });

  if (!viewModel) return null;

  const { summary, interviews, isExecutionError, execution, hasDiagnostics } =
    viewModel;

  function toggleExpanded(key) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  if (isExecutionError) {
    return (
      <div className="diagnostics-panel" role="region" aria-label="Schedule diagnostics">
        <div className="diagnostics-summary-card">
          <div className="diagnostics-summary-top">
            <h3 className="card-title" style={{ margin: 0 }}>
              Schedule generation issue
            </h3>
            <span className="status-badge status-badge-missing">System error</span>
          </div>
          <p className="event-meta" style={{ marginTop: "var(--space-2)" }}>
            {execution?.message || summary.headline}
          </p>
        </div>
      </div>
    );
  }

  if (summary.unscheduledCount === 0 && interviews.length === 0) {
    return null;
  }

  return (
    <div
      className="diagnostics-panel"
      role="region"
      aria-label="Unscheduled interview diagnostics"
    >
      <div className="diagnostics-summary-card">
        <div className="diagnostics-summary-top">
          <div>
            <h3 className="card-title" style={{ marginBottom: "var(--space-1)" }}>
              Unscheduled interviews ({summary.unscheduledCount})
            </h3>
            <p className="event-meta" style={{ margin: 0 }}>
              {summary.headline}
            </p>
          </div>
          <div className="diagnostics-kpi-pills">
            <span className="meta-pill">Requested: {summary.totalRequested}</span>
            <span className="status-badge status-badge-active">
              Scheduled: {summary.scheduledCount}
            </span>
            <span className="status-badge status-badge-missing">
              Unscheduled: {summary.unscheduledCount}
            </span>
          </div>
        </div>
        {!hasDiagnostics && (
          <p className="form-hint" style={{ marginTop: "var(--space-2)" }}>
            Generate a new schedule to see detailed constraint checks and suggested next steps.
          </p>
        )}
      </div>

      <div className="diagnostics-list">
        {interviews.map((item, idx) => {
          const isExpanded = Boolean(expandedKeys[item.key]);
          const panelId = `diag-panel-${idx}`;
          const hasExpandableDetails =
            item.checks.length > 0 ||
            item.suggestedActions.length > 0 ||
            Boolean(item.confidence);

          return (
            <div key={item.key} className="diagnostics-item">
              <div className="diagnostics-item-header">
                <div className="diagnostics-item-main">
                  <div className="diagnostics-item-title-row">
                    <strong>
                      {item.candidateName} &middot; {item.roundId}
                    </strong>
                    <span className="status-badge status-badge-missing">
                      {item.primaryReason.label}
                    </span>
                    {item.confidence && (
                      <span
                        className={`meta-pill confidence-badge-${item.confidence.tone}`}
                        title={item.confidence.description}
                      >
                        {item.confidence.label}
                      </span>
                    )}
                    {item.severity === "warning" && (
                      <span className="meta-pill">Partial run warning</span>
                    )}
                  </div>
                  <p className="event-meta" style={{ marginTop: "var(--space-1)" }}>
                    {item.summary}
                  </p>
                </div>

                {hasExpandableDetails && (
                  <button
                    type="button"
                    className="btn btn-secondary diagnostics-toggle-btn"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                    onClick={() => toggleExpanded(item.key)}
                  >
                    {isExpanded ? "Hide details" : "Why?"}
                  </button>
                )}
              </div>

              {isExpanded && hasExpandableDetails && (
                <div id={panelId} className="diagnostics-details">
                  {item.confidence && (
                    <p className="form-hint" style={{ marginBottom: "var(--space-3)" }}>
                      <strong>{item.confidence.label}:</strong>{" "}
                      {item.confidence.description}
                    </p>
                  )}

                  {item.checks.length > 0 && (
                    <div className="diagnostics-section">
                      <h4 className="diagnostics-subheading">Constraint checks</h4>
                      <ul className="diagnostics-checks-list">
                        {item.checks.map((chk, chkIdx) => (
                          <li
                            key={`${item.key}-chk-${chkIdx}`}
                            className="diagnostics-check-row"
                          >
                            <span
                              className={`meta-pill check-pill-${chk.tone}`}
                            >
                              {chk.statusLabel}
                            </span>
                            <span className="diagnostics-check-label">
                              {chk.label}
                              {chk.detail ? ` — ${chk.detail}` : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="diagnostics-section">
                    <h4 className="diagnostics-subheading">Suggested next steps</h4>
                    {item.suggestedActions.length === 0 ? (
                      <p className="event-meta">
                        No automatic suggestion available for this case. Review event availability and configuration.
                      </p>
                    ) : (
                      <ul className="diagnostics-actions-list">
                        {item.suggestedActions.map((act, actIdx) => (
                          <li
                            key={`${item.key}-act-${actIdx}`}
                            className="diagnostics-action-row"
                          >
                            <span>{act.action}</span>
                            {act.target?.type === "route" && (
                              <Link
                                to={act.target.to}
                                className="btn btn-secondary diagnostics-action-link"
                              >
                                {act.target.label}
                              </Link>
                            )}
                            {act.target?.type === "tab" && onSelectTab && (
                              <button
                                type="button"
                                className="btn btn-secondary diagnostics-action-link"
                                onClick={() => onSelectTab(act.target.tab)}
                              >
                                {act.target.label}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
