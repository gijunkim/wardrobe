export const PRESETS = [
  { id: 'studio', label: 'Studio' },
  { id: 'street', label: 'Street' },
  { id: 'editorial', label: 'Editorial' },
];
export const PRESET_MAP = Object.fromEntries(PRESETS.map(preset => [preset.id, preset]));
export const PRESET_IDS = PRESETS.map(preset => preset.id);
const retiredStyles = ['realistic', 'turnaround', 'figurine'];
export const isRetired = job => job?.mode === '3d' || retiredStyles.includes(job?.style);

export function settings({ style = 'studio', prompt = '', mode } = {}) {
  if ((mode !== undefined && mode !== '2d') || !PRESET_IDS.includes(style)) throw new Error('Invalid try-on style');
  if (typeof prompt !== 'string' || prompt.trim().length > 160) throw new Error('Invalid styling note');
  return { style, prompt: prompt.trim() };
}

export function validateStoredJobSettings(job) {
  const legacy = job.mode === '3d' && (job.style === undefined || retiredStyles.includes(job.style));
  const { prompt } = settings(legacy ? { prompt: job.prompt } : job);
  if (job.prompt !== undefined && job.prompt !== prompt) throw new Error('Invalid styling note');
}

export function matchesSelection(job, modelImage, chosen, options) {
  if (isRetired(job) || isRetired(options) || !modelImage || job.modelImage !== modelImage ||
      !chosen.length || job.items.length !== chosen.length) return false;
  const a = settings(job);
  const b = settings(options);
  const pieces = new Map(chosen.map(piece => [piece.id, piece]));
  return a.style === b.style && a.prompt === b.prompt && job.items.every(item => {
    const piece = pieces.get(item.id);
    return piece && pieces.delete(item.id) && piece.image === item.image &&
      (item.part === undefined || item.part === piece.part);
  });
}
