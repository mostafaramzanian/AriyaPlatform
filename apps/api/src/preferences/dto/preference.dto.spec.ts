import 'reflect-metadata';
import { validate } from 'class-validator';
import { UpdatePreferenceDto } from './preference.dto';

/**
 * Validation coverage for `windowsNotificationBatchSize` — the ONLY desktop
 * notification preference (items per Windows popup, 1–5).
 *
 * Validated with the same `class-validator` decorators the global ValidationPipe
 * runs, so a value the DTO would reject here is a value the route rejects too.
 * The upper bound of the CHECK (`UserPreference_windowsNotificationBatchSize_range`)
 * mirrors exactly what `@Min(1) @Max(5)` accepts.
 */

async function errorsFor(patch: Partial<UpdatePreferenceDto>): Promise<string[]> {
  const dto = Object.assign(new UpdatePreferenceDto(), patch);
  const errors = await validate(dto);
  return errors.flatMap((e) => Object.keys(e.constraints ?? {}));
}

describe('UpdatePreferenceDto.windowsNotificationBatchSize', () => {
  it.each([1, 2, 3, 4, 5])('accepts the allowed value %d', async (value) => {
    expect(await errorsFor({ windowsNotificationBatchSize: value })).toEqual([]);
  });

  it.each([0, 6, 10, -1])('rejects the out-of-range value %d', async (value) => {
    const errors = await errorsFor({ windowsNotificationBatchSize: value });
    expect(errors.length).toBeGreaterThan(0);
  });

  it.each([1.5, 2.0001])('rejects the non-integer value %d', async (value) => {
    const errors = await errorsFor({ windowsNotificationBatchSize: value });
    expect(errors).toContain('isInt');
  });

  it('rejects a non-numeric value', async () => {
    const errors = await errorsFor({ windowsNotificationBatchSize: 'three' as never });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('accepts an omitted field — PATCH semantics', async () => {
    expect(await errorsFor({})).toEqual([]);
  });
});
