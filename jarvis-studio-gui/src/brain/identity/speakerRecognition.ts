/** Offline speaker-recognition contract only; no model or biometric template is stored in this phase. */

export type SpeakerIdentity = "unknown" | "owner" | "other-speaker";

export interface SpeakerRecognitionInput {
  /** Ephemeral mono samples; callers must release them after identify() resolves. */
  samples: Float32Array;
  sampleRateHz: number;
}

export interface SpeakerRecognitionResult {
  identity: SpeakerIdentity;
  /** Calibrated confidence in [0, 1]; zero for an unconfigured recognizer. */
  confidence: number;
  /** Machine-readable reason for audit/UI handling, never a transcript. */
  reason: "recognized" | "not-enrolled" | "insufficient-audio" | "unavailable";
}

export interface OfflineSpeakerRecognizer {
  readonly mode: "offline";
  identify(input: SpeakerRecognitionInput): Promise<SpeakerRecognitionResult>;
}

/** Safe default until an explicitly enrolled local model exists: never guesses identity. */
export const unavailableSpeakerRecognizer: OfflineSpeakerRecognizer = {
  mode: "offline",
  async identify({ samples, sampleRateHz }) {
    if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0 || samples.length < sampleRateHz / 4) {
      return { identity: "unknown", confidence: 0, reason: "insufficient-audio" };
    }
    return { identity: "unknown", confidence: 0, reason: "unavailable" };
  },
};
