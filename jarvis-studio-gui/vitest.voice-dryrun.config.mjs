import { defineConfig } from 'vitest/config';
// Boundary simulation without Rust, Android hardware, credentials or provider traffic.
export default defineConfig({ esbuild: { jsx: 'automatic' }, test: { include: [
  'src/hooks/brain/voicePipeline.dryrun.test.jsx',
  'src/hooks/brain/useVoice.test.jsx',
  'src/hooks/brain/useChatTurns.test.jsx',
  'src/brain/configSecrets.test.ts',
  'src/brain/platform/stt.test.ts',
  'src/brain/platform/nativeSpeech.test.ts',
  'src/brain/platform/whisperAudioQuality.test.ts',
  'src/brain/platform/bargeIn.test.ts',
  'src/brain/platform/webspeech.test.ts',
  'src/brain/platform/wakeword.test.ts',
  'src/brain/conversation/companion.test.ts',
  'src/brain/platform/nativeBarge.test.ts',
] } });
