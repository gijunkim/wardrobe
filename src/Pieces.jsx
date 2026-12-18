import { filterPieces } from './search.mjs';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Check, PencilSimple, MagnifyingGlass, TShirt, X } from '@phosphor-icons/react';
import { api, imageTypes } from './api-client.mjs';
import { CATEGORIES, FILTER_CATEGORIES } from './categories.mjs';

export function Modal({ title, close, children, className = 'drawer' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={className} aria-label={title}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="dialog-body">
      <div className="dialog-top row">
        <h2>{title}</h2>
        <button className="icon" aria-label="Close" onClick={close}><X /></button>
      </div>
      {children}
    </div>
  </dialog>;
}

export const SessionToken = createContext(null);

export function SessionImage({ src, ...props }) {
  const token = useContext(SessionToken);
  const privateAsset = /^\/api\/(temporary|extractions)\/assets\/[a-f0-9-]+\.(png|webp|jpg)$/.test(src);
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    if (!privateAsset || !token) return;
    const controller = new AbortController();
    let url;
    api(src, 'GET', undefined, { token, signal: controller.signal, asset: true }).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setLoaded({ src, token, url });
    }).catch(() => { if (!controller.signal.aborted) setLoaded(null); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, token, privateAsset]);
  const url = loaded?.src === src && loaded.token === token ? loaded.url : undefined;
  return <img {...props} src={privateAsset ? url : src} />;
}

export function Cutout({ item }) {
  return item?.generated && item.image
    ? <SessionImage data-piece={item.id} draggable={false} loading="lazy" src={item.thumbnail || item.image} alt="" />
    : <TShirt size={36} color={item?.color} aria-hidden="true" />;
}

export function Pieces({ items, selected, onPiece, label }) {
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const visible = filterPieces(items, category, query);
  return <div className="pieces">
    <div className="filters">
      <label className="search"><MagnifyingGlass size={19} />
        <input type="search" aria-label={'Search ' + label} placeholder="Search pieces, tags or colors"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <div className="pills" role="group" aria-label="Category">
        {FILTER_CATEGORIES.map(type => <button type="button" key={type.id} aria-pressed={category === type.id}
          onClick={() => setCategory(type.id)}>{type.label}</button>)}
      </div>
    </div>
    <div className="piece-grid" aria-label={label}>
      {visible.map(item => {
        const picked = selected?.includes(item.id);
        return <button key={item.id} className="piece" type="button" aria-pressed={picked}
          onClick={() => onPiece(item)} title={item.name}>
          <span className="cutout"><Cutout item={item} /></span>
          <span className="piece-name">{item.name}</span>
          {picked && <span className="tick"><Check size={14} weight="bold" /></span>}
        </button>;
      })}
      {!visible.length && <p className="empty">{items.length ? 'No matches.' : 'No pieces yet.'}</p>}
    </div>
  </div>;
}

export function PhotoButton({ onFiles, multiple = false, children, ...props }) {
  const input = useRef(null);
  return <>
    <input hidden type="file" ref={input} multiple={multiple} accept={imageTypes.join(',')}
      onChange={e => {
        const files = Array.from(e.target.files);
        e.target.value = '';
        if (files.length) onFiles(files);
      }} />
    <button type="button" {...props} onClick={() => input.current.click()}>{children}</button>
  </>;
}

export function CategorySelect({ part, onChange, ...props }) {
  return <select aria-label="Category" value={part} onChange={e => onChange(e.target.value)} {...props}>
    {CATEGORIES.map(type => <option value={type.id} key={type.id}>{type.label}</option>)}
  </select>;
}

export function InlineName({ value, save, disabled }) {
  const [draft, setDraft] = useState(null);
  if (draft === null) return <button className="rename" disabled={disabled} aria-label={'Rename ' + value}
    onClick={() => setDraft(value)}><PencilSimple size={15} /></button>;
  return <form className="rename-form row" onSubmit={async e => {
    e.preventDefault();
    if (draft.trim() === value || await save(draft.trim())) setDraft(null);
  }}>
    <input autoFocus aria-label="New name" maxLength={120} value={draft} disabled={disabled}
      onChange={e => setDraft(e.target.value)} onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); }
      }} />
    <button aria-label="Apply name" disabled={disabled || !draft.trim()}><Check /></button>
    <button type="button" aria-label="Cancel rename" onClick={() => setDraft(null)}><X /></button>
  </form>;
}
