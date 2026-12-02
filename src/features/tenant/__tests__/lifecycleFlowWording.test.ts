/**
 * The release gate's lifecycle-03a flow checks the message a tenant sees when
 * applying again for a property with an open application. CT7-076 changed that
 * message and its buttons, the flow still expected the old ones, and the gate
 * for build 16 failed on the test, not the app. This ties the two together so
 * a wording change fails here, on the PR, instead of at the build gate.
 */
import fs from 'fs';
import path from 'path';
import { DUPLICATE_APPLICATION_MESSAGE } from '../utils/openApplication';

const flow = fs.readFileSync(
  path.join(process.cwd(), '.maestro/flows/lifecycle-03a-application-submit.yaml'),
  'utf8'
);
const screen = fs.readFileSync(
  path.join(process.cwd(), 'src/features/tenant/screens/TenantPropertyDetailScreen.tsx'),
  'utf8'
);

describe('lifecycle-03a matches the app (CT7-076 wording)', () => {
  it('asserts a sentence of the message the app shows', () => {
    const asserted = flow.match(/assertVisible: "\.\*(.+?)\.\*"\n- tapOn: "\(\?i\)not now"/);
    expect(asserted).not.toBeNull();
    expect(DUPLICATE_APPLICATION_MESSAGE).toContain(asserted![1]);
  });

  it('taps a button the alert really has', () => {
    expect(screen).toMatch(/text: 'Not now'/);
  });
});
