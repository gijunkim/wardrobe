import { demo } from './api-client.mjs';
import { useEffect, useRef, useState } from 'react';
import { CaretDown, Check, Plus, User, X } from '@phosphor-icons/react';
import { InlineName, PhotoButton } from './Pieces.jsx';

export function ModelPicker({ catalog, write, onSwitch, disabled, internalDrag }) {
  const { modelPhotos = [], activeModelId, model } = catalog;
  const current = modelPhotos.find(photo => photo.id === activeModelId) || model;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const root = useRef(null);

  useEffect(() => {
    if (!open) return;
    const outside = e => { if (!root.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  async function change(path, method, data, close = false) {
    setBusy(true);
    setError('');
    try {
      const next = await write('/api/models' + path, method, data, undefined, { label: method === 'POST' ? label.trim() : undefined });
      if (close || (next.catalog || next).activeModelId !== activeModelId) onSwitch();
      if (method === 'POST') setLabel('');
      if (close) setOpen(false);
      return true;
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function upload(files) {
    if (busy || disabled) return;
    if (files.length !== 1) return setError('Choose one model photo.');
    change('', 'POST', files[0], true);
  }

  return <div className="model-picker" ref={root} onKeyDown={e => {
    if (e.key === 'Escape') { setOpen(false); root.current.querySelector('button').focus(); }
  }}>
    <button className="model-trigger" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      {current ? <img draggable={false} src={current.image} alt="" /> : <User size={18} />}
      <span>{current ? current.label || 'Default' : 'Add model'}</span><CaretDown size={13} />
    </button>
    {open && <div className="model-panel" onDragOver={e => { e.stopPropagation(); if (!internalDrag.current) e.preventDefault(); }}
      onDrop={e => {
        e.stopPropagation();
        if (internalDrag.current) return;
        e.preventDefault();
        upload(e.dataTransfer.files);
      }}>
      <fieldset disabled={busy || disabled}>
        <div className="model-list">
          {modelPhotos.map(photo => {
            const path = '/' + encodeURIComponent(photo.id);
            return <div className="model-row row" key={photo.id}>
              <button className="model-choice" aria-pressed={photo.id === activeModelId}
                onClick={() => change('/active', 'PUT', { modelId: photo.id }, true)}>
                <img draggable={false} src={photo.image} alt="" /><span>{photo.label}</span>
                {photo.id === activeModelId && <Check size={16} />}
              </button>
              <InlineName value={photo.label} save={label => change(path, 'PATCH', { label })} />
              {modelPhotos.length > 1 && <button aria-label={'Delete ' + photo.label} onClick={() => {
                if (window.confirm('Delete “' + photo.label + '” from models?')) change(path, 'DELETE');
              }}><X /></button>}
            </div>;
          })}
        </div>
        {!demo && <div className="row model-add">
          <input aria-label="Photo label" placeholder="Optional label" maxLength={120} value={label}
            onChange={e => setLabel(e.target.value)} />
          <PhotoButton className="primary" onFiles={upload}><Plus /> Add photo</PhotoButton>
        </div>}
      </fieldset>
      {busy && <p role="status">Updating…</p>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </div>;
}
