import { demo } from './api-client.mjs';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowsOut, Check, Minus, Plus, Shuffle, X } from '@phosphor-icons/react';
import { Cutout, Modal, Pieces, SessionImage, SessionToken } from './Pieces.jsx';
import { fittingRoomCatalog, savedPreview } from './saved-preview.mjs';
import { matchesSelection, PRESETS, PRESET_MAP, isRetired, settings } from './try-on.mjs';
import { ModelPicker } from './ModelPicker.jsx';
import { OnlineTryOn, useOnlineTryOn } from './OnlineTryOn.jsx';
import { CATEGORIES, sortPieces } from './categories.mjs';

const shotLabel = job => isRetired(job) ? 'Legacy' : PRESET_MAP[job.style || 'studio'].label;
const active = job => ['queued', 'running'].includes(job?.status);

function Inspect({ image, close }) {
  const [zoom, setZoom] = useState(1);
  const drag = useRef(null);
  const area = useRef(null);
  const change = amount => setZoom(value => Math.min(5, Math.max(1, value + amount)));
  useEffect(() => {
    const el = area.current;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom]);
  return <Modal title="Inspect" close={close} className="inspect">
    <div ref={area} className="zoom-area" tabIndex={0}
      onDoubleClick={() => setZoom(zoom === 1 ? 2 : 1)}
      onPointerDown={e => {
        if (e.pointerType !== 'mouse') return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        drag.current = [e.clientX + el.scrollLeft, e.clientY + el.scrollTop];
      }}
      onPointerMove={e => {
        if (!drag.current) return;
        e.currentTarget.scrollLeft = drag.current[0] - e.clientX;
        e.currentTarget.scrollTop = drag.current[1] - e.clientY;
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <SessionImage draggable={false} src={image} alt="Full size studio view" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }} />
    </div>
    <div className="zoom-controls row">
      <button aria-label="Zoom out" disabled={zoom === 1} onClick={() => change(-0.5)}><Minus /></button>
      <button aria-label="Reset zoom" onClick={() => setZoom(1)}>{zoom * 100}%</button>
      <button aria-label="Zoom in" disabled={zoom === 5} onClick={() => change(0.5)}><Plus /></button>
    </div>
  </Modal>;
}

function Progress({ job }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const time = job.progress?.startedAt || Date.parse(job.createdAt);
  const elapsed = Math.max(0, Math.floor((now - time) / 1000)) || 0;
  const step = job.status === 'queued' ? 0 :
    ({ connecting: 1, preparing: 1, creating: 2, generating: 2, saving: 3 })[job.progress?.stage] ?? 1;
  return <div className="progress" role="status">
    {['Queued', 'Prep', 'Creating', 'Saving'].map((name, i) =>
      <span key={name} aria-current={step === i ? 'step' : undefined}>{name}</span>)}
    <strong aria-live="off">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</strong>
  </div>;
}

function Recent({ jobs, current, load, remove, busy }) {
  if (!jobs.length) return null;
  return <div className="recent">
    <h3>Recent Looks</h3>
    <div className="strip">
      {jobs.map(job => <div className="frame" key={job.id}>
        <button className="shot" aria-pressed={current === job.id} onClick={() => load(job)}
          aria-label={[shotLabel(job), job.status, ...job.items.map(x => x.name)].join(' · ')}>
          {job.status === 'complete' ? <SessionImage draggable={false} src={job.image} loading="lazy" alt="" />
            : <span>{job.status === 'failed' ? 'Failed' : job.status === 'queued' ? 'Queued' : 'Running'}</span>}
          <b>{shotLabel(job)}</b>
        </button>
        {!active(job) && <button className="remove-shot" aria-label="Delete try-on" disabled={busy}
          onClick={() => remove(job)}><X size={13} weight="bold" /></button>}
      </div>)}
    </div>
  </div>;
}

