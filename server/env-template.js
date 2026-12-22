// The key names Jarvis reads, with no values. This is the same text as .env.example;
// it is used to create .env for the owner (on his click in the setup screen) if .env.example
// is missing. Keep the two in step.

export const ENV_TEMPLATE = `# Jarvis settings. Paste your keys straight after the "=", with no spaces or quotes.
# This file stays on this Mac: it is never uploaded or committed to git.

# Required: your Claude key from https://platform.claude.com/settings/keys
ANTHROPIC_API_KEY=

# Optional: premium voice (ElevenLabs). Leave empty to use the Mac's free built-in voice.
ELEVENLABS_API_KEY=
# Optional: which ElevenLabs voice to use (a voice ID from your ElevenLabs account).
ELEVENLABS_VOICE_ID=
# Optional: ElevenLabs voice model. Default: eleven_flash_v2_5 (fast, lowest price).
ELEVENLABS_MODEL=

# Optional: Fish Audio voice. The voice ID and model are chosen on the Settings page.
FISH_API_KEY=

# Optional: Deepgram key for more natural listening (Deepgram Flux): Jarvis waits while you
# think and hears you better when you talk over it. Leave empty to use Chrome's built-in
# listening. The README explains how to get a key.
DEEPGRAM_API_KEY=

# Optional advanced settings. Leave empty for the defaults.
# Claude model. Default: claude-haiku-5-5 (fastest, thinking off). For deeper but slower
# replies use claude-opus-5-5 (it always thinks a little) or claude-sonnet-5-5.
JARVIS_MODEL=
# Reply effort: low, medium or high. Default: low (quickest). xhigh or max keep thinking on.
JARVIS_EFFORT=
# Natural listening patience. End-of-turn certainty, 0.5 to 1.0 (higher waits longer before
# replying). Default: 0.8
JARVIS_EOT_THRESHOLD=
# Longest pause, in milliseconds, before Jarvis takes it that you have finished. Default: 6000
JARVIS_EOT_TIMEOUT_MS=
# Port for the local address http://localhost:8766. Default: 8766
JARVIS_PORT=
# Where the Google Workspace tool (gws) is, for reading your calendar and email. Leave empty
# to use ~/.local/bin/gws.
GWS_PATH=
`;

/** The key names, as listed in the template (used by tests to check they match the code). */
export const KEY_NAMES = [...ENV_TEMPLATE.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]);
