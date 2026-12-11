import { useMemo, useState } from "react";
import ai from "../api/ai";

const suggestions = [
  "Show my upcoming bookings",
  "Find an available Intro call slot tomorrow",
  "Check whether an Intro call tomorrow at 10 AM conflicts",
  "Cancel booking 1"
];

const operationLabels = {
  create_booking: "Create booking",
  cancel_booking: "Cancel booking",
  reschedule_booking: "Reschedule booking"
};

const getErrorMessage = (error) =>
  error.response?.data?.detail || error.response?.data?.message || "The copilot could not complete that request.";

function WorkflowTimeline({ events }) {
  if (!events?.length) return null;
  return (
    <div className="ai-timeline" aria-label="Agent execution activity">
      {events.map((event, index) => (
        <div className="ai-timeline-item" key={`${event.agentName}-${event.toolName || "status"}-${index}`}>
          <span className={`ai-event-dot ${event.status}`} />
          <div>
            <strong>{event.label}</strong>
            <p>{event.agentName.replaceAll("_", " ")}{event.durationMs != null ? ` · ${event.durationMs} ms` : ""}</p>
          </div>
          <span className="ai-event-status">{event.status}</span>
        </div>
      ))}
    </div>
  );
}

function ProposalCard({ proposal, validationResults, onDecision }) {
  const [status, setStatus] = useState(proposal.status);
  const [working, setWorking] = useState(false);
  const [resultMessage, setResultMessage] = useState("");
  const details = proposal.payload;

  const decide = async (decision) => {
    setWorking(true);
    setResultMessage("");
    try {
      const { data } = await ai.post(`/copilot/proposals/${proposal.id}/${decision}`);
      setStatus(data.status);
      setResultMessage(data.message);
      onDecision?.(data);
    } catch (error) {
      setResultMessage(getErrorMessage(error));
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="ai-proposal-card">
      <div className="ai-card-heading">
        <div>
          <p className="eyebrow">Approval required</p>
          <h3>{operationLabels[proposal.operation]}</h3>
        </div>
        <span className={`ai-proposal-status ${status}`}>{status.replaceAll("_", " ")}</span>
      </div>

      <dl className="ai-proposal-details">
        {details.bookingId ? <><dt>Booking</dt><dd>#{details.bookingId}</dd></> : null}
        {details.slug ? <><dt>Event</dt><dd>{details.slug}</dd></> : null}
        {details.date ? <><dt>Date</dt><dd>{details.date}</dd></> : null}
        {details.startAt ? <><dt>Proposed time</dt><dd>{new Date(details.startAt).toLocaleString()}</dd></> : null}
        {details.inviteeName ? <><dt>Invitee</dt><dd>{details.inviteeName} · {details.inviteeEmail}</dd></> : null}
        <dt>Expires</dt><dd>{new Date(proposal.expiresAt).toLocaleString()}</dd>
      </dl>

      {validationResults?.length ? (
        <div className="ai-validation-list">
          {validationResults.map((item, index) => (
            <p key={`${item.reason}-${index}`}><span>✓</span>{item.reason}</p>
          ))}
        </div>
      ) : null}

      {status === "pending" ? (
        <div className="ai-proposal-actions">
          <button className="button" type="button" disabled={working} onClick={() => decide("approve")}>
            {working ? "Working..." : "Approve"}
          </button>
          <button className="button button-secondary" type="button" disabled={working} onClick={() => decide("reject")}>
            Reject
          </button>
        </div>
      ) : null}
      {resultMessage ? <p className={`ai-result-message ${status === "executed" ? "success" : ""}`}>{resultMessage}</p> : null}
    </section>
  );
}

function AssistantMessage({ message, onDecision }) {
  return (
    <article className="ai-message assistant">
      <div className="ai-message-avatar">AI</div>
      <div className="ai-message-content">
        <p className="ai-message-copy">{message.content}</p>
        <WorkflowTimeline events={message.events} />
        {message.data?.availableSlots?.length ? (
          <div className="ai-slot-list">
            {message.data.availableSlots.map((slot) => <span key={slot.startAt}>{slot.label}</span>)}
          </div>
        ) : null}
        {message.data?.policyCitations?.length ? (
          <div className="ai-policy-citations">
            <strong>Policy sources</strong>
            {message.data.policyCitations.map((citation) => (
              <article key={`${citation.documentId}-${citation.chunk}`}>
                <span>{citation.title}</span>
                <small>{citation.source} · section {citation.chunk + 1}</small>
              </article>
            ))}
          </div>
        ) : null}
        {message.proposal ? (
          <ProposalCard
            proposal={message.proposal}
            validationResults={message.data?.validationResults}
            onDecision={onDecision}
          />
        ) : null}
        {message.llm?.mode ? (
          <p className="ai-llm-mode">
            {message.llm.mode === "gemini" ? `Gemini · ${message.llm.model}` : "Deterministic fallback"}
            {message.llm.errorType && message.llm.errorType !== "not_configured" ? ` · ${message.llm.errorType}` : ""}
          </p>
        ) : null}
        {message.workflowId ? <p className="ai-workflow-id">Workflow {message.workflowId}</p> : null}
      </div>
    </article>
  );
}

export default function AiCopilotPage() {
  const [conversationId, setConversationId] = useState(null);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([
    {
      id: "welcome",
      role: "assistant",
      content: "I can inspect your real Schedura calendar, find open slots, and prepare booking changes for your approval. I will ask when a required detail is missing."
    }
  ]);
  const timezone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata", []);

  const sendMessage = async (messageText) => {
    const content = messageText.trim();
    if (!content || loading) return;
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: "user", content }]);
    setInput("");
    setLoading(true);
    try {
      const { data } = await ai.post("/copilot/chat", {
        message: content,
        conversation_id: conversationId,
        timezone
      });
      setConversationId(data.conversation_id);
      setMessages((current) => [...current, {
        id: data.workflow_id,
        workflowId: data.workflow_id,
        role: "assistant",
        content: data.message,
        llm: data.llm,
        events: data.events,
        proposal: data.proposal,
        data: data.data
      }]);
    } catch (error) {
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: "assistant",
        content: getErrorMessage(error),
        isError: true
      }]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    sendMessage(input);
  };

  return (
    <div className="ai-copilot-page">
      <section className="ai-hero">
        <div>
          <p className="eyebrow">Schedura AI</p>
          <h1>Your scheduling operations copilot</h1>
          <p>Grounded in live Schedura data. Booking changes always wait for your approval.</p>
        </div>
        <div className="ai-live-badge"><span /> Gemini + deterministic tools</div>
      </section>

      <section className="ai-chat-panel">
        <div className="ai-messages" aria-live="polite">
          {messages.map((message) => message.role === "user" ? (
            <article className="ai-message user" key={message.id}>
              <div className="ai-message-content"><p className="ai-message-copy">{message.content}</p></div>
              <div className="ai-message-avatar">You</div>
            </article>
          ) : (
            <AssistantMessage key={message.id} message={message} />
          ))}
          {loading ? (
            <article className="ai-message assistant">
              <div className="ai-message-avatar">AI</div>
              <div className="ai-message-content ai-loading-row">
                <span /><span /><span />
                <p>Running the scheduling workflow...</p>
              </div>
            </article>
          ) : null}
        </div>

        <div className="ai-suggestions">
          {suggestions.map((suggestion) => (
            <button type="button" key={suggestion} onClick={() => sendMessage(suggestion)} disabled={loading}>
              {suggestion}
            </button>
          ))}
        </div>

        <form className="ai-composer" onSubmit={handleSubmit}>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Ask Schedura to check availability or manage a booking..."
            rows={2}
            disabled={loading}
          />
          <button className="button ai-send-button" type="submit" disabled={loading || !input.trim()} aria-label="Send message">
            Send
          </button>
        </form>
        <p className="ai-disclaimer">AI suggestions can be wrong. Express and MySQL revalidate every approved scheduling change.</p>
      </section>
    </div>
  );
}
