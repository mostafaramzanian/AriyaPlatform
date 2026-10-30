import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListItemsQueryDto } from './item.dto';

/**
 * W1-AUDIT: `?activeOnly=` arrives as TEXT. The old `@Type(() => Boolean)`
 * ran `Boolean('false')` → `true`, making an explicit "show me inactive rows
 * too" silently impossible. `toOptionalBoolean` must parse the documented
 * strings, leave the default in place when omitted, and let class-validator
 * reject anything else with a 400.
 */
describe('ListItemsQueryDto — activeOnly parsing', () => {
  function instantiate(plain: Record<string, unknown>) {
    return plainToInstance(ListItemsQueryDto, plain);
  }

  it('parses "true" to boolean true', () => {
    expect(instantiate({ activeOnly: 'true' }).activeOnly).toBe(true);
  });

  it('parses "false" to boolean false — the case the old coercion broke', () => {
    expect(instantiate({ activeOnly: 'false' }).activeOnly).toBe(false);
  });

  it('accepts the "0"/"1" spellings', () => {
    expect(instantiate({ activeOnly: '0' }).activeOnly).toBe(false);
    expect(instantiate({ activeOnly: '1' }).activeOnly).toBe(true);
  });

  it('keeps the default when the parameter is omitted or empty', () => {
    expect(instantiate({}).activeOnly).toBe(true);
    // '' lands as undefined — the service's `activeOnly !== false` still defaults to true.
    expect(instantiate({ activeOnly: '' }).activeOnly).toBeUndefined();
  });

  it('passes real booleans through untouched', () => {
    expect(instantiate({ activeOnly: true }).activeOnly).toBe(true);
    expect(instantiate({ activeOnly: false }).activeOnly).toBe(false);
  });

  it('rejects garbage instead of coercing it', () => {
    const dto = instantiate({ activeOnly: 'yes-please' });
    expect(validateSync(dto).length).toBeGreaterThan(0);
  });

  it('lets status=INACTIVE reach the service layer untouched', () => {
    const dto = instantiate({ status: 'INACTIVE', activeOnly: 'true' });
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.status).toBe('INACTIVE');
    expect(dto.activeOnly).toBe(true);
  });
});