export function FittingRoom({ catalog, launch = {}, write, accept, visible = true }) {
  const { garments, tryOns } = fittingRoomCatalog(catalog);
  const model = catalog.model?.image;
  const recent = [...tryOns].reverse();
  const initial = launch.itemIds ? launch : recent.find(job => job.modelImage === model && !isRetired(job));
  const [selected, setSelected] = useState(() => launch.itemIds || initial?.items.map(x => x.id) || []);
  const [options, setOptions] = useState(() => launch.options || settings(initial));
  const [request, setRequest] = useState(launch.request || initial?.id);
  const selectionVersion = useRef(0);
  const lastLaunch = useRef(launch);
  const [base, setBase] = useState(false);
  const [inspect, setInspect] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const online = useOnlineTryOn({ visible, onChange: replacePiece, accept });
  const available = [...garments, ...online.pieces];
  const { style, prompt } = options;
  const chosen = sortPieces(selected.map(id => available.find(item => item.id === id)).filter(Boolean));
  const ids = chosen.map(item => item.id);
  const matches = job => matchesSelection(job, model, chosen, options);
  const unsaved = online.pieces.some(item => ids.includes(item.id));
  const jobs = unsaved ? online.tryOns : tryOns;
  const history = jobs.find(job => job.id === request);
  const focused = history && matches(history) ? history : null;
  const latest = focused || jobs.findLast(job => active(job) && matches(job)) || jobs.findLast(matches);
  const pending = active(latest);
  const failed = latest?.status === 'failed';
  const saved = savedPreview(jobs, model, chosen, options);
  const shot = history?.status === 'complete' && (!unsaved || focused) ? history : saved;
  const historical = shot && !matches(shot);
  const shown = base ? shot?.modelImage || model : shot?.image || model;
  const inBook = catalog.looks.some(look => look.itemIds.length === ids.length && look.itemIds.every(id => ids.includes(id)));
  const updatingOnline = unsaved && (!!online.status || online.removing.length > 0);
  const conflict = new Set(chosen.map(piece => piece.part)).size !== chosen.length;

  // Keep in-flight online imports and polling alive when opening a saved look.
  useLayoutEffect(() => {
    if (launch === lastLaunch.current || !launch.itemIds) return;
    lastLaunch.current = launch;
    reset();
    setSelected(launch.itemIds);
    setOptions(launch.options || settings());
    setRequest(launch.request);
    setNoteOpen(false);
  }, [launch]);

  // Match a cached composition when the last piece of a demo outfit changes.
  const selectionKey = ids.join(',');
  useEffect(() => {
    if (!demo) return;
    const cached = tryOns.find(job => matchesSelection(job, model, chosen, job));
    if (cached) {
      setOptions(settings(cached));
      setRequest(cached.id);
    }
  }, [selectionKey]);

  function reset() {
    selectionVersion.current++;
    setRequest(null);
    setBase(false);
    setError('');
  }
  function replacePiece(previous, next, batch = []) {
    if (previous && !selected.includes(previous.id)) return;
    reset();
    const conflicts = new Set([...available, ...batch].filter(item => item.part === next?.part).map(item => item.id));
    setSelected(current => {
      const rest = current.filter(id => id !== previous?.id && id !== next?.id && !conflicts.has(id));
      return next ? [...rest, next.id] : rest;
    });
  }
  function choose(item) {
    if (ids.includes(item.id)) replacePiece(item, null);
    else replacePiece(null, item);
  }
  function shuffle() {
    const next = [];
    for (const { id: part, optional } of CATEGORIES) {
      if (next.length && optional && Math.random() < 0.5) continue;
      const pool = garments.filter(item => item.part === part);
      if (pool.length) next.push(pool[Math.floor(Math.random() * pool.length)].id);
    }
    reset();
    setSelected(next);
  }
  function load(job) {
    reset();
    setSelected(job.items.map(piece => piece.id));
    setOptions(settings(isRetired(job) ? {} : job));
    setRequest(job.id);
  }
  function update(next) {
    reset();
    setOptions({ ...options, ...next });
  }
  async function submit(action) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  function generate() {
    const version = selectionVersion.current;
    setBase(false);
    return submit(async () => {
      const input = { itemIds: ids, ...settings(options), modelId: catalog.activeModelId };
      const id = unsaved ? await online.generate(input) : (await write('/api/try-ons', 'POST', {
        ...input, retry: failed, forceNew: !!saved && !failed, variant: failed ? latest.variant ?? 0 : 0,
      })).requestId;
      if (selectionVersion.current === version) setRequest(id);
    });
  }
  function save() {
    const name = chosen.map(piece => piece.name).join(' + ').slice(0, 120) || 'Studio outfit';
    return submit(() => write('/api/looks', 'PUT', { itemIds: ids, name, id: crypto.randomUUID() }));
  }
  function remove(job) {
    if (!window.confirm('Delete this try-on? Saved outfits and pieces will stay.')) return;
    const version = selectionVersion.current;
    submit(async () => {
      await write('/api/try-ons/' + encodeURIComponent(job.id), 'DELETE');
      if (selectionVersion.current === version && (request === job.id || shot?.id === job.id)) reset();
    });
  }
  const action = pending ? 'Creating…' : failed ? 'Retry' : saved ? 'New take' : 'Try on';
  return <SessionToken.Provider value={online.token}><section className={online.dropActive ? 'studio drop-active' : 'studio'} aria-label="Studio" {...online.dropHandlers}>
    <div className="rack" id="picker">
      <div className="row heading">
        <h2>Pieces <small>{garments.length}</small></h2>
        <button className="back-to-stage" onClick={() => window.scrollTo(0,0)}>View look ↑</button>
        {!demo && <button className="secondary" aria-expanded={online.open} onClick={() => online.setOpen(!online.open)}>
          <Plus size={16} /> Try online
        </button>}
        <button className="secondary" onClick={shuffle} disabled={!garments.length}><Shuffle size={17} /> Shuffle look</button>
      </div>
      <OnlineTryOn {...{ online, ids, choose }} />
      <Pieces items={garments} selected={ids} label="studio pieces" onPiece={choose} />
    </div>
    <aside className="stage" aria-label="Try-on">
      <div className="row tools">
        <ModelPicker {...{ catalog, write }} internalDrag={online.internalDrag} onSwitch={reset} disabled={busy} />
        <button className="compare" aria-pressed={base} disabled={!shot} onClick={() => setBase(!base)}>Compare Base</button>
        <button className="icon" aria-label="Zoom / Inspect" title="Zoom / Inspect" disabled={!shown}
          onClick={() => setInspect(shown)}><ArrowsOut size={19} /></button>
      </div>
      <div className="pills presets" role="group" aria-label="Style">
        {PRESETS.map(({ id: key, label }) => <button key={key} aria-pressed={style === key}
          onClick={() => { if (key !== style) update({ style: key }); }}>{label}</button>)}
      </div>
      <div className={'portrait' + (pending ? ' working' : '')}>
        {shown ? <SessionImage draggable={false} src={shown} alt={base || !shot ? 'Studio base model' : 'Generated outfit'} />
          : <p>Add a model photo.</p>}
        {shown && <span className="caption">{base || !shot ? 'Base' : shotLabel(shot)}{unsaved && shot && !base && ' · Unsaved'}</span>}
        {pending && <Progress job={latest} />}
      </div>
      <div className="selection row">
        <div className="chosen">
          {chosen.map(item => <button key={item.id} title={item.name} aria-label={'Remove ' + item.name} onClick={() => choose(item)}>
            <Cutout item={item} /><X size={12} />
          </button>)}
          {!chosen.length && <span>Choose a piece</span>}
        </div>
        {!!chosen.length && <button onClick={() => { reset(); setSelected([]); }}>Clear</button>}
      </div>
      {noteOpen || prompt ? <input autoFocus={noteOpen} aria-label="Styling note" className="note" placeholder="Tucked in, evening light"
        value={prompt} maxLength={160} onBlur={() => setNoteOpen(false)} onChange={e => update({ prompt: e.target.value })} />
        : <button className="add-note" onClick={() => setNoteOpen(true)}><Plus size={14} /> Add note</button>}
      {historical && <p>Earlier take</p>}
      {failed && <p role="alert">{latest.error || 'This take failed. Retry when ready.'}</p>}
      {conflict && <p role="alert">Choose one piece per category.</p>}
      {error && <p role="alert">{error} <button onClick={() => location.reload()}>Reload</button></p>}
      <div className="actions">
        <button className="primary" title={demo ? 'Choose a cached photo from Recent Looks' : undefined} disabled={demo || busy || updatingOnline || pending || !model || !ids.length || conflict} onClick={generate}>{action}</button>
        <button className="secondary" disabled={busy || unsaved || inBook || !ids.length} onClick={save}>
          {inBook ? <><Check /> Saved</> : 'Save outfit'}
        </button>
      </div>
      <Recent jobs={recent} current={history?.id || latest?.id} {...{ load, remove, busy }} />
      {inspect && shown === inspect && <Inspect image={inspect} close={() => setInspect(null)} />}
    </aside>
  </section></SessionToken.Provider>;
}
