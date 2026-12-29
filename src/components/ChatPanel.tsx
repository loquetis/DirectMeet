import { DragEvent, FormEvent, useMemo, useRef, useState } from 'react';
import {
  formatEta,
  formatTransferRate,
  progressPercent,
  transferEtaSeconds,
  transferRateBps,
} from '../../shared/fileTransfer';
import type { ChatPayload } from '../../shared/protocol';
import { formatFileSize } from '../../shared/validation';
import type { TransferView } from '../media/fileSession';

interface ChatPanelProps {
  messages: ChatPayload[];
  selfId: string;
  transfers: TransferView[];
  onSend: (text: string) => void;
  onSendFile: (file: File) => void;
  onAcceptFile: (fileId: string, from: string) => void;
  onDeclineFile: (fileId: string, from: string) => void;
  onCancelFile: (fileId: string) => void;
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
  transfers,
  onSend,
  onSendFile,
  onAcceptFile,
  onDeclineFile,
  onCancelFile,
  onSaveFile,
  onCopy,
  onOpenLink,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const items = useMemo(() => messages, [messages]);
  const transferById = useMemo(() => new Map(transfers.map((item) => [item.fileId, item])), [transfers]);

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
        {items.map((message) => {
          const transfer = message.file ? transferById.get(message.file.id) : undefined;
          return (
            <div className="chat-item" key={message.id}>
              <div className="meta">
                <span>{message.from === selfId ? 'You' : message.displayName}</span>
                <span>{new Date(message.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              {message.file ? (
                <div className="chat-file">
                  <strong>{message.file.name}</strong>
                  <div className="muted">{formatFileSize(message.file.size)}</div>
                  {transfer && transfer.status === 'transferring' && (
                    <div className="muted">
                      {progressPercent(transfer.bytesDone, transfer.size).toFixed(0)}% ·{' '}
                      {formatTransferRate(transferRateBps(transfer))} · ETA {formatEta(transferEtaSeconds(transfer))}
                    </div>
                  )}
                  {transfer?.status === 'failed' && <div className="muted">{transfer.error || 'Transfer failed'}</div>}
                  {transfer?.status === 'cancelled' && <div className="muted">Transfer cancelled</div>}
                  {transfer?.status === 'declined' && <div className="muted">Transfer declined</div>}
                  <div className="guest-actions">
                    {message.from !== selfId && transfer?.status === 'offered' && (
                      <>
                        <button className="btn btn-ok" onClick={() => onAcceptFile(message.file!.id, message.from)}>
                          Accept
                        </button>
                        <button className="btn" onClick={() => onDeclineFile(message.file!.id, message.from)}>
                          Decline
                        </button>
                      </>
                    )}
                    {(transfer?.status === 'transferring' || (message.from === selfId && transfer?.status === 'offered')) && (
                      <button className="btn btn-danger" onClick={() => onCancelFile(message.file!.id)}>
                        Cancel
                      </button>
                    )}
                    {message.from !== selfId && transfer?.status === 'complete' && (
                      <button className="btn btn-primary" onClick={() => onSaveFile(message.file!.id, message.file!.name)}>
                        Save
                      </button>
                    )}
                    {message.from === selfId && transfer?.status === 'complete' && <div className="muted">Sent</div>}
                  </div>
                </div>
              ) : (
                <div className="chat-text" onClick={() => onCopy(message.text)} title="Click to copy">
                  {renderText(message.text, onOpenLink)}
                </div>
              )}
            </div>
          );
        })}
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
