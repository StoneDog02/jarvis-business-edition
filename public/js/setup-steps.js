// First-time setup checklist logic (setup.html, AC-50, AC-51): which steps are done,
// what each one says, and which one is open. Pure: tested in tests/setup-steps.test.js.

/**
 * @param status   from /api/status: { claude, voice: { premium, status } }
 * @param local    { mic: 'granted'|'denied'|'prompt'|'unknown', micSkipped, voiceAck, earsAck, safety: 'done'|'later'|'' }
 * @returns [{ id, title, word, done, blocking }]  word is the status shown on screen (never colour alone)
 */
import { assistantName } from './identity.js';
export function setupSteps(status, local) {
  const c = status?.claude || 'missing';
  const v = status?.voice || { premium: false, status: 'missing' };
  const claudeWord = { ok: 'Done', missing: 'Missing', invalid: 'Didn’t work', unreachable: 'Couldn’t check', 'bad-model': 'Model not found' }[c] || 'Missing';

  let voiceWord, voiceDone;
  if (!v.premium) { voiceWord = local.voiceAck ? 'Built-in voice' : 'Optional'; voiceDone = !!local.voiceAck; }
  else if (v.status === 'ok') { voiceWord = 'Done'; voiceDone = true; }
  else {
    voiceWord = { invalid: 'Didn’t work', 'bad-voice': 'Voice not found', unreachable: 'Couldn’t check' }[v.status] || 'Didn’t work';
    voiceDone = !!local.voiceAck;   // he chose to carry on with the built-in voice
  }

  const micDone = local.mic === 'granted' || !!local.micSkipped;
  const micWord = local.mic === 'granted' ? 'Done' : local.micSkipped ? 'Skipped' : local.mic === 'denied' ? 'Blocked' : 'Not set up';

  // Business Edition: the owner's name and business come first (status.owner), and Google is a
  // required step (local.google: the last Google check, 'ok' or a problem word).
  const o = status?.owner;
  const ownerStep = o ? [{ id: 'owner', title: 'You and your business', word: o.name && o.business ? 'Done' : 'Not set up', done: !!(o.name && o.business), blocking: true }] : [];
  const g = local.google;
  const googleWord = { ok: 'Done', 'google-login': 'Signed out', 'google-permission': 'Permission missing', 'google-missing': 'Not set up', unreachable: 'Couldn’t check' }[g] || 'Not set up';
  const googleStep = g === undefined ? [] : [{ id: 'google', title: 'Google (calendar and email)', word: g !== 'ok' && local.googleSkipped ? 'Later' : googleWord, done: g === 'ok' || !!local.googleSkipped, blocking: g !== 'ok' }];
  const steps = [
    ...ownerStep,
    { id: 'claude', title: 'Claude key', word: claudeWord, done: c === 'ok', blocking: c !== 'ok' && c !== 'unreachable' },
    ...googleStep,
    { id: 'voice', title: `${assistantName()}’s voice`, word: voiceWord, done: voiceDone, blocking: false },
    { id: 'mic', title: 'Microphone', word: micWord, done: micDone, blocking: false },
  ];
  // Natural listening (Deepgram Flux, optional), shown when the server reports it.
  const e = v.ears;
  if (e) {
    const ok = e.flux && e.status === 'ok';
    const earsWord = ok ? 'Done'
      : !e.flux ? (local.earsAck ? 'Chrome’s listening' : 'Optional')
        : { invalid: 'Didn’t work', unreachable: 'Couldn’t check' }[e.status] || 'Didn’t work';
    steps.push({ id: 'ears', title: 'Natural listening', word: earsWord, done: ok || !!local.earsAck, blocking: false });
  }
  return [
    ...steps,
    { id: 'safety', title: 'Safety net: spend limit in the Anthropic Console', word: local.safety === 'done' ? 'Done' : local.safety === 'later' ? 'Later' : 'Recommended', done: !!local.safety, blocking: false },
  ];
}

/** The one step to show open: the first unfinished one, or null when all are done. */
export function openStep(steps) {
  const s = steps.find((x) => !x.done);
  return s ? s.id : null;
}

/**
 * Should the checklist appear when Jarvis opens? Always on the first run; later only when
 * the Claude key (or a premium voice key that was added) is missing or broken (setup.html 13).
 */
export function needsSetup(status, { setupDone }) {
  if (!setupDone) return true;
  if (status?.owner && !(status.owner.name && status.owner.business)) return true;   // Business Edition
  const c = status?.claude;
  if (c && c !== 'ok' && c !== 'unreachable') return true;
  const v = status?.voice;
  if (v && v.ears && v.ears.flux && v.ears.status === 'invalid') return true;   // a wrong Deepgram key
  return !!(v && v.premium && (v.status === 'invalid' || v.status === 'bad-voice'));
}
