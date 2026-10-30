/**
 * PHASE 8.6.1 (C-1) — WHAT AN OPERATOR MUST SAY, AND WHAT IS REFUSED.
 *
 * The bootstrap is a PRIVILEGED, ONE-TIME act performed by someone with access to
 * the deployment's environment and its database. It is modelled on the same
 * fail-closed contract `prisma/seed.ts` already uses for the E2E harness
 * (`E2E_SEED_OPT_IN` + `E2E_SEED_ALLOWED_HOSTS` + `E2E_SEED_ALLOWED_DBS`),
 * because that contract is the one this repository has already reasoned about:
 * NODE_ENV alone cannot distinguish a live deployment from a dev-shaped one, so
 * the destination identity is checked against an explicit allowlist before the
 * first write. There is no default, guessed, or self-approving fallback.
 *
 * Every refusal below is a THROW (`BootstrapRefusal`), never a warning: an
 * ambiguous installation state is a stop, not a guess.
 */
import * as fs from 'fs';
import {
  BOOTSTRAP_CONFIRM_ENV,
  FORBIDDEN_CREDENTIALS,
  MIN_BOOTSTRAP_CREDENTIAL_LENGTH,
} from './admin-bootstrap.constants';
import { resolveMigrationsDir } from './migration-provisioning';

/** A refusal: the operator must change something before this can succeed. */
export class BootstrapRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapRefusal';
  }
}

/** How the first administrator's credential is established. */
export type CredentialSource =
  /** The operator supplied it (env var). */
  | 'operator_env'
  /** The operator supplied it through a file (preferred: it never enters `docker inspect`). */
  | 'operator_file'
  /**
   * No credential was supplied: the account is created with a random, unusable
   * secret and the operator must run the platform's own password-reset flow. This
   * is the default, and the only mode in which a credential never exists in the
   * environment at all.
   */
  | 'reset_required';

/** A validated, explicit invocation. */
export interface BootstrapConfig {
  tenantCode: string;
  tenantId: string | null;
  email: string;
  firstName: string;
  lastName: string;
  credentialSource: CredentialSource;
  /** `null` exactly when `credentialSource === 'reset_required'`. Never logged, never stored raw. */
  credential: string | null;
  migrationsDir: string;
  targetHost: string;
  targetDatabase: string;
  dryRun: boolean;
}

const SLUG = /^[a-z0-9][a-z0-9._-]{1,63}$/;

const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = String(env[name] ?? '').trim();
  if (!value) {
    throw new BootstrapRefusal(
      `${name} is required and is unset or empty. This mechanism has no default for it: a ` +
        'bootstrap must be told exactly which installation it is acting on.',
    );
  }
  return value;
};

