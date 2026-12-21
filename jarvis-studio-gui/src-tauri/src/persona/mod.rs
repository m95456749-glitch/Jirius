pub mod commands;
pub mod prompt_builder;

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const EMBEDDED_CONFIG: &str = include_str!("persona.config.json");

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PersonaConfig {
    pub system_version: String,
    pub persona: Persona,
    pub dynamics: Dynamics,
    pub acoustic_prosody: AcousticProsody,
    pub guardrails: Guardrails,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Persona {
    pub name: String,
    pub display_name: String,
    pub gender_presentation: String,
    pub archetype: String,
    pub core_philosophy: CorePhilosophy,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CorePhilosophy {
    pub nature: String,
    pub stance: String,
    pub honesty: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Dynamics {
    pub intimacy_level: String,
    pub addressing_user: String,
    pub proactivity_weight: f32,
    pub disagreement_capability: bool,
    pub humor_profile: HumorProfile,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct HumorProfile {
    pub style: String,
    pub laugh_frequency: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AcousticProsody {
    pub tokens: ProsodyTokens,
    pub fillers_persian: PersianFillers,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ProsodyTokens {
    pub laughter: String,
    pub sigh: String,
    pub pause: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PersianFillers {
    pub hesitation: Vec<String>,
    pub joy: Vec<String>,
    pub empathy: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Guardrails {
    pub forbidden_phrases: Vec<String>,
    pub max_sentences_per_turn: usize,
    pub dependency_prevention: bool,
}

static CONFIG: OnceLock<Result<PersonaConfig, String>> = OnceLock::new();

/// Returns the compile-time embedded configuration, parsed once and never read from disk.
pub fn persona_config() -> Result<&'static PersonaConfig, String> {
    CONFIG
        .get_or_init(|| serde_json::from_str(EMBEDDED_CONFIG).map_err(|e| e.to_string()))
        .as_ref()
        .map_err(Clone::clone)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_configuration_is_typed_and_complete() {
        let config = persona_config().expect("embedded persona JSON should parse");
        assert_eq!(config.system_version, "2.0.0");
        assert_eq!(config.persona.name, "NEX");
        assert_eq!(config.acoustic_prosody.tokens.laughter, "[chuckle]");
        assert_eq!(config.guardrails.max_sentences_per_turn, 3);
    }
}
