//! Whose registry Turno's own images live in, and the one rule that follows from it.
//!
//! `UPSTREAM-2`. `ghcr.io/turno` is NOT ours: `turno` on GitHub is somebody else's user account,
//! not an organization of ours, so an image name under it resolves to a namespace no one here
//! controls. The images `ghcr.io/turno/turno-server` and `ghcr.io/turno/turno-agent-computer` exist
//! on a development machine only because they were built and tagged there; on any other machine a
//! `pull` would reach a third party, and a third party can replace what it serves. That is the
//! supply chain risk this module closes.
//!
//! THE RULE. An image of ours that is not already on the engine is an error the person can act on
//! ("reinstall"), never a network fetch. Third-party images (pgvector, busybox) are unaffected: they
//! come from their own registries, by digest where the release pins them.
//!
//! THE NAME IS CONFIGURATION, NOT CODE. `shared/image-registry.json` holds the owner and the
//! registry, read here at build time and by `scripts/release-local.ts`. When the CEO creates the
//! organization, that one value changes and nothing else does.

use serde::Deserialize;

/// `shared/image-registry.json`, baked in: the same file the release script reads.
const CATALOG: &str = include_str!("../../../shared/image-registry.json");

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Registry {
    /// The account or organization our images are published under.
    pub owner: String,
    /// The registry host, `ghcr.io`.
    pub registry: String,
}

impl Registry {
    /// The catalog this build was made with.
    pub fn compiled() -> Self {
        serde_json::from_str(CATALOG).expect(
            "shared/image-registry.json is baked in at build time and must name an owner and a registry",
        )
    }

    /// The prefix every image of ours starts with: `ghcr.io/turno/`.
    pub fn prefix(&self) -> String {
        format!("{}/{}/", self.registry, self.owner)
    }

    /// The repository an image of ours is published under, without its registry or namespace:
    /// `turno-server:local` for `ghcr.io/turno/turno-server:local`.
    pub fn repository(&self, image: &str) -> Option<String> {
        image.strip_prefix(&self.prefix()).map(str::to_owned)
    }
}

/// Whether `image` is one of Turno's own, publishable namespace or not.
///
/// Matches by the repository name as well as by the prefix, because a Compose default builds the
/// same image locally as `openbot-server:latest`: that name is ours to fetch from nowhere, and it
/// is not a third-party image to pull either.
pub fn is_turno_image(image: &str) -> bool {
    let registry = Registry::compiled();
    if registry.repository(image).is_some() {
        return true;
    }
    // The unqualified local names Compose builds, which no release publishes.
    const LOCAL: [&str; 7] = [
        "openbot-server",
        "openbot-agent-computer",
        "openbot-supervisor",
        "openbot-agent-bot",
        "openbot-agent-langgraph",
        "openbot-agent-claude-sdk",
        "openbot-agent-langgraph-agui",
    ];
    // Only an unqualified name is a local build: `ghcr.io/copilotkit/openbot-server` is somebody
    // else's published image, not ours. Cut at a digest as well as at a tag:
    // `openbot-server@sha256:…` is the same local name.
    if image.contains('/') {
        return false;
    }
    let repository = image.split(['@', ':']).next().unwrap_or(image);
    LOCAL.contains(&repository)
}

/// The sentence a person reads when one of our images is not on this computer.
///
/// Actionable and true: the image is not absent because the network is down, and asking a registry
/// we do not own for it is not a retry that can work. Both halves say what to do.
pub fn missing_image(image: &str) -> String {
    format!(
        "A imagem do Turno {image} não está neste computador. Reinstale o Turno para trazê-la de volta."
    )
}

/// The gate `pull_metrics::pull_image_now` applies before it reaches for a network.
///
/// Kept as a function here, and called by the pull path, so the rule the product ships is the
/// rule this test pins: a reviewer can see the refusal and the sentence in one place.
pub fn fetch_decision(image: &str, present: bool) -> FetchDecision {
    if present {
        return FetchDecision::Present;
    }
    if is_turno_image(image) {
        /*
         * OURS, PUBLISHED AND PINNED BY DIGEST: fetched (#395, 22/11). The rule was written while our
         * images were tagged under `ghcr.io/turno`, somebody else's account, where a pull could
         * install whatever they served. The catalog now names our own organization, and a reference
         * that carries its digest is the exact image the release was tested with, whoever serves the
         * bytes. Without this a Mac could never receive a new server: every upgrade and every first
         * install stopped at "not on this computer". A tag alone, a local name, or another
         * namespace is still refused.
         */
        if Registry::compiled().repository(image).is_some() && pinned_by_digest(image) {
            return FetchDecision::Fetch;
        }
        return FetchDecision::Refuse;
    }
    FetchDecision::Fetch
}

