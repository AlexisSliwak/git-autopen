mod support;

// One test binary keeps all real Git/GnuPG scenarios serial when requested.
#[path = "integration/configuration.rs"]
mod configuration;
#[path = "integration/history.rs"]
mod history;
#[path = "integration/safety.rs"]
mod safety;
#[path = "integration/signing.rs"]
mod signing;

#[path = "integration/desktop.rs"]
mod desktop;
