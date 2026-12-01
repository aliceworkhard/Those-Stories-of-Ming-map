/**
 * Zero-dependency Web Speech API Chinese Storytelling Narrator ("明月说书旁白").
 * Tracks live playback state & chunks long paragraphs by sentence so Chromium
 * desktop engines never stall at the ~15-second utterance cutoff!
 */

export interface NarrationState {
  isSpeaking: boolean;
  source: string | null;
}

type NarrationListener = (state: NarrationState) => void;

let currentState: NarrationState = { isSpeaking: false, source: null };
let narrationGen = 0;
const listeners = new Set<NarrationListener>();

function emitNarrationState(next: NarrationState): void {
  if (
    currentState.isSpeaking === next.isSpeaking &&
    currentState.source === next.source
  ) {
    return;
  }
  currentState = next;
  for (const fn of listeners) {
    fn(currentState);
  }
}

export function isSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

export function getNarrationState(): NarrationState {
  return currentState;
}

export function subscribeNarrationState(
  listener: NarrationListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function stopAtlasNarration(): void {
  narrationGen += 1;
  if (isSpeechSupported()) {
    try {
      // Chrome/Edge quirk: resume before cancel ensures paused/stuck queues flush immediately
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  emitNarrationState({ isSpeaking: false, source: null });
}

function pickBestChineseVoice(): SpeechSynthesisVoice | null {
  if (!isSpeechSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  const zhVoices = voices.filter((v) =>
    /^(zh|cmn)/i.test(v.lang.replace('_', '-'))
  );
  if (zhVoices.length === 0) return null;

  // Prefer natural neural voices on Windows/Edge/macOS/iOS/Android when available
  const preferred = zhVoices.find((v) =>
    /(Xiaoxiao|Yunxi|Yunjian|Tingting|Meijia|Google\s*普通话)/i.test(v.name)
  );
  return preferred ?? zhVoices.find((v) => /CN/i.test(v.lang)) ?? zhVoices[0];
}

function splitSpeechChunks(text: string, maxLen = 110): string[] {
  const sentences = text
    .split(/(?<=[。！？；!?])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return [text];

  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    if (current && current.length + s.length > maxLen) {
      chunks.push(current);
      current = s;
    } else {
      current += s;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [text];
}

export function speakAtlasText(
  text: string,
  rate = 1.06,
  source = 'global'
): void {
  if (!isSpeechSupported()) return;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return;

  try {
    narrationGen += 1;
    const myGen = narrationGen;

    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
    window.speechSynthesis.cancel();

    const chunks = splitSpeechChunks(cleaned);
    const voice = pickBestChineseVoice();
    const clampedRate = Math.max(0.85, Math.min(1.45, rate));

    emitNarrationState({ isSpeaking: true, source });

    let idx = 0;
    const speakNext = () => {
      if (myGen !== narrationGen) return;
      if (idx >= chunks.length) {
        emitNarrationState({ isSpeaking: false, source: null });
        return;
      }
      const utter = new window.SpeechSynthesisUtterance(chunks[idx++]);
      utter.lang = 'zh-CN';
      utter.rate = clampedRate;
      utter.pitch = 1.0;
      if (voice) {
        utter.voice = voice;
      }
      utter.onend = () => {
        if (myGen !== narrationGen) return;
        speakNext();
      };
      utter.onerror = () => {
        if (myGen !== narrationGen) return;
        emitNarrationState({ isSpeaking: false, source: null });
      };
      window.speechSynthesis.speak(utter);
    };

    speakNext();
  } catch {
    emitNarrationState({ isSpeaking: false, source: null });
  }
}

/**
 * Toggles speech playback cleanly:
 * - If currently speaking, immediately stops narration and returns `false`.
 * - Otherwise starts speaking `text` and returns `true`.
 */
export function toggleSpeakAtlasText(
  text: string,
  rate = 1.06,
  source = 'drawer'
): boolean {
  const synthActive =
    isSpeechSupported() &&
    (window.speechSynthesis.speaking || window.speechSynthesis.pending);

  if (currentState.isSpeaking || synthActive) {
    stopAtlasNarration();
    return false;
  }

  speakAtlasText(text, rate, source);
  return true;
}
