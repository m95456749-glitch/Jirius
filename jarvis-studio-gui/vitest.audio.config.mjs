import { defineConfig } from 'vitest/config';
// These suites do not use the Rust core; keep audio/privacy regression tests runnable
// without a Rust/WASM or Android SDK installation. The default suite still builds core.
export default defineConfig({ test: { include: [
  'src/hooks/brain/useVoice.test.jsx',
  'src/brain/tools/handlers/voiceTask.test.ts',
  'src/brain/platform/webspeech.test.ts',
  'src/brain/platform/stt.test.ts',
  'src/brain/platform/nativeSpeech.test.ts',
  'src/brain/platform/whisperAudioQuality.test.ts',
  'src/brain/tools/freeInfo.test.ts',
  'src/brain/platform/wakeword.test.ts',
  'src/hooks/brain/useChatTurns.test.jsx',
  'src/hooks/brain/useConversations.test.jsx',
  'src/brain/platform/edgeTtsConsent.test.ts',
  'src/brain/platform/geminiTtsConsent.test.ts',
  'src/brain/providers/streaming.test.ts',
  'src/brain/providers/textStream.test.ts',
  'src/brain/providers/brainAvailability.test.ts',
  'src/brain/tts/sentenceBuffer.test.ts',
  'src/brain/identity/speakerRecognition.test.ts',
  'src/brain/conversation/context.test.ts',
  'src/brain/audio/session.test.ts',
  'src/brain/persianCommands.test.ts',
  'src/brain/formatting.test.ts',
  'src/brain/requests/personaEngine.test.ts',
  'src/brain/requests/systemPrompt.test.ts',
  'src/brain/requests/turnContext.test.ts',
] } });
