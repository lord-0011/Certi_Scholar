import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtractionProfileModel } from '../src/models/document.js';
import { EXTRACTION_PROFILES, upgradeSeedProfiles } from '../src/seedData.js';
import { startHarness, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.stop());

const active = (format: string) => ExtractionProfileModel.findOne({ documentType: 'marksheet', format, active: true }).lean();

describe('seed profile upgrades on an existing install', () => {
  it('replaces an older seeded layout with the newer seed version, keeping the old one', async () => {
    const seed = EXTRACTION_PROFILES.find((p) => p.format === 'state-board')!;
    // An install that still has the first state-board layout (as seeded before this change).
    await ExtractionProfileModel.deleteMany({ documentType: 'marksheet', format: 'state-board' });
    await ExtractionProfileModel.create({ ...seed, version: 1, seedVersion: undefined, fallback: undefined, fields: seed.fields.slice(0, 2), active: true });

    await upgradeSeedProfiles();
    const live = await active('state-board');
    expect(live).toMatchObject({ version: 2, seedVersion: seed.version, fallback: true });
    expect(live!.fields.length).toBe(seed.fields.length);
    expect(await ExtractionProfileModel.countDocuments({ documentType: 'marksheet', format: 'state-board' })).toBe(2);

    await upgradeSeedProfiles(); // running again changes nothing
    expect(await ExtractionProfileModel.countDocuments({ documentType: 'marksheet', format: 'state-board' })).toBe(2);
  });

  it('never replaces a layout an administrator published', async () => {
    const seed = EXTRACTION_PROFILES.find((p) => p.format === 'state-board')!;
    await ExtractionProfileModel.deleteMany({ documentType: 'marksheet', format: 'state-board' });
    await ExtractionProfileModel.create({ ...seed, version: 3, seedVersion: undefined, fields: seed.fields.slice(0, 1), active: true, createdBy: new Types.ObjectId() });
    await upgradeSeedProfiles();
    const live = await active('state-board');
    expect(live).toMatchObject({ version: 3 });
    expect(live!.fields).toHaveLength(1);
  });
});
