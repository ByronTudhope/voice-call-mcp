// Render only the installed revision. A saved dashboard draft can never
// create an account or a route. This host tool uses Node's standard library.
import { renderPhones } from '../bridge/src/render-phones.ts';
import { readSystem } from '../bridge/src/system-store.ts';
import type { PhoneSystem } from '../bridge/src/phone-system.ts';

try {
  const [, , dir, out] = process.argv;
  const version = readSystem(dir,process.env.PHONE_SYSTEM_REVISION);
  if (!version) throw new Error('Select an installed phone system before rendering.');
  renderPhones(version.data as PhoneSystem, out, version.revision);
} catch {
  console.error('Cannot render the installed phone settings. Check the revision, account fields and private SQLite file.');
  process.exitCode = 1;
}
