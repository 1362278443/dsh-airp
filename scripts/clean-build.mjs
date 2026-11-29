import { rmSync } from 'node:fs';

// Generated bundles and declarations must not retain removed internal interfaces.
rmSync(new URL('../lib/', import.meta.url), { recursive: true, force: true });
