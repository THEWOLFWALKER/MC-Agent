import { describe, expect, it } from 'vitest';
import { AuthCoordinator } from '../../src/autonomous/session.js';
import { redact } from '../../src/diagnostics/redaction.js';
import { createLoginCoordinator, loginStatus, observeLoginPrompt, revokeLogin } from '../../src/auth/login.js';

describe('offline auth secret boundary', () => {
  it('exposes only secretRef and revocation never the secret', () => {
    const c = createLoginCoordinator([{ id:'pw', promptPattern:/password/i, response:'secretRef', allowed:true }]);
    const d = observeLoginPrompt(c, 'Password:', { ref:'secret://mc', configured:true });
    expect(d).toMatchObject({ status:'ready', secretRef:'secret://mc' });
    expect(redact({ password:'super-secret', d })).toMatchObject({ password:'[REDACTED]', d: { status:'ready', templateId:'pw' } });
    expect(JSON.stringify(redact({ password:'super-secret', d }))).not.toContain('super-secret');
    expect(revokeLogin(loginStatus('microsoft', { ref:'secret://mc', configured:true })).state).toBe('revoked');
  });
});
