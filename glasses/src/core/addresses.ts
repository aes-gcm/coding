// Everything the program may talk to, apart from the models (services.ts). The Even app lets a page reach only what is on the list
// in app.json; scripts/manifest.mjs makes that list from here, and the build fails when an address in the code is not on it.
export const A = {
  elevenlabs: 'https://api.elevenlabs.io', elevenlabsLive: 'wss://api.elevenlabs.io',
  soniox: 'https://api.soniox.com', sonioxLive: 'wss://stt-rt.soniox.com',
  deepgram: 'https://api.deepgram.com', deepgramLive: 'wss://api.deepgram.com',
  assemblyaiToken: 'https://token.assemblyai.com', assemblyaiSync: 'https://sync.assemblyai.com', assemblyaiLive: 'wss://streaming.assemblyai.com',
  openaiLive: 'wss://api.openai.com', googleLive: 'wss://generativelanguage.googleapis.com',
  fal: 'https://fal.run', serper: 'https://google.serper.dev', tavily: 'https://api.tavily.com', exa: 'https://api.exa.ai',
  weather: 'https://api.open-meteo.com', towns: 'https://geocoding-api.open-meteo.com',
  commons: 'https://commons.wikimedia.org', pictures: 'https://upload.wikimedia.org', thumbs: 'https://thumb.wikimedia.org',
} as const;

/** Each language has its Wikipedia at an address of its own. */
export const WIKIS: Record<string, string> = {
  en: 'https://en.wikipedia.org', ru: 'https://ru.wikipedia.org', es: 'https://es.wikipedia.org', fr: 'https://fr.wikipedia.org', de: 'https://de.wikipedia.org', it: 'https://it.wikipedia.org', pt: 'https://pt.wikipedia.org',
  zh: 'https://zh.wikipedia.org', ja: 'https://ja.wikipedia.org', ko: 'https://ko.wikipedia.org', uk: 'https://uk.wikipedia.org', pl: 'https://pl.wikipedia.org', tr: 'https://tr.wikipedia.org', ar: 'https://ar.wikipedia.org', he: 'https://he.wikipedia.org', hi: 'https://hi.wikipedia.org', nl: 'https://nl.wikipedia.org',
};