const list = (env: NodeJS.ProcessEnv, name: string): string[] =>
  String(env[name] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * True when the value holds a control character (`< 0x20`, or `DEL`).
 *
 * Checked by code point rather than with a control-character regex: the regex
 * form is `no-control-regex`-offensive for good reason, and the property being
 * asserted here is a plain range check.
 */
const hasControlCharacter = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

/**
 * Reads the credential from an operator-supplied source.
 *
 * BOTH sources at once is a refusal rather than a precedence rule: an operator who
 * set a stale env var and a fresh file must not have the stale one silently win,
 * and one who set two different secrets must not have either chosen for them.
 */
function readCredential(env: NodeJS.ProcessEnv): {
  source: CredentialSource;
  value: string | null;
} {
  const inline = String(env.ADMIN_BOOTSTRAP_PASSWORD ?? '');
  const filePath = String(env.ADMIN_BOOTSTRAP_PASSWORD_FILE ?? '').trim();

  if (inline && filePath) {
    throw new BootstrapRefusal(
      'ADMIN_BOOTSTRAP_PASSWORD and ADMIN_BOOTSTRAP_PASSWORD_FILE are both set. Refusing to ' +
        'guess which one is authoritative — unset one of them.',
    );
  }

  const source: CredentialSource = filePath
    ? 'operator_file'
    : inline
      ? 'operator_env'
      : 'reset_required';
  let value = inline || null;

  if (filePath) {
    if (!fs.existsSync(filePath)) {
      throw new BootstrapRefusal(
        `ADMIN_BOOTSTRAP_PASSWORD_FILE points at "${filePath}", which does not exist or is not ` +
          'readable by this user. Refusing to fall back to a generated credential.',
      );
    }
    // Trailing newlines are an artefact of how secrets are written to files
    // (`echo`, `printf '%s\n'`, most secret stores). Stripping ONLY line
    // terminators leaves a deliberate leading/trailing space in the password.
    //
    // A UTF-8 BOM is the SAME KIND of artefact, and until PHASE 8.7 it was NOT
    // stripped (NR-4 / CG-4.1). This platform hashes this value VERBATIM
    // (`AdminBootstrapService.run` -> `bcrypt.hash`) and login compares the RAW
    // typed password (`auth.service.ts` -> `bcrypt.compare`); neither side
    // normalises. A BOM therefore made an account whose row looked perfect
    // (`emailVerified`, valid 60-char bcrypt, tenant bound, SUPER_ADMIN)
    // permanently unable to log in, with no error anywhere. Windows PowerShell
    // 5.1's `Set-Content -Encoding utf8` emits exactly that BOM, and it is the
    // writer's marker rather than part of any password.
    value = fs
      .readFileSync(filePath, 'utf8')
      .replace(/^\uFEFF/, '')
      .replace(/[\r\n]+$/, '');
    if (value.length === 0) {
      throw new BootstrapRefusal(
        'ADMIN_BOOTSTRAP_PASSWORD_FILE is empty. Refusing to bootstrap an administrator who ' +
          'cannot authenticate.',
      );
    }
    // A file in another encoding (PowerShell's `-Encoding unicode` writes
    // UTF-16LE) decodes into embedded NULs, and an embedded line break means the
    // file held more than one line. Both would be hashed into a credential that
    // nobody can type, so they are REFUSALS: an ambiguous secret file is a stop,
    // not a guess.
    if (hasControlCharacter(value)) {
      throw new BootstrapRefusal(
        'ADMIN_BOOTSTRAP_PASSWORD_FILE contains control characters (a NUL byte, a tab, or an ' +
          'embedded line break), so it is not a UTF-8 secret file holding one plain-text ' +
          'credential. Refusing to hash a password the operator cannot type. The value is not ' +
          'echoed here.',
      );
    }
  }

  if (value !== null) {
    if (value.length < MIN_BOOTSTRAP_CREDENTIAL_LENGTH) {
      throw new BootstrapRefusal(
        `The supplied credential is ${value.length} characters; this mechanism requires at least ` +
          `${MIN_BOOTSTRAP_CREDENTIAL_LENGTH} (it grants full platform ownership, so it holds a ` +
          'higher bar than the public registration contract). The value is not echoed here.',
      );
    }
    if ((FORBIDDEN_CREDENTIALS as readonly string[]).includes(value)) {
      throw new BootstrapRefusal(
        'The supplied credential is the documented DEVELOPMENT seed password. It must never be ' +
          'settable on a real installation. The value is not echoed here.',
      );
    }
  }

  return { source, value };
}

/**
 * Parses and validates one invocation. Every check runs BEFORE any database work
 * and before the first write.
 */
export function loadBootstrapConfig(env: NodeJS.ProcessEnv = process.env): BootstrapConfig {
  if (String(env[BOOTSTRAP_CONFIRM_ENV] ?? '').trim() !== '1') {
    throw new BootstrapRefusal(
      `${BOOTSTRAP_CONFIRM_ENV} is not "1". Creating the first administrator is a deliberate, ` +
        'privileged act and this mechanism refuses to run by accident: set the variable for the ' +
        'single invocation that should perform it.',
    );
  }

  const tenantCode = required(env, 'ADMIN_BOOTSTRAP_TENANT_CODE');
  if (!SLUG.test(tenantCode)) {
    throw new BootstrapRefusal(
      'ADMIN_BOOTSTRAP_TENANT_CODE must be a slug-shaped code (2-64 chars: a-z, 0-9, dot, ' +
        'underscore, hyphen), because it is the deployment-facing identity of the tenant.',
    );
  }

  const email = required(env, 'ADMIN_BOOTSTRAP_EMAIL').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) {
    throw new BootstrapRefusal('ADMIN_BOOTSTRAP_EMAIL is not a usable email address.');
  }

  // The destination identity, parsed from the same variable the application uses.
  const coreUrl = required(env, 'CORE_DATABASE_URL');
  let targetHost = '';
  let targetDatabase = '';
  try {
    const parsed = new URL(coreUrl);
    targetHost = parsed.hostname;
    targetDatabase = (parsed.pathname || '').split('/').filter(Boolean).pop() || '';
  } catch {
    throw new BootstrapRefusal(
      'CORE_DATABASE_URL could not be parsed, so the target database cannot be verified. ' +
        'Refusing to bootstrap against an unidentified installation.',
    );
  }

  const allowedHosts = list(env, 'ADMIN_BOOTSTRAP_ALLOWED_HOSTS');
  const allowedDbs = list(env, 'ADMIN_BOOTSTRAP_ALLOWED_DBS');
  if (allowedHosts.length === 0 || allowedDbs.length === 0) {
    throw new BootstrapRefusal(
      'ADMIN_BOOTSTRAP_ALLOWED_HOSTS and ADMIN_BOOTSTRAP_ALLOWED_DBS must both be set. The ' +
        'bootstrap verifies its destination host AND database against them before the first ' +
        'write, exactly as the E2E seed does, and has no default for either.',
    );
  }
  if (!allowedHosts.includes(targetHost)) {
    throw new BootstrapRefusal(
      `The target host "${targetHost}" is not in ADMIN_BOOTSTRAP_ALLOWED_HOSTS (` +
        `${allowedHosts.join(', ')}). Refusing to bootstrap an unidentified installation.`,
    );
  }
  if (!allowedDbs.includes(targetDatabase)) {
    throw new BootstrapRefusal(
      `The target database "${targetDatabase || '<unparsed>'}" is not in ` +
        `ADMIN_BOOTSTRAP_ALLOWED_DBS (${allowedDbs.join(', ')}). No default or guessed database is used.`,
    );
  }

  const credential = readCredential(env);

  return {
    tenantCode,
    tenantId: String(env.ADMIN_BOOTSTRAP_TENANT_ID ?? '').trim() || null,
    email,
    firstName: String(env.ADMIN_BOOTSTRAP_FIRST_NAME ?? '').trim() || 'Super',
    lastName: String(env.ADMIN_BOOTSTRAP_LAST_NAME ?? '').trim() || 'Admin',
    credentialSource: credential.source,
    credential: credential.value,
    migrationsDir: resolveMigrationsDir(env),
    targetHost,
    targetDatabase,
    dryRun: String(env.ADMIN_BOOTSTRAP_DRY_RUN ?? '').trim() === '1',
  };
}
