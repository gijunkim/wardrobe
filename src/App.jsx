import { useEffect, useRef, useState } from 'react';
import { Plus, X } from '@phosphor-icons/react';
import { isOwnedPiece, ownershipLabel, outfitDraft } from './ownership.mjs';
import { FittingRoom } from './FittingRoom.jsx';
import { ExtractionModal } from './ExtractionModal.jsx';
import { api, demo } from './api-client.mjs';
import { CATEGORY_MAP, sortPieces } from './categories.mjs';
import { CategorySelect, Cutout, Modal, Pieces } from './Pieces.jsx';
import { fittingRoomCatalog } from './saved-preview.mjs';
import { matchesSelection, settings } from './try-on.mjs';

function rgbToHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0")).join("")}`;
}

function colorDistance(first, second) {
  return Math.sqrt(
    ((first.red - second.red) ** 2)
    + ((first.green - second.green) ** 2)
    + ((first.blue - second.blue) ** 2),
  );
}

function extractPalette(image) {
  const canvas = document.createElement("canvas");
  canvas.width = 72;
  canvas.height = 72;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const buckets = new Map();

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha < 72) continue;

    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const key = `${Math.round(red / 28)}-${Math.round(green / 28)}-${Math.round(blue / 28)}`;
    const current = buckets.get(key) || { red: 0, green: 0, blue: 0, count: 0 };
    current.red += red;
    current.green += green;
    current.blue += blue;
    current.count += 1;
    buckets.set(key, current);
  }

  const ranked = [...buckets.values()]
    .map((bucket) => ({
      red: Math.round(bucket.red / bucket.count),
      green: Math.round(bucket.green / bucket.count),
      blue: Math.round(bucket.blue / bucket.count),
      count: bucket.count,
    }))
    .sort((a, b) => b.count - a.count);

  const selected = [];
  for (const color of ranked) {
    if (selected.every((existing) => colorDistance(existing, color) > 38)) selected.push(color);
    if (selected.length === 5) break;
  }

  return selected.map((color) => rgbToHex(color.red, color.green, color.blue));
}

function buildSamplingCanvas(image) {
  const canvas = document.createElement("canvas");
  const ratio = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function sampleImageColor(image, canvas, event) {
  const bounds = image.getBoundingClientRect();
  const scale = Math.min(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
  const renderedWidth = image.naturalWidth * scale;
  const renderedHeight = image.naturalHeight * scale;
  const offsetX = (bounds.width - renderedWidth) / 2;
  const offsetY = (bounds.height - renderedHeight) / 2;
  const imageX = Math.floor((event.clientX - bounds.left - offsetX) * canvas.width / renderedWidth);
  const imageY = Math.floor((event.clientY - bounds.top - offsetY) * canvas.height / renderedHeight);

  if (imageX < 0 || imageY < 0 || imageX >= canvas.width || imageY >= canvas.height) return null;

  const context = canvas.getContext("2d", { willReadFrequently: true });
  for (let radius = 0; radius <= 18; radius += 2) {
    const startX = Math.max(0, imageX - radius);
    const startY = Math.max(0, imageY - radius);
    const width = Math.min(canvas.width - startX, (radius * 2) + 1);
    const height = Math.min(canvas.height - startY, (radius * 2) + 1);
    const data = context.getImageData(startX, startY, width, height).data;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] > 96) return rgbToHex(data[index], data[index + 1], data[index + 2]);
    }
  }

  return null;
}

