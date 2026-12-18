import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from '@phosphor-icons/react';
import { temporaryClient } from './api-client.mjs';
import { CategorySelect, Cutout, InlineName, PhotoButton } from './Pieces.jsx';
import { sortPieces } from './categories.mjs';
import { studioInput } from './studio-transfer.mjs';

const empty = { pieces: [], tryOns: [] };
const piecePath = piece => 'pieces/' + encodeURIComponent(piece.id);

export function useOnlineTryOn({ visible, onChange, accept }) {
  const change = useRef(onChange);
  useLayoutEffect(() => { change.current = onChange; });
  const [removing, setRemoving] = useState([]);
  const [state, setState] = useState(null);
  const [client] = useState(() => temporaryClient(next => setState(next || empty)));
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState(null);
  const status = action?.message;
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const { pieces, tryOns } = state || empty;

  useEffect(() => {
    if (!client.cached) return;
    const running = state?.tryOns.some(job => ['queued', 'running'].includes(job.status));
    const expiry = state?.expiresAt ?? client.expiresAt;
    if (state && !running && (!state.pieces.length || !expiry)) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const next = await client.request('state', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        // Ignore a late poll if a local edit, dismissal or save has superseded it.
        setState(current => current === state ? next : current);
        setOffline(false);
      } catch {
        if (!controller.signal.aborted) {
          setOffline(true);
          timer = setTimeout(refresh, 2500);
        }
      }
    }
    timer = setTimeout(refresh, !state ? 0 : running ? 1400 : Math.max(1000, expiry - Date.now() + 100));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, state]);

  async function perform(message, run, pieceId) {
    if (status) return;
    setAction({ message, pieceId });
    setError('');
    try { await run(); return true; }
    catch (e) { setError(e.status === 422 ? 'Could not pull this link. Paste or drop the product image.' : e.message); }
    finally { setAction(null); }
  }

  function add(input) {
    const link = typeof input === 'string';
    return perform(link ? 'Pulling product…' : 'Identifying piece…', async () => {
      if (!state && client.cached) {
        const restored = await client.request('state');
        setState(current => current ?? restored);
      }
      const batch = [];
      for (const file of link ? [input] : input) {
        const piece = await client.request(link ? 'links' : 'images', 'POST', link ? { url: file } : file);
        setState(current => ({ ...(current || empty), pieces: [...(current?.pieces || []), piece] }));
        change.current(null, piece, batch);
        batch.push(piece);
      }
      setOpen(false);
    });
  }

  const internalDrag = useRef(false);
  const [dropActive, setDropActive] = useState(false);

  useEffect(() => {
    function start() { internalDrag.current = true; }
    function end() { internalDrag.current = false; }
    function clearHover() { setDropActive(false); }
    document.addEventListener('dragstart', start, true);
    document.addEventListener('dragend', end, true);
    document.addEventListener('drop', clearHover, true);
    return () => {
      document.removeEventListener('dragstart', start, true);
      document.removeEventListener('dragend', end, true);
      document.removeEventListener('drop', clearHover, true);
    };
  }, []);

  function transfer(e) {
    const input = studioInput(e.clipboardData || e.dataTransfer, internalDrag.current, window.location.origin);
    if (input) {
      e.preventDefault();
      add(input);
    }
  }

  const dropHandlers = {
    onDragOver(e) {
      if (internalDrag.current) return;
      e.preventDefault();
      setDropActive(true);
    },
    onDragLeave(e) {
      if (!e.currentTarget.contains(e.relatedTarget)) setDropActive(false);
    },
    onDrop: transfer,
  };

  useEffect(() => {
    if (!visible) return;
    function onPaste(e) {
      if (e.defaultPrevented || document.querySelector('dialog[open]') ||
        e.target.closest?.('input, textarea, select, [contenteditable]') ||
        document.activeElement?.matches('input, textarea, select, [contenteditable]')) return;
      transfer(e);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  function edit(piece, changes) {
    return perform('Updating…', async () => {
      const next = await client.request(piecePath(piece), 'PATCH', changes);
      setState(current => ({ ...current, pieces: current.pieces.map(item => item.id === piece.id ? next : item) }));
      if (next.part !== piece.part) change.current(piece, next);
    }, piece.id);
  }

  function forget(piece, replacement) {
    setState(current => ({ ...current,
      pieces: current.pieces.filter(other => other.id !== piece.id),
      tryOns: current.tryOns.filter(job => !job.items.some(item => item.id === piece.id)),
    }));
    change.current(piece, replacement);
  }

  function save(piece) {
    return perform('Saving…', async () => {
      const { item, catalog } = await client.request(piecePath(piece) + '/save', 'POST');
      accept(catalog);
      forget(piece, item);
    }, piece.id);
  }

  async function dismiss(piece) {
    setRemoving(ids => [...ids, piece.id]);
    setError('');
    try {
      await client.request(piecePath(piece), 'DELETE');
      forget(piece, null);
    } catch (e) { setError(e.message); }
    finally { setRemoving(ids => ids.filter(id => id !== piece.id)); }
  }

  async function generate(input) {
    const job = await client.request('try-ons', 'POST', input);
    setState(current => ({ ...current, tryOns: [...current.tryOns, job] }));
    return job.id;
  }

  return { token: client.token, pieces, tryOns, open, setOpen, status, error, offline, editing: action?.pieceId,
    add, dropHandlers, dropActive, internalDrag, edit, save, dismiss, removing, generate };
}

export function OnlineTryOn({ online, ids, choose }) {
  const [url, setUrl] = useState('');
  const { pieces, open, status, error, offline, add, edit, save, dismiss, removing } = online;
  const busy = !!status;
  return <>
    {open && <form className="online-bar row" onSubmit={async e => {
      e.preventDefault();
      if (url.trim() && await add(url.trim())) setUrl('');
    }}>
      <input autoFocus type="url" placeholder="Paste product or image URL" aria-label="Product or image URL"
        value={url} onChange={e => setUrl(e.target.value)} disabled={busy} />
      <button className="primary" disabled={busy || !url.trim()}>Pull</button>
      <PhotoButton className="secondary" disabled={busy} onFiles={add}>Choose image</PhotoButton>
    </form>}
    {status && <p role="status" className="online-status">{status}</p>}
    {offline && <p role="status">Reconnecting…</p>}
    {error && <p role="alert">{error}</p>}
    {!!pieces.length && <div className="online">
      <h3>Temporary <span>(unsaved)</span></h3>
      <div className="strip">
        {sortPieces(pieces).map(piece => {
          const selected = ids.includes(piece.id);
          const deleting = removing.includes(piece.id);
          return <div className="online-card" key={piece.id}>
            <button className="online-choice" aria-pressed={selected} onClick={() => choose(piece)}
              aria-label={piece.name} title={piece.name}>
              <Cutout item={piece} />
              {selected && <span className="tick"><Check size={12} weight="bold" /></span>}
            </button>
            <div className="online-detail">
              <div className="row">
                <strong title={piece.name}>{piece.name}</strong>
                <InlineName value={piece.name} disabled={busy || deleting} save={name => edit(piece, { name })} />
                <button aria-label={'Dismiss ' + piece.name} disabled={deleting || piece.id === online.editing} onClick={() => dismiss(piece)}><X /></button>
              </div>
              <CategorySelect part={piece.part} disabled={busy || deleting} onChange={part => edit(piece, { part })} />
              <button className="save-piece" disabled={busy || deleting} onClick={() => save(piece)}>Save to Closet</button>
            </div>
          </div>;
        })}
      </div>
    </div>}
  </>;
}
