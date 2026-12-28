import { DragEvent, FormEvent, useMemo, useRef, useState } from 'react';
import type { ChatPayload } from '../../shared/protocol';
import { formatFileSize } from '../../shared/validation';

interface ChatPanelProps {
  messages: ChatPayload[];
  selfId: string;
  fileReady: Record<string, boolean>;
  onSend: (text: string) => void;
  onSendFile: (file: File) => void;
  onSaveFile: (fileId: string, fileName: string) => void;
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

export function ChatPanel({
  messages,
  selfId,
  fileReady,
  onSend,
  onSendFile,
  onSaveFile,
  onCopy,
  onOpenLink,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const items = useMemo(() => messages, [messages]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  const takeFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) onSendFile(file);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    takeFiles(event.dataTransfer.files);
  };

  return (
    <aside
      className={`sidebar ${dragging ? 'drop-target' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <h3>Chat</h3>
      <div className="sidebar-body chat-list">
        {items.length === 0 && <div className="muted">No messages yet. Say hello or drop a file here.</div>}
        {items.map((message) => (
          <div className="chat-item" key={message.id}>
            <div className="meta">
              <span>{message.from === selfId ? 'You' : message.displayName}</span>
              <span>{new Date(message.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            {message.file ? (
              <div className="chat-file">
                <strong>{message.file.name}</strong>
                <div className="muted">{formatFileSize(message.file.size)}</div>
                <button
                  className="btn"
                  disabled={!fileReady[message.file.id]}
                  onClick={() => onSaveFile(message.file!.id, message.file!.name)}
                >
                  {fileReady[message.file.id] ? 'Save' : 'Receiving…'}
                </button>
              </div>
            ) : (
              <div className="chat-text" onClick={() => onCopy(message.text)} title="Click to copy">
                {renderText(message.text, onOpenLink)}
              </div>
            )}
          </div>
        ))}
      </div>
      <form className="chat-compose" onSubmit={submit}>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          onChange={(event) => {
            takeFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <button className="btn" type="button" title="Attach a file" onClick={() => fileInputRef.current?.click()}>
          Attach
        </button>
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
