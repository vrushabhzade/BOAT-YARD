import { setOverflowChecks } from '../src/shared/sim/fixed';

// Test builds assert that fixed-point products stay within 2^53.
setOverflowChecks(true);
