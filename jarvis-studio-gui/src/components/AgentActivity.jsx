import { useState } from "react";
import StateMessage from "./StateMessage";
import ModalPanel from "./ModalPanel";
import { stepIcon } from "../hooks/agentActivity";
import { ACTIVE_TASK_STATES, TERMINAL_TASK_STATES } from "../hooks/taskCenter";
import { taskDisplayState, TASK_LABELS } from "../hooks/workflowTasks";
import { toolPerformance } from "../brain/toolMetrics";
import { t } from "../i18n";

const STATUS = {
  accepted: { label: "accepted", cls: "activity-pill--run" },
  queued: { label: "queued", cls: "activity-pill--run" },
  recovering: { label: "recovering…", cls: "activity-pill--run" },
  planning: { label: "planning…", cls: "activity-pill--run" },
  policy_check: { label: "safety check…", cls: "activity-pill--run" },
  executing: { label: "working…", cls: "activity-pill--run" },
  verifying: { label: "checking…", cls: "activity-pill--run" },
  waiting_for_unlock: { label: "waiting for unlock", cls: "activity-pill--wait" },
  waiting_for_approval: { label: "approval needed", cls: "activity-pill--wait" },
  suspended: { label: "suspended safely", cls: "activity-pill--wait" },
  cancelling: { label: "stopping…", cls: "activity-pill--fail" },
  cancelled: { label: "cancelled", cls: "activity-pill--fail" },
  succeeded: { label: "verified ✓", cls: "activity-pill--ok" },
  running: { label: "running…", cls: "activity-pill--run" },
  done: { label: "done ✓", cls: "activity-pill--ok" },
  failed: { label: "failed ✕", cls: "activity-pill--fail" },
  stopped: { label: "stopped", cls: "activity-pill--fail" },
};

function taskIcon(task) {
  if (task.kind === "workflow") return "WF";
  if (task.kind === "phone" || task.source === "phone") return "PH";
  if (task.kind === "browser") return "WEB";
  return "PC";
}

function printable(value) {
  if (typeof value === "string") return value;
  try {
    const text = JSON.stringify(value);
    return text.length > 600 ? `${text.slice(0, 600)}…` : text;
  } catch {
    return String(value || "");
  }
}

function planLines(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.map((step, index) => {
    if (typeof step === "string") return step;
    if (!step || typeof step !== "object") return t("Step {n}", { n: index + 1 });
    return (
      step.description ||
      step.action ||
      step.type ||
      step.step_id ||
      t("Step {n}", { n: index + 1 })
    );
  });
}

