// Transient, allowlisted status only. Never retain model text, tool arguments or results.
const progress = new Map();
export function setProgress(id, stage) {
  if (!['preparing','connecting','creating','generating','saving'].includes(stage)) return;
  const previous = progress.get(id);
  progress.set(id, {stage, startedAt: previous?.startedAt || Date.now(), updatedAt: Date.now()});
}
export function clearProgress(id) { progress.delete(id); }
export function catalogProgress(catalog) {
  return {...catalog, tryOns: catalog.tryOns?.map(job => ({...job, progress: progress.get(job.id) || null}))};
}
export function consumeProgress(id, event) {
  if (event?.type === 'turn.started') setProgress(id,'creating');
  const item = event?.item;
  if (!item) return;
  const commentary = event.type === 'item.completed' && item.type === 'agent_message' && item.phase === 'commentary';
  const image = ['image_generation', 'imageGeneration'].includes(item.type) ||
    (item.type === 'mcp_tool_call' && /imagegen|image_gen/i.test([item.server, item.tool].join(' ')));
  if (commentary || (event.type === 'item.started' && image)) setProgress(id, 'generating');
}
export function progressLines(onEvent) {
  let buffer = '', dropping = false;
  return chunk => {
    for (const part of String(chunk).split(/(?<=\n)/)) {
      if (!dropping) buffer += part;
      if (buffer.length > 262144) {buffer='';dropping=true;}
      if (part.endsWith('\n')) {
        if (!dropping) {try {onEvent(JSON.parse(buffer));} catch { /* Ignore malformed events. */ }}
        buffer='';dropping=false;
      }
    }
  };
}
