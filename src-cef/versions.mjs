// Which Chromium this edition is made of. Every update of CEF changes these.
/** The CEF that ships, from Nagi's own build of it. */
export const CEF = "158.0.7+g8900448+chromium-158.0.8127.108";
/** The CEF that the Rust binding (`cef` in Cargo.lock) was made from. */
export const BINDING = "158.0.7";
/** The newest interface of both, which must stay the same between them. */
export const INTERFACE = "15800";
