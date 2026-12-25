//! `claudio-mesh`: a person's devices, their enrolment, their presence and their profile, over iroh.
//!
//! The daemon is a child of Claudio's core and talks to it only through JSON-RPC 2.0 on a Unix
//! socket ([`rpc`]). See `docs/mesh-daemon.md` for the protocol and the decisions.

pub mod capacity;
pub mod daemon;
pub mod devlist;
pub mod enrol;
pub mod forward;
pub mod keys;
pub mod mine;
pub mod panic_line;
pub mod personkey;
pub mod profile;
pub mod project;
pub mod recovery;
pub mod relay;
pub mod rpc;
pub mod signing;
pub mod state;
pub mod wire;
pub mod writer;
