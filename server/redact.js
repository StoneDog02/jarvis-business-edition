// Keeps keys out of logs and error messages.

const SHAPES = [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, /sk-ant-[A-Za-z0-9_-]{8,}/g, /\bsk[-_][A-Za-z0-9_-]{16,}/g, /\blin_(api|oauth)_[A-Za-z0-9]{8,}/g];

/** `text` with the given keys, and anything shaped like a key, replaced. */
export function redact(text, keys = []) {
  let out = String(text ?? '');
  for (const key of keys) if (key && key.length >= 6) out = out.split(key).join('[key removed]');
  for (const shape of SHAPES) out = out.replace(shape, '[key removed]');
  return out;
}
