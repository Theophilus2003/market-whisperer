#!/usr/bin/env node
// start.js — Combined entry point
//
// Runs the agent AND the proxy in the SAME Node process so they share
// in-memory state (logger ring buffer, last cycle, orders).
// Use this for local dev. For production, run them separately and wire
// state via a shared store (Redis, file, etc.) — out of scope for v1.

import './index.js';
import './proxy.js';
