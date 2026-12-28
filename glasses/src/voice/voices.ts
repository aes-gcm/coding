// Who writes down speech, the best first: that is the order of "Automatic".
import { type Settings, type VoiceId, keyOf } from '../core/settings.ts';

export interface Voice { id: VoiceId; name: string; live: boolean; /** Where keys are made; shown as text, never opened. */ keys: string }
export const VOICES: readonly Voice[] = [
  { id: 'elevenlabs', name: 'ElevenLabs', live: true, keys: 'elevenlabs.io' },
  { id: 'soniox', name: 'Soniox', live: true, keys: 'console.soniox.com' },
  { id: 'deepgram', name: 'Deepgram', live: true, keys: 'console.deepgram.com' },
  { id: 'assemblyai', name: 'AssemblyAI', live: true, keys: 'assemblyai.com' },
  { id: 'google', name: 'Google Gemini', live: true, keys: 'aistudio.google.com' },
  { id: 'openai', name: 'OpenAI', live: true, keys: 'platform.openai.com' },
  { id: 'groq', name: 'Groq', live: false, keys: 'console.groq.com' },
  { id: 'mistral', name: 'Mistral', live: false, keys: 'console.mistral.ai' },
];
export const voice = (id: string): Voice | undefined => VOICES.find((v) => v.id === id);

/** The one that writes now: the chosen one if it has a key, or the first with one. */
export function chosenVoice(s: Settings): Voice | null {
  if (s.voice.with !== 'auto') return keyOf(s, s.voice.with) ? voice(s.voice.with)! : null;
  return VOICES.find((v) => keyOf(s, v.id)) ?? null;
}
