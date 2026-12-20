// The talking-model menu (AC-55). The server only accepts these ids (server/config.js,
// MODEL_CHOICES); anything else is ignored there and the .env / default model is used.

export const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5 · Fast' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 · Balanced' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5 · Smartest' },
];
export const MODEL_HINT = 'Smarter is slower and costs more';
export const MODEL_KEY = 'jarvis.model';

/**
 * Which choice to show, and what to send. A saved choice wins; otherwise the model from .env
 * (or the default). If .env names a model that isn't in the menu, an extra "As set up" entry
 * stands for it and nothing is sent, so the server keeps using it.
 * @returns { selected: id or '', options: [{ id, label }] }
 */
export function modelMenu(saved, envModel) {
  const known = (id) => MODELS.some((m) => m.id === id);
  const options = [...MODELS];
  if (envModel && !known(envModel)) options.push({ id: '', label: 'As set up' });
  if (known(saved)) return { selected: saved, options };
  return { selected: known(envModel) ? envModel : (envModel ? '' : MODELS[0].id), options };
}
