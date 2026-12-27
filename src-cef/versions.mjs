// Which Chromium this edition is made of. Every update of CEF changes these.
/** The CEF that ships, from Nagi's own build of it. */
export const CEF = "156.0.35+gee5e2fa+chromium-156.0.8078.149";
/** The CEF that the Rust binding (`cef` in Cargo.lock) was made from. */
export const BINDING = "156.0.30";
/** The newest interface of both, which must stay the same between them. */
export const INTERFACE = "15600";
