import { useMemo, useState } from 'react';
import type { DesktopSourceDto } from '../../shared/ipc';

interface ScreenSharePickerProps {
  sources: DesktopSourceDto[];
  onPick: (source: DesktopSourceDto) => void;
  onClose: () => void;
}

export function ScreenSharePicker({ sources, onPick, onClose }: ScreenSharePickerProps) {
  const [tab, setTab] = useState<'screen' | 'window'>('screen');
  const filtered = useMemo(() => sources.filter((source) => source.kind === tab), [sources, tab]);

  return (
    <div className="picker-overlay" onClick={onClose}>
      <div className="picker" onClick={(event) => event.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Share your screen</h2>
        <p className="muted">Choose an entire display or a specific application window.</p>
        <div className="tabs">
          <button className={`tab ${tab === 'screen' ? 'active' : ''}`} onClick={() => setTab('screen')}>
            Screens
          </button>
          <button className={`tab ${tab === 'window' ? 'active' : ''}`} onClick={() => setTab('window')}>
            Windows
          </button>
        </div>
        <div className="source-grid">
          {filtered.map((source) => (
            <button className="source-card" key={source.id} onClick={() => onPick(source)}>
              {source.thumbnailDataUrl ? (
                <img src={source.thumbnailDataUrl} alt={source.name} />
              ) : (
                <div className="preview-fallback">No preview</div>
              )}
              <div style={{ marginTop: 8, fontSize: 13 }}>{source.name}</div>
            </button>
          ))}
        </div>
        {filtered.length === 0 && <div className="muted">No {tab} sources available.</div>}
        <div className="prejoin-actions" style={{ marginTop: 16 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
