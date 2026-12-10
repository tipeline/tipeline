import os from 'node:os';
import path from 'node:path';
import { beforeEach } from 'vitest';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';

// Tests never read the machine's real organization policy: a policy an administrator (or the
// developer, trying one) put in place would change what every hub, plugin and workflow test
// sees. Each test starts with none; tests about the policy set their own file.
// (Not an environment variable: one would let anyone run Core without the policy.)
beforeEach(() => {
  OrganizationPolicy.useFile(path.join(os.tmpdir(), `tipeline-test-no-policy-${process.pid}.json`));
});
