import { useEffect, useState } from 'react';
import { Images, X } from '@phosphor-icons/react';
import { api, imageTypes } from './api-client.mjs';
import { CategorySelect, Modal, PhotoButton, SessionImage, SessionToken } from './Pieces.jsx';

const current = (token, suffix, method, body, signal) =>
  api('/api/extractions/current' + suffix, method, body, { token, signal });

function Preview({ file, remove }) {
  const [url, setUrl] = useState();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <div className="frame">
    <img alt={file.name} src={url} />
    <button className="remove-shot" aria-label={'Remove ' + file.name} onClick={remove}><X /></button>
  </div>;
}

function ReviewCard({ item, edit }) {
  const note = item.occlusion?.trim();
  return <div className="review-card">
    <label className="review-art">
      <input type="checkbox" checked={item.checked} aria-label={'Include ' + item.name}
        onChange={e => edit({ checked: e.target.checked })} />
      <SessionImage src={item.image} alt={item.name} />
      <span style={{ backgroundColor: item.color }} title={item.color} />
    </label>
    <input aria-label="Name" value={item.name} maxLength={120} onChange={e => edit({ name: e.target.value })} />
    <CategorySelect part={item.part} onChange={part => edit({ part })} />
    {note && !/^(none|n\/a|no occlusion)\.?$/i.test(note) && <small title={note}>{note}</small>}
  </div>;
}

export function ExtractionModal({ close, accept }) {
  const [files, setFiles] = useState([]);
  const [session, setSession] = useState(null);
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { id, status, items = [] } = session || {};
  const running = status === 'running';
  const review = items.filter(item => item.status === 'complete')
    .map(item => ({ ...item, checked: true, ...edits[item.id] }));
  const selected = review.filter(item => item.checked);
  const failed = items.filter(item => item.status === 'failed').length;
  const index = items.findIndex(item => ['running', 'queued'].includes(item.status));

  useEffect(() => {
    if (!running || busy) return;
    const controller = new AbortController();
    let timer;
    async function poll() {
      try {
        const next = await current(id, '', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSession(next);
        setError('');
        if (next.status !== 'running') return;
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e.status === 404) {
          setSession(null);
          setEdits({});
          setError('Session expired. Extract again.');
          return;
        }
        setError('Reconnecting…');
      }
      timer = setTimeout(poll, 1400);
    }
    timer = setTimeout(poll, 900);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, running, busy]);

  function add(next) {
    if (busy || id) return;
    if (files.length + next.length > 6) return setError('Choose up to six photos.');
    if (next.some(file => !imageTypes.includes(file.type))) return setError('Choose PNG, JPEG or WebP photos.');
    setFiles([...files, ...next]);
    setError('');
  }

  async function extract() {
    setError('');
    setBusy('Uploading…');
    let draft;
    try {
      draft = await api('/api/extractions', 'POST');
      for (const file of files) await current(draft.id, '/photos', 'POST', file);
      setSession(await current(draft.id, '/run', 'POST'));
    } catch (e) {
      if (draft) await current(draft.id, '', 'DELETE').catch(() => setSession(draft));
      setError(e.message);
    } finally { setBusy(''); }
  }

  async function discard() {
    if (busy || ((running || review.length) && !window.confirm('Discard this extraction?'))) return;
    if (!id) return close();
    setBusy('Discarding…');
    try { await current(id, '', 'DELETE'); close(); }
    catch (e) {
      if (e.status === 404) return close();
      setError(e.message);
      setBusy('');
    }
  }

  async function commit() {
    setBusy('Adding…');
    setError('');
    try {
      const selectedItems = selected.map(({ id, name, part }) =>
        edits[id] ? { id, name: name.trim(), part } : id);
      const { catalog } = await current(id, '/commit', 'POST', { selectedItems });
      accept(catalog);
      close();
    } catch (e) {
      setError(e.status === 404 ? 'Session expired. Discard and start again.' : e.message);
      setBusy('');
    }
  }

  return <Modal title="Add pieces" className="extraction" close={discard}>
    {!id && <fieldset disabled={!!busy} className="photo-input"
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); add([...e.dataTransfer.files]); }}>
      <PhotoButton className="photo-drop" onFiles={add} multiple disabled={files.length === 6}>
        <Images size={32} /> Choose or drop photos <small>1 to 6 outfit photos</small>
      </PhotoButton>
      <div className="photo-grid">
        {files.map((file, i) => <Preview file={file} key={i} remove={() => {
          setFiles(files.filter((_, j) => i !== j));
          setError('');
        }} />)}
      </div>
    </fieldset>}
    {running && <p role="status" className="extract-status">
      {index < 0 ? 'Identifying garments…' : 'Extracting ' + (index + 1) + ' of ' + items.length + '…'}
    </p>}
    {!!review.length && <SessionToken.Provider value={id}><fieldset className="review-grid" disabled={!!busy}>
      {review.map(item => <ReviewCard item={item} key={item.id}
        edit={patch => setEdits(current => ({ ...current, [item.id]: { ...current[item.id], ...patch } }))} />)}
    </fieldset></SessionToken.Provider>}
    {id && !running && !review.length && <p>No cutouts. Try a clearer outfit photo.</p>}
    {status === 'failed' && !!review.length && <p>Extraction stopped. Ready pieces can still be added.</p>}
    {!!failed && !!review.length && <p>{failed} skipped</p>}
    <div className="drawer-actions">
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button onClick={discard} disabled={!!busy}>Discard</button>
        {!id ? <button className="primary" onClick={extract} disabled={!!busy || !files.length}>{busy || 'Extract pieces'}</button>
          : <button className="primary" onClick={commit}
            disabled={!!busy || running || !selected.length || selected.some(item => !item.name.trim())}>
            {busy || 'Add ' + selected.length + ' to Closet'}
          </button>}
      </div>
    </div>
  </Modal>;
}
