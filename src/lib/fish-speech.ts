// Take turns and dictation where the Mac's speech helper does not exist: the page records the mic, trims silence, and
// the harness sends each clip to Fish Audio. It speaks the same five-method contract as window.ogb's speech bridge.
import { createUploadSpeechBridge } from "./audio-recorder-speech";

export {
  createClip,
  createEndpointer,
  encodeWav,
  rms,
  SAMPLE_RATE,
  type Heard,
  type SpeechBridge,
  type SpeechPhase,
  type UploadSpeechBridge,
} from "./audio-recorder-speech";

export const fishSpeech = createUploadSpeechBridge("/api/tts/transcribe");
