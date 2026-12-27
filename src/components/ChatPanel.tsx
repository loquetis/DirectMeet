import { FormEvent, useMemo, useState } from 'react';
import type { ChatPayload } from '../../shared/protocol';

interface ChatPanelProps {
  messages: ChatPayload[];
  selfId: string;
  onSend: (text: string) => void;
  onCopy: (text: string) => void;
  onOpenLink: (url: string) => void;
}

const URL_RE = /(https?:\/\/[^\s]+)/g;

function renderText(text: string, onOpenLink: (url: string) => void) {
  const parts = text.split(URL_RE);
  return parts.map((part, index) => {
    if (part.match(/^https?:\/\//)) {
      return (
        <a
          key={`${part}-${index}`}
          href={part}
          onClick={(event) => {
            event.preventDefault();
            onOpenLink(part);
          }}
        >
          {part}
        </a>
      );
    }
    return <span key={`${part}-${index}`}>{part}</span>;
  });
}

export function ChatPanel({ messages, selfId, onSend, onCopy, onOpenLink }: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const items = useMemo(() => messages, [messages]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  return (
    <aside className="sidebar">
      <h3>Chat</h3>
      <div className="sidebar-body chat-list">
        {items.length === 0 && <div className="muted">No messages yet. Say hello.</div>}
        {items.map((message) => (
          <div className="chat-item" key={message.id}>
            <div className="meta">
              <span>{message.from === selfId ? 'You' : message.displayName}</span>
              <span>{new Date(message.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div
              className="chat-text"
              onClick={() => onCopy(message.text)}
              title="Click to copy"
            >
              {renderText(message.text, onOpenLink)}
            </div>
          </div>
        ))}
      </div>
      <form className="chat-compose" onSubmit={submit}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Message everyone"
          maxLength={2000}
        />
        <button className="btn btn-primary" type="submit">
          Send
        </button>
      </form>
    </aside>
  );
}
