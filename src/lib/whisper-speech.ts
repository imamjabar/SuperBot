// Browser dictation backed by the server's Whisper service when the browser has no speech service of its own.
import { createUploadSpeechBridge } from "./audio-recorder-speech";
import { getDictationDeviceId, getDictationLanguage } from "./dictation-prefs";

export const whisperSpeech = createUploadSpeechBridge("/api/tts/transcribe", {
  getDeviceId: getDictationDeviceId,
  getLanguage: getDictationLanguage,
  warmEndpoint: "/api/tts/whisper/warm",
});