/// Whether a reference names its image by a full sha256 digest.
fn pinned_by_digest(image: &str) -> bool {
    image
        .split_once("@sha256:")
        .is_some_and(|(_, digest)| digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[derive(Debug, PartialEq, Eq)]
pub enum FetchDecision {
    /// It is already on this engine.
    Present,
    /// Not there, and ours: an error, never a request.
    Refuse,
    /// Not there, and somebody else's: fetch it from its registry.
    Fetch,
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_compiled_catalog_names_one_owner_and_one_registry() {
        let registry = Registry::compiled();
        assert_eq!(registry.registry, "ghcr.io");
        assert!(
            !registry.owner.is_empty(),
            "the owner cannot be empty: every image of ours is built from it"
        );
        assert_eq!(registry.prefix(), format!("ghcr.io/{}/", registry.owner));
    }

    #[test]
    fn our_images_are_recognised_by_namespace_and_by_local_name() {
        let registry = Registry::compiled();
        for image in [
            format!("{}turno-server:v1.0.1", registry.prefix()),
            format!("{}turno-agent-computer@sha256:{}", registry.prefix(), "a".repeat(64)),
            "openbot-server:latest".to_string(),
            "openbot-agent-computer:latest".to_string(),
        ] {
            assert!(is_turno_image(&image), "{image} is ours");
        }
    }

    #[test]
    fn third_party_images_are_not_ours() {
        for image in [
            "busybox:1.37",
            "pgvector/pgvector:pg17",
            "ghcr.io/spiffe/spire-agent:1.15.1",
            "ghcr.io/copilotkit/openbot-server@sha256:abc",
            "docker.io/library/registry:2",
            "rancher/k3s:v1.31.4-k3s1",
        ] {
            assert!(!is_turno_image(image), "{image} is not ours");
        }
    }

    #[test]
    fn another_accounts_namespace_is_not_ours() {
        /*
         * The whole point of `UPSTREAM-2`. `turno` is a user account somebody else owns, so an
         * image under it must not be treated as publishable by us — and must never be fetched.
         */
        assert!(!is_turno_image("ghcr.io/somebody-else/turno-server:v1"));
        assert!(!is_turno_image("ghcr.io/turno-someone/turno-server:v1"));
    }

    #[test]
    fn an_absent_image_of_ours_is_never_fetched() {
        /*
         * `UPSTREAM-2`, the supply chain half. The namespace our images were tagged under,
         * `ghcr.io/turno`, is somebody else's GitHub account: a pull would install whatever they
         * publish tomorrow. Every image of ours that is missing is a refusal with a sentence the
         * person can act on, and a third-party image is unaffected.
         */
        let registry = Registry::compiled();
        for ours in [
            format!("{}turno-server:v1.0.1", registry.prefix()),
            "openbot-server:latest".to_string(),
            "openbot-agent-computer:latest".to_string(),
        ] {
            assert_eq!(
                fetch_decision(&ours, false),
                FetchDecision::Refuse,
                "{ours} must not be fetched"
            );
            // Already there is fine: nothing to do, and no error either.
            assert_eq!(fetch_decision(&ours, true), FetchDecision::Present);
        }
        for theirs in [
            "busybox:1.37",
            "pgvector/pgvector:pg17",
            "ghcr.io/spiffe/spire-agent:1.15.1",
        ] {
            assert_eq!(
                fetch_decision(theirs, false),
                FetchDecision::Fetch,
                "{theirs} comes from its own registry"
            );
        }
    }

    #[test]
    fn an_image_of_ours_pinned_by_digest_is_fetched_and_nothing_else_of_ours_is() {
        let registry = Registry::compiled();
        let digest = "7ef0952591083bc6cbb31c596124737db6ade00b87d6b899593397a14fb04324";
        let pinned = format!("{}turno-server:1.1.0-beta.5@sha256:{digest}", registry.prefix());
        assert_eq!(fetch_decision(&pinned, false), FetchDecision::Fetch);
        assert_eq!(fetch_decision(&pinned, true), FetchDecision::Present);
        for refused in [
            format!("{}turno-server:1.1.0-beta.5", registry.prefix()),
            format!("{}turno-server@sha256:short", registry.prefix()),
            format!("openbot-server@sha256:{digest}"),
        ] {
            assert_ne!(
                fetch_decision(&refused, false),
                FetchDecision::Fetch,
                "{refused} must not be fetched"
            );
        }
    }

    #[test]
    fn the_missing_image_sentence_says_what_to_do() {
        let said = missing_image("ghcr.io/turno/turno-server:v1.0.1");
        assert!(said.contains("não está neste computador"), "{said}");
        assert!(said.contains("Reinstale"), "{said}");
    }
}