function TagEditor({ tags, onChange }) {
  const [input, setInput] = useState("");

  const addTag = () => {
    const nextTag = input.trim().replace(/^#/, "");
    if (tags.length >= 12 || !nextTag || tags.some((tag) => tag.toLowerCase() === nextTag.toLowerCase())) return;
    onChange([...tags, nextTag]);
    setInput("");
  };

  return (
    <div className="tag-editor">
      <div className="editable-tags">
        {tags.map((tag) => (
          <span className="editable-tag" key={tag}>
            {tag}
            <button type="button" onClick={() => onChange(tags.filter((existing) => existing !== tag))} aria-label={`Remove ${tag}`}>
              <X size={12} weight="regular" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      <div className="tag-input-row">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              addTag();
            }
          }}
          maxLength={40} placeholder="Add a detail"
          aria-label="Add detail tag"
        />
        <button type="button" onClick={addTag} disabled={!input.trim() || tags.length >= 12} aria-label="Add detail">
          <Plus size={15} weight="regular" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ColorControl({ label, field, value, palette, onChange, sampling, setSampling, optional = false, onClear, onAdd }) {
  if (optional && !value) {
    return (
      <div className="color-slot empty-color-slot">
        <div className="color-slot-heading">
          <span>{label}</span>
          <small>Optional</small>
        </div>
        <button className="add-secondary-button" type="button" onClick={onAdd}>Add secondary color</button>
      </div>
    );
  }

  return (
    <div className="color-slot">
      <div className="color-slot-heading">
        <span>{label}</span>
        {optional && <button type="button" onClick={onClear}>Remove</button>}
      </div>
      <label className="selected-color-control">
        <input
          type="color"
          value={value || "#9a9286"}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`Choose ${label.toLowerCase()}`}
        />
        <span className="selected-color-copy">
          <small>Selected</small>
          <strong>{value || "Custom"}</strong>
        </span>
      </label>
      {setSampling && <>
        <div className="suggestion-heading">
          <span>Image suggestions</span>
          <small>Tap a color</small>
        </div>
        <div className="palette" aria-label={`${label} suggestions from image`}>
          {palette.map((color) => (
            <button
              type="button"
              key={color}
              className={value?.toLowerCase() === color.toLowerCase() ? "active" : ""}
              style={{ backgroundColor: color }}
              onClick={() => onChange(color)}
              aria-label={`Use ${color} as ${label.toLowerCase()}`}
              title={color}
            />
          ))}
        </div>
        <button
          className={`sample-button${sampling === field ? " active" : ""}`}
          type="button"
          onClick={() => setSampling((current) => current === field ? null : field)}
        >
          {sampling === field ? "Cancel picking" : `Pick ${label.toLowerCase()} from image`}
        </button>
      </>}
    </div>
  );
}

function ItemEditor({ draft, setDraft, palette, sampling, setSampling, sampleStatus, hasImage, disabled }) {
  const suggestedSecondary = palette.find((color) => color.toLowerCase() !== draft.color?.toLowerCase()) || "#9a9286";

  return (
    <fieldset className="item-editor" disabled={disabled}>
      <label className="field">
        <span>Name</span>
        <input
          maxLength={120}
          required
          value={draft.name}
          onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
          placeholder={CATEGORY_MAP[draft.part]?.singular || "Wardrobe item"}
        />
      </label>

      <label className="field">
        <span>Category</span>
        <CategorySelect part={draft.part} onChange={part => setDraft(current => ({ ...current, part }))} />
      </label>

      <label className="field">
        <span>Ownership</span>
        <select value={draft.ownership} onChange={event => setDraft(current => ({ ...current, ownership: event.target.value }))}>
          <option value="unconfirmed">Not confirmed yet</option>
          <option value="owned">I still own this</option>
          <option value="no-longer-owned">No longer owned</option>
        </select>
      </label>
      <fieldset className="color-field">
        <legend>Colors</legend>
        <div className="colors-editor">
          <ColorControl
            label="Primary color"
            field="primary"
            value={draft.color}
            palette={palette}
            onChange={(color) => setDraft((current) => ({ ...current, color }))}
            sampling={sampling}
            setSampling={hasImage ? setSampling : null}
          />
          <ColorControl
            label="Secondary color"
            field="secondary"
            value={draft.secondaryColor}
            palette={palette}
            onChange={(secondaryColor) => setDraft((current) => ({ ...current, secondaryColor }))}
            sampling={sampling}
            setSampling={hasImage ? setSampling : null}
            optional
            onClear={() => setDraft((current) => ({ ...current, secondaryColor: null }))}
            onAdd={() => setDraft((current) => ({ ...current, secondaryColor: suggestedSecondary }))}
          />
        </div>
        <p className="color-help" aria-live="polite">{sampling ? `Pick the ${sampling} color on the image.` : sampleStatus || ""}</p>
      </fieldset>

      <div className="field details-field">
        <span>Details</span>
        <TagEditor tags={draft.tags} onChange={(tags) => setDraft((current) => ({ ...current, tags }))} />
      </div>
    </fieldset>
  );
}

function itemDraft(item) {
  return {
    name: item.name || "", ownership: item.ownership || "unconfirmed", part: item.part,
    color: item.color || "#9a9286", secondaryColor: item.secondaryColor || null, tags: [...(item.tags || [])],
  };
}

function ItemViewer({ item, revision, close, write, openStudio }) {
  const [original] = useState(() => itemDraft(item));
  const [startRevision] = useState(revision);
  const [draft, setDraft] = useState(original);
  const [palette, setPalette] = useState(item.palette || []);
  const [sampling, setSampling] = useState(null);
  const [sampleStatus, setSampleStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canvas = useRef(null);
  const { name, ...details } = draft;
  const { name: oldName, ...oldDetails } = original;
  const edited = JSON.stringify(details) !== JSON.stringify(oldDetails);
  const dirty = edited || name.trim() !== oldName.trim();
  const eligible = item.generated && isOwnedPiece(item);

  function sample(event) {
    if (!sampling) return;
    canvas.current ??= buildSamplingCanvas(event.currentTarget);
    const value = sampleImageColor(event.currentTarget, canvas.current, event);
    if (!value) return setSampleStatus('Choose a point on the garment.');
    setDraft({ ...draft, [sampling === 'primary' ? 'color' : 'secondaryColor']: value });
    setPalette([value, ...palette.filter(x => x !== value)].slice(0, 5));
    setSampling(null);
    setSampleStatus('Sampled ' + value);
  }

  async function commit(changes, method = 'PATCH') {
    setBusy(true);
    try {
      await write('/api/items/' + encodeURIComponent(item.id), method, changes, startRevision);
      close();
    } catch (e) { setError(e.message); setBusy(false); }
  }

  function requestClose() {
    if (sampling) return setSampling(null);
    if (!busy && (!dirty || window.confirm('Discard your unsaved changes?'))) close();
  }

  return <Modal title={item.name} close={requestClose}>
    {item.generated && <div className={'viewer-art' + (sampling ? ' sampling' : '')}>
      <img data-piece={item.id} src={item.image} alt={item.name} onClick={sample}
        onLoad={e => setPalette([...new Set([...palette, ...extractPalette(e.currentTarget)])].slice(0,5))} />
    </div>}
    {eligible && <button className="primary wide" disabled={busy || dirty} onClick={() => openStudio([item.id])}>Try in Studio ↗</button>}
    <ItemEditor {...{ draft, setDraft, palette, sampling, setSampling, sampleStatus, hasImage: item.generated }} disabled={busy} />
    <div className="row wrap">
      <button disabled={busy || dirty} onClick={() => commit({ archived: !item.archived })}>{item.archived ? 'Restore' : 'Archive'}</button>
      <button className="danger" disabled={busy || dirty} onClick={() => {
        if (window.confirm('Permanently delete “' + item.name + '”? This removes it from outfits and deletes its try-ons. You cannot undo this here.')) commit({}, 'DELETE');
      }}>Delete permanently</button>
    </div>
    <div className="drawer-actions">
      {error && <p role="alert">{error}</p>}
      <button className="primary wide" disabled={busy || !dirty || !name.trim()}
        onClick={() => commit(edited ? draft : { name })}>Save changes</button>
    </div>
  </Modal>;
}

function Closet({ catalog, write, openStudio, setAdding }) {
  const [selected, setSelected] = useState(null);
  const [archive, setArchive] = useState(false);
  const archived = catalog.items.filter(item => item.archived);
  const other = catalog.items.filter(item => !item.archived && !isOwnedPiece(item));
  const items = archive ? archived : catalog.items.filter(isOwnedPiece);
  const item = catalog.items.find(piece => piece.id === selected);
  return <section className="collection">
    <div className="row heading">
      <h2>{archive ? 'Archived' : 'Closet'} <small>{items.length}</small></h2>
      {!archive && !demo && <button className="primary" onClick={() => setAdding(true)}><Plus /> Add pieces</button>}
      {archive && <button className="secondary" onClick={() => setArchive(false)}>Back to Closet</button>}
    </div>
    <Pieces key={String(archive)} label="closet" items={items} onPiece={piece => setSelected(piece.id)} />
    {!archive && <div className="closet-end">
      {!!other.length && <details><summary>Manage ownership ({other.length})</summary>
        {other.map(piece => <button key={piece.id} onClick={() => setSelected(piece.id)}>{piece.name} · {ownershipLabel(piece)}</button>)}
      </details>}
      {!!archived.length && <button className="secondary" onClick={() => { setArchive(true); window.scrollTo(0,0); }}>Archived ({archived.length})</button>}
    </div>}
    {item && <ItemViewer key={item.id} {...{ item, write, openStudio }} revision={catalog.revision} close={() => setSelected(null)} />}
  </section>;
}

function OutfitEditor({ look, catalog, close, write }) {
  const [draft, setDraft] = useState(() => outfitDraft(look));
  const [revision] = useState(catalog.revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = sortPieces(draft.itemIds.map(id => catalog.items.find(item => item.id === id) || { id, missing: true }));
  function toggle(id) {
    const itemIds = draft.itemIds.includes(id) ? draft.itemIds.filter(value => value !== id) : [...draft.itemIds, id];
    if (itemIds.length > 12) return setError('Choose up to 12 pieces.');
    setDraft({ ...draft, itemIds });
    setError('');
  }
  async function save() {
    setBusy(true);
    try {
      await write('/api/looks', 'PUT', { ...draft, id: draft.id || crypto.randomUUID() }, revision);
      close();
    } catch (e) { setError(e.message); setBusy(false); }
  }
  const unavailable = selected.some(piece => piece.missing || piece.archived);
  return <Modal title={look.id ? 'Edit outfit' : 'New outfit'} close={() => !busy && close()}>
    <label className="field">Outfit name<input value={draft.name} maxLength={120} placeholder="Weekend layers"
      onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
    <div className="chosen wrap">
      {selected.map(item => <button key={item.id} onClick={() => toggle(item.id)}>
        {item?.name || 'Missing piece'}{item?.archived ? ' · Archived' : !item.missing && !isOwnedPiece(item) ? ' · ' + ownershipLabel(item) : ''} ×
      </button>)}
    </div>
    {unavailable && <p>Restore or remove unavailable pieces.</p>}
    <Pieces items={catalog.items.filter(isOwnedPiece)} selected={draft.itemIds} label="outfit pieces" onPiece={piece => toggle(piece.id)} />
    <div className="drawer-actions">
      {error && <p role="alert">{error}</p>}
      <button className="primary wide" disabled={busy || !draft.name.trim() || !selected.length || unavailable} onClick={save}>Save outfit</button>
    </div>
  </Modal>;
}

function Outfits({ catalog, write, openStudio }) {
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const { garments, tryOns } = fittingRoomCatalog(catalog);
  async function remove(look) {
    if (!window.confirm('Delete “' + look.name + '”? Your pieces and Studio shots will stay.')) return;
    try { await write('/api/looks/' + encodeURIComponent(look.id), 'DELETE'); setError(''); }
    catch (e) { setError(e.message); }
  }
  return <section className="collection">
    <div className="row heading">
      <h2>Outfits <small>{catalog.looks.length}</small></h2>
      <button className="primary" onClick={() => setEditing({ name: '', itemIds: [] })}><Plus /> New outfit</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!catalog.looks.length && <p className="empty">No saved outfits yet.</p>}
    <div className="lookbook">
      {[...catalog.looks].reverse().map(look => {
        const pieces = sortPieces(look.itemIds.map(id => catalog.items.find(piece => piece.id === id)));
        const ready = pieces.every(item => garments.includes(item)) && new Set(pieces.map(x => x.part)).size === pieces.length && pieces.length <= 5;
        const shot = ready && tryOns.findLast(job => job.status === 'complete' && matchesSelection(job, catalog.model?.image, pieces, job));
        return <article className="look" key={look.id}>
          <div className={'spread' + (shot ? ' with-shot' : '')}>
            {shot && <img loading="lazy" src={shot.image} alt={look.name} />}
            <div className="collage">{pieces.map(item =>
              <span key={item.id} title={item.name}><Cutout item={item} /></span>)}</div>
          </div>
          <h3>{look.name}</h3>
          <p>{pieces.length} {pieces.length === 1 ? 'piece' : 'pieces'}{!ready && ' · Not ready for Studio'}</p>
          <div className="row wrap">
            <button className="primary" disabled={!ready} onClick={() => openStudio(look.itemIds, shot)}>Try in Studio ↗</button>
            <button onClick={() => setEditing(look)}>Edit</button>
            <button className="danger" onClick={() => remove(look)}>Delete</button>
          </div>
        </article>;
      })}
    </div>
    {editing && <OutfitEditor look={editing} {...{ catalog, write }} close={() => setEditing(null)} />}
  </section>;
}

const tabs = ['Studio', 'Closet', 'Outfits'];
function tabFor(hash) {
  if (hash === 'wardrobe') return 'Closet';
  if (hash === 'looks') return 'Outfits';
  return tabs.find(tab => tab.toLowerCase() === hash) || 'Studio';
}

export function App({ initialCatalog, initialView } = {}) {
  const [adding, setAdding] = useState(false);
  const [catalog, setCatalog] = useState(initialCatalog);
  const [tab, setTab] = useState(() => tabFor(initialView || location.hash.slice(1)));
  const [launch, setLaunch] = useState({});
  const [error, setError] = useState('');
  const pending = catalog?.tryOns?.some(job => ['queued', 'running'].includes(job.status));

  function accept(next) {
    setCatalog(current => !current || next.revision >= current.revision ? next : current);
    setError('');
  }

  useEffect(() => {
    const changed = () => setTab(tabFor(location.hash.slice(1)));
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  useEffect(() => {
    if (catalog && !pending) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        accept(await api('/api/catalog', 'GET', undefined, { signal: controller.signal }));
      } catch {
        if (!controller.signal.aborted) setError('Connection interrupted. Retrying…');
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 2200);
    }
    if (!catalog) refresh();
    else timer = setTimeout(refresh, 2200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [!!catalog, pending]);

  async function write(url, method, data = {}, revision = catalog.revision, options) {
    const result = await api(url, method, data instanceof Blob ? data : { ...data, revision }, options);
    accept(result.catalog || result);
    return result;
  }

  function navigate(next) {
    setTab(next);
    history.replaceState(null, '', '#' + next.toLowerCase());
    window.scrollTo(0, 0);
  }
  function openStudio(itemIds, shot) {
    setLaunch({ itemIds, options: settings(shot || {}), request: shot?.id });
    navigate('Studio');
  }
  return <>
    <header className="mast"><div className="shell row">
      <div className="brand"><h1>Wardrobe</h1>{demo && <span className="demo-badge">Offline demo</span>}</div>
      <nav className="segment" aria-label="Wardrobe">
        {tabs.map(name => <button key={name} aria-pressed={tab === name} onClick={() => navigate(name)}>{name}</button>)}
      </nav>
    </div></header>
    <main className="shell">
      {error && <p role="alert">{error}</p>}
      {!catalog && !error && <p className="empty">Loading wardrobe…</p>}
      {catalog && <>
        <div hidden={tab !== 'Studio'}><FittingRoom visible={tab === 'Studio'} {...{ catalog, launch, write, accept }} /></div>
        {tab === 'Closet' && <Closet {...{ catalog, write, openStudio, setAdding }} />}
        {adding && <ExtractionModal accept={accept} close={() => setAdding(false)} />}
        {tab === 'Outfits' && <Outfits {...{ catalog, write, openStudio }} />}
      </>}
    </main>
  </>;
}
