const ACOUSTIC_TOKEN = /\[(chuckle|pause|breath)\]/gi;

/** Strip supported acoustic stage directions before text reaches a speech synthesizer. */
export function processProsodyStream(rawText: string): {
  cleanTextForTTS: string;
  detectedTokens: string[];
} {
  const detectedTokens: string[] = [];
  const cleanTextForTTS = rawText
    .replace(ACOUSTIC_TOKEN, (_token, name: string) => {
      detectedTokens.push(name.toLowerCase());
      return " ";
    })
    .replace(/[\t ]+([,.;:!?،؛؟])/g, "$1")
    .replace(/[\t ]{2,}/g, " ")
    .replace(/\s+([\n])/g, "$1")
    .trim();

  return { cleanTextForTTS, detectedTokens };
}