function approvalExpiry(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function updatedTime(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date : null;
}

export default function AgentActivity({
  tasks,
  timings = [],
  onClose,
  onClear,
  onStopTask,
  onStopAll,
  onReview,
  onCheckWorkflow,
  onResumeWorkflow,
}) {
  const [zoom, setZoom] = useState(null);
  const [reports, setReports] = useState({});
  const [busy, setBusy] = useState(null);
  const performance = toolPerformance(tasks || []);
  const recoveryAction = async (task, resume = false) => {
    if (busy) return;
    setBusy(task.id);
    try {
      if (resume) {
        const reply = await onResumeWorkflow(task, reports[task.id].token);
        setReports((prev) => ({ ...prev, [task.id]: { reason: reply } }));
      } else {
        const report = await onCheckWorkflow(task);
        setReports((prev) => ({ ...prev, [task.id]: report }));
      }
    } catch (error) {
      setReports((prev) => ({ ...prev, [task.id]: { reason: error?.message || String(error) } }));
    } finally {
      setBusy(null);
    }
  };
  const ordered = [...(tasks || [])].sort(
    (a, b) =>
      (updatedTime(b.updatedAt)?.getTime() || 0) - (updatedTime(a.updatedAt)?.getTime() || 0),
  );
  const hasActive = ordered.some((task) => ACTIVE_TASK_STATES.has(task.status));

  return (
    <ModalPanel
      title={t("Tasks")}
      onClose={onClose}
      className="activity-panel"
      actions={
        <div className="activity-hdr-actions">
          {hasActive && onStopAll && (
            <button className="activity-stop-all" onClick={onStopAll}>
              {t("STOP ALL")}
            </button>
          )}
          {ordered.length > 0 && (
            <button className="activity-clear" onClick={onClear}>
              {t("Clear finished")}
            </button>
          )}
        </div>
      }
    >
      <>
        {(performance.tasks > 0 || timings.length > 0) && (
          <details className="activity-notice">
            <summary>
              {t("Tool performance · {v} of {n} tasks verified", {
                v: performance.verified,
                n: performance.tasks,
              })}
            </summary>
            {timings.length > 0 && <p>{t("Recent requests, newest first:")}</p>}
            {[...timings].reverse().map((line, i) => (
              <p key={i}>{line}</p>
            ))}
            <p>
              {t("Choosing: {n} ms · Executing: {e} ms · Verifying: {v} ms", {
                n: performance.choosing_ms,
                e: performance.executing_ms,
                v: performance.verifying_ms,
              })}
            </p>
            <p>
              {t("{i} of {p} proposed calls invalid · {d} duplicate actions prevented", {
                i: performance.invalid,
                p: performance.proposed,
                d: performance.duplicates,
              })}
            </p>
            <p>
              {t("{r} model requests · {f} fallback replies · {h} hedges", {
                r: performance.requests,
                f: performance.fallbacks,
                h: performance.hedges,
              })}
            </p>
            <p>{t("Measured tasks in this list. Execution time sums tool durations, including overlapping reads. Tool-selection accuracy requires labelled evaluations.")}</p>
          </details>
        )}
        {ordered.length === 0 ? (
          <StateMessage variant="empty" icon="inbox" title={t("No tasks yet")}>
            {t("Conversations, PC and phone work appear here with live progress, recovery details and the evidence it verified against.")}
          </StateMessage>
        ) : (
          <div className="activity-list">
            {ordered.map((task) => {
              const status = STATUS[task.status] || STATUS.running;
              const displayState = taskDisplayState(task);
              const updated = updatedTime(task.updatedAt);
              const plan = planLines(task.plan);
              const canStop =
                ACTIVE_TASK_STATES.has(task.status) ||
                (task.source !== "workflow" && !TERMINAL_TASK_STATES.has(task.status));
              return (
                <article key={task.id} className="activity-task">
                  <div className="activity-task-hd">
                    <span className="activity-task-ico">{taskIcon(task)}</span>
                    <span className="activity-task-goal">{task.goal || t("Task")}</span>
                    <span className={`activity-pill ${status.cls}`}>
                      {t(TASK_LABELS[displayState])}
                    </span>
                    {canStop && onStopTask && (
                      <button
                        className="activity-task-stop"
                        onClick={() => onStopTask(task.id)}
                        aria-label={t("Stop {goal}", { goal: task.goal || t("task") })}
                      >
                        {t("Stop")}
                      </button>
                    )}
                  </div>

                  <div className="activity-meta">
                    <span>
                      {task.deviceLabel ||
                        (task.source === "phone" || task.kind === "phone"
                          ? t("On this phone")
                          : t("Windows host"))}
                    </span>
                    {updated && (
                      <time dateTime={updated.toISOString()}>
                        {t("Updated {when}", { when: updated.toLocaleString() })}
                      </time>
                    )}
                    {Number.isFinite(Number(task.currentStep)) && Number(task.currentStep) > 0 && (
                      <span>
                        {t("Step {n}", { n: task.currentStep })}
                        {plan.length ? t(" of {n}", { n: plan.length }) : ""}
                      </span>
                    )}
                    {task.risk && <span>{task.risk}</span>}
                  </div>

                  {task.recoveryInfo && (
                    <div className="activity-notice activity-notice--recovery">
                      {t("Recovery: {info}", { info: task.recoveryInfo })}
                    </div>
                  )}
                  {task.retryInfo && (
                    <div className="activity-notice">
                      {t("Retry: {info}", { info: task.retryInfo })}
                    </div>
                  )}
                  {task.completed?.length > 0 && (
                    <div className="activity-notice">
                      <strong>{t("Completed")}</strong>
                      <ul>
                        {task.completed.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.uncertain?.length > 0 && (
                    <div className="activity-notice">
                      <strong>{t("Uncertain")}</strong>
                      <ul>
                        {task.uncertain.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.remaining?.length > 0 && (
                    <div className="activity-notice">
                      <strong>{t("Remaining")}</strong>
                      <ul>
                        {task.remaining.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {task.canCheck && onCheckWorkflow && (
                    <button
                      className="activity-clear"
                      disabled={!!busy}
                      onClick={() => recoveryAction(task)}
                    >
                      {busy === task.id ? t("Checking…") : t("Check outcomes")}
                    </button>
                  )}
                  {task.canCheck && reports[task.id]?.canResume && onResumeWorkflow && (
                    <button
                      className="activity-clear"
                      disabled={!!busy}
                      onClick={() => recoveryAction(task, true)}
                    >
                      {t("Continue remaining work")}
                    </button>
                  )}
                  {reports[task.id] && (
                    <div className="activity-notice" role="status">
                      {reports[task.id].reason}
                    </div>
                  )}
                  {["needs_you", "partial"].includes(displayState) && onReview && (
                    <button className="activity-clear" onClick={() => onReview(task)}>
                      {t("Review saved work")}
                    </button>
                  )}
                  {task.waitingReason && (
                    <div className="activity-notice activity-notice--waiting">
                      {t("Waiting: {reason}", { reason: task.waitingReason })}
                    </div>
                  )}

                  {task.approval && (
                    <div className="activity-approval" role="status">
                      <div className="activity-approval-title">
                        {t("{risk} approval required", { risk: task.approval.risk || "R2" })}
                      </div>
                      {task.approval.action && (
                        <div>{t("Action: {a}", { a: task.approval.action })}</div>
                      )}
                      {task.approval.target && (
                        <div>{t("Target: {t}", { t: task.approval.target })}</div>
                      )}
                      {task.approval.consequence && (
                        <div>{t("Consequence: {c}", { c: task.approval.consequence })}</div>
                      )}
                      {task.approval.expiresAt && (
                        <div>{t("Expires: {e}", { e: approvalExpiry(task.approval.expiresAt) })}</div>
                      )}
                      <div className="activity-approval-note">
                        {t("Display only — approve this exact action on the trusted host.")}
                      </div>
                    </div>
                  )}

                  {plan.length > 0 && (
                    <ol className="activity-plan" aria-label={t("Current plan")}>
                      {plan.map((line, index) => (
                        <li
                          key={`${index}:${line}`}
                          className={
                            index < Number(task.currentStep || 0) ? "activity-plan--done" : ""
                          }
                        >
                          {line}
                        </li>
                      ))}
                    </ol>
                  )}

                  {task.summary && task.status !== "running" && (
                    <div className="activity-summary">{task.summary}</div>
                  )}
                  {/* The receipt is a 64-hex digest: proof, but noise to read. Say what
                      it means and keep it one tap away. Only the phone's `verified` flag
                      (receipt-checked in taskCenter) earns the plain claim. */}
                  {task.proof && (
                    <div className="activity-proof">
                      <span>
                        {task.verified
                          ? t("Verified against the screen")
                          : t("Verification evidence")}
                      </span>
                      <details className="activity-proof-details">
                        <summary>{t("Details")}</summary>
                        <code>{printable(task.proof)}</code>
                      </details>
                    </div>
                  )}

                  <div className="activity-timeline">
                    {(task.items || []).map((item, index) =>
                      item.kind === "shot" ? (
                        <img
                          key={item.receiptKey || index}
                          className="activity-shot"
                          src={item.image}
                          alt={t("Task evidence screenshot")}
                          loading="lazy"
                          onClick={() => setZoom(item.image)}
                        />
                      ) : (
                        <div
                          key={item.receiptKey || index}
                          className={`activity-step${item.ok === false ? " activity-step--fail" : ""}`}
                        >
                          <span className="activity-step-ico">{stepIcon(item.line)}</span>
                          <span className="activity-step-txt">{item.line}</span>
                        </div>
                      ),
                    )}
                    {ACTIVE_TASK_STATES.has(task.status) && (
                      <div className="activity-step activity-step--live">
                        <span className="activity-step-ico">⏳</span>
                        <span className="activity-step-txt">
                          {task.status === "verifying"
                            ? t("Checking the result…")
                            : task.status === "cancelling"
                              ? t("Stopping…")
                              : t("Working…")}
                        </span>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <div className="activity-foot">
          {t("A task is marked done only after Jirius has checked the result. Closing this screen doesn't stop anything; use Stop for that.")}
        </div>

        {zoom && (
          <div
            className="activity-lightbox"
            onClick={(event) => {
              event.stopPropagation();
              setZoom(null);
            }}
          >
            <img
              src={zoom}
              alt={t("Task evidence")}
              onClick={(event) => event.stopPropagation()}
            />
            <button
              className="activity-lightbox-x"
              onClick={(event) => {
                event.stopPropagation();
                setZoom(null);
              }}
              aria-label={t("Close evidence preview")}
            >
              ✕
            </button>
          </div>
        )}
      </>
    </ModalPanel>
  );
}
