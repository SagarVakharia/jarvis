'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export default function JarvisHome() {
  const [csrfToken, setCsrfToken] = useState('');
  const [status, setStatus] = useState({
    ollamaOnline: false,
    loadedModels: [],
    audit: { valid: true, count: 0 },
    memory: { totalGb: 0, freeGb: 0 },
  });
  const [messages, setMessages] = useState([
    {
      role: 'system',
      content:
        'Jarvis v1 running strictly on 127.0.0.1. External images blocked by CSP. Tier 0 reads auto-run; Tier 1 writes snapshot for Undo; Tier 2 actions require your explicit approval.',
    },
  ]);
  const [auditEntries, setAuditEntries] = useState([]);
  const [pending, setPending] = useState(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef(null);

  const loadAudit = useCallback(async () => {
    try {
      const res = await fetch('/api/audit');
      if (res.ok) {
        const data = await res.json();
        setAuditEntries(data.entries || []);
        setStatus((prev) => ({ ...prev, audit: data.chain || prev.audit }));
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch('/api/session');
      if (res.ok) {
        const data = await res.json();
        setCsrfToken(data.csrfToken || '');
        setStatus({
          ollamaOnline: Boolean(data.ollamaOnline),
          loadedModels: data.loadedModels || [],
          audit: data.audit || { valid: true, count: 0 },
          memory: data.memory || { totalGb: 0, freeGb: 0 },
        });
        if (Array.isArray(data.pendingApprovals) && data.pendingApprovals.length > 0) {
          setPending(data.pendingApprovals[0]);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadSession();
    loadAudit();
    const timer = setInterval(() => {
      loadSession();
    }, 10000);
    return () => clearInterval(timer);
  }, [loadSession, loadAudit]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function sendMessage(e) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy || !csrfToken) return;
    setInput('');
    setBusy(true);

    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, { role: 'user', content: text }]);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-jarvis-csrf': csrfToken,
        },
        body: JSON.stringify({ message: text, history }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          { role: 'system', content: `Error (${res.status}): ${data.error || 'Request failed'}` },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: data.reply || '(empty)',
            toolEvents: data.toolEvents || [],
            stepsUsed: data.stepsUsed,
            maxSteps: data.maxSteps,
          },
        ]);
        if (data.pendingApproval) {
          setPending(data.pendingApproval);
        }
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', content: `Network error: ${err.message}` },
      ]);
    } finally {
      setBusy(false);
      loadAudit();
    }
  }

  async function handleApproval(decision) {
    if (!pending || !csrfToken) return;
    const current = pending;
    setPending(null);
    try {
      const res = await fetch('/api/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-jarvis-csrf': csrfToken,
        },
        body: JSON.stringify({ id: current.id, decision }),
      });
      const data = await res.json();
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          content:
            decision === 'approve'
              ? `Approved & executed ${current.tool}: ${JSON.stringify(data.result || data).slice(0, 600)}`
              : `Denied Tier 2 action: ${current.tool}`,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'system', content: `Approval error: ${err.message}` },
      ]);
    } finally {
      loadAudit();
    }
  }

  async function handleUndo() {
    if (!csrfToken) return;
    const res = await fetch('/api/undo', {
      method: 'POST',
      headers: { 'x-jarvis-csrf': csrfToken },
    });
    const data = await res.json();
    setMessages((prev) => [
      ...prev,
      { role: 'system', content: data.message || JSON.stringify(data) },
    ]);
    loadAudit();
  }

  async function handlePanic() {
    if (!csrfToken) return;
    setPending(null);
    setBusy(false);
    const res = await fetch('/api/panic', {
      method: 'POST',
      headers: { 'x-jarvis-csrf': csrfToken },
    });
    const data = await res.json();
    setMessages((prev) => [
      ...prev,
      {
        role: 'system',
        content: `PANIC STOP triggered — aborted ${data.abortedTurns ?? 0} active turn(s), containers killed: ${Boolean(data.podmanStatus?.killedContainers)}.`,
      },
    ]);
    loadAudit();
  }

  const tierClass = (t) => (t === 0 ? 'tier0' : t === 1 ? 'tier1' : 'tier2');

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className={`dot ${status.ollamaOnline ? 'online' : ''}`} />
          <span>Jarvis Local</span>
        </div>
        <div className="chips">
          <span className="chip">{status.ollamaOnline ? 'Ollama 127.0.0.1:11434' : 'Ollama Offline'}</span>
          <span className={`chip ${status.audit?.valid ? 'ok' : 'warn'}`}>
            Audit Chain: {status.audit?.valid ? `OK (${status.audit?.count || 0})` : 'BROKEN'}
          </span>
          <span className="chip">
            RAM Free: {status.memory.freeGb} / {status.memory.totalGb} GB
          </span>
          <button className="btn" type="button" onClick={handleUndo}>
            Undo Write
          </button>
          <button className="btn panic" type="button" onClick={handlePanic}>
            PANIC STOP
          </button>
        </div>
      </header>

      <div className="main">
        <section className="chatPane">
          <div className="messages">
            {messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                <div className="msgRole">
                  {m.role}
                  {m.stepsUsed ? ` · step ${m.stepsUsed}/${m.maxSteps}` : ''}
                </div>
                <div>{m.content}</div>
                {Array.isArray(m.toolEvents) && m.toolEvents.length > 0 && (
                  <div className="toolList">
                    {m.toolEvents.map((ev, j) => (
                      <div key={j} className="toolBadge">
                        [T{ev.tier}] {ev.tool} → {ev.status}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          <form className="composer" onSubmit={sendMessage}>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={busy ? 'Thinking locally on GTX 1650...' : 'Ask Jarvis (files restricted to D:\\Jarvis\\workspace)...'}
              disabled={busy}
            />
            <button className="btn primary" type="submit" disabled={busy || !input.trim()}>
              {busy ? 'Running' : 'Send'}
            </button>
          </form>
        </section>

        <aside className="sidebar">
          <h3 className="sideTitle">Hash-Chained Audit Log</h3>
          {auditEntries.length === 0 ? (
            <div className="chip">No tool events yet.</div>
          ) : (
            auditEntries.map((entry) => (
              <div key={entry.id} className="auditItem">
                <div className="auditHead">
                  <span className={tierClass(entry.tier)}>
                    T{entry.tier} {entry.tool}
                  </span>
                  <span>{entry.outcome}</span>
                </div>
                <div style={{ color: 'var(--muted)' }}>{entry.summary}</div>
              </div>
            ))
          )}
        </aside>
      </div>

      {pending && (
        <div className="modalBackdrop">
          <div className="modal">
            <h2>Tier 2 Approval Required — {pending.tool}</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              This action is hard-blocked until you approve it. Single-use approval expires in 60s.
            </p>
            <div className="preview">{pending.preview}</div>
            <div className="modalActions">
              <button className="btn" type="button" onClick={() => handleApproval('deny')}>
                Deny
              </button>
              <button className="btn panic" type="button" onClick={() => handleApproval('approve')}>
                Approve & Run
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
