/**
 * FIREBRAND Stage 7 — Strict UCI Option Validation & Persistence Helpers.
 *
 * Works exclusively against real `UciOptionDefinition` metadata parsed by
 * `src/chess/arena/uci/uciProtocol.ts` during an actual engine handshake.
 *
 * Never accepts unsupported/unknown options, never silently coerces out-of-range
 * numeric values, and never stores button actions as persistent values.
 */

import type {UciOptionDefinition} from '../arena/uci/uciProtocol';
import type {UciOptionValue} from './engineManagerTypes';

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MAX_STRING_OPTION_LEN = 512;

export function findUciOption(
  options: readonly UciOptionDefinition[],
  optionName: string,
): UciOptionDefinition | undefined {
  const target = optionName.trim().toLowerCase();
  return options.find((opt) => opt.name.trim().toLowerCase() === target);
}

export function validateUciOptionValue(
  option: UciOptionDefinition,
  rawValue: unknown,
): {ok: true; value: UciOptionValue} | {ok: false; error: string} {
  switch (option.type) {
    case 'button': {
      return {
        ok: false,
        error: `Option "${option.name}" is a button action and cannot be persisted as a setting.`,
      };
    }

    case 'check': {
      if (typeof rawValue === 'boolean') {
        return {ok: true, value: rawValue};
      }
      if (typeof rawValue === 'string') {
        const lower = rawValue.trim().toLowerCase();
        if (lower === 'true') return {ok: true, value: true};
        if (lower === 'false') return {ok: true, value: false};
      }
      return {
        ok: false,
        error: `Option "${option.name}" expects a boolean (true or false).`,
      };
    }

    case 'spin': {
      const parsed =
        typeof rawValue === 'number'
          ? rawValue
          : typeof rawValue === 'string' && rawValue.trim().length > 0
            ? Number(rawValue)
            : Number.NaN;
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
        return {
          ok: false,
          error: `Option "${option.name}" requires a whole integer value.`,
        };
      }
      if (option.min !== undefined && parsed < option.min) {
        return {
          ok: false,
          error: `Option "${option.name}" value ${parsed} is below minimum ${option.min}.`,
        };
      }
      if (option.max !== undefined && parsed > option.max) {
        return {
          ok: false,
          error: `Option "${option.name}" value ${parsed} exceeds maximum ${option.max}.`,
        };
      }
      return {ok: true, value: parsed};
    }

    case 'combo': {
      if (typeof rawValue !== 'string') {
        return {
          ok: false,
          error: `Option "${option.name}" expects one of the declared text choices.`,
        };
      }
      const trimmed = rawValue.trim();
      const allowed = option.vars ?? [];
      if (allowed.length === 0) {
        return {
          ok: false,
          error: `Option "${option.name}" does not declare any selectable values.`,
        };
      }
      const exact = allowed.find((v) => v === trimmed);
      if (!exact) {
        return {
          ok: false,
          error: `Option "${option.name}" value "${trimmed}" is invalid. Allowed: ${allowed.join(', ')}.`,
        };
      }
      return {ok: true, value: exact};
    }

    case 'string': {
      if (typeof rawValue !== 'string') {
        return {
          ok: false,
          error: `Option "${option.name}" expects a text value.`,
        };
      }
      if (CONTROL_CHAR_RE.test(rawValue)) {
        return {
          ok: false,
          error: `Option "${option.name}" cannot contain newline or control characters.`,
        };
      }
      if (rawValue.length > MAX_STRING_OPTION_LEN) {
        return {
          ok: false,
          error: `Option "${option.name}" exceeds maximum length of ${MAX_STRING_OPTION_LEN} characters.`,
        };
      }
      return {ok: true, value: rawValue};
    }
  }
}

export function validatePersistedOptionMap(
  declaredOptions: readonly UciOptionDefinition[],
  savedValues: Readonly<Record<string, unknown>>,
): {
  validOptions: Record<string, UciOptionValue>;
  rejected: Array<{name: string; reason: string}>;
} {
  const validOptions: Record<string, UciOptionValue> = {};
  const rejected: Array<{name: string; reason: string}> = [];

  for (const [name, rawValue] of Object.entries(savedValues)) {
    const def = findUciOption(declaredOptions, name);
    if (!def) {
      rejected.push({
        name,
        reason: `Option "${name}" is not declared by this engine.`,
      });
      continue;
    }
    const checked = validateUciOptionValue(def, rawValue);
    if (!checked.ok) {
      rejected.push({name: def.name, reason: checked.error});
      continue;
    }
    validOptions[def.name] = checked.value;
  }

  return {validOptions, rejected};
}

export function getEffectiveOptionValue(
  option: UciOptionDefinition,
  savedValues: Readonly<Record<string, UciOptionValue>>,
): UciOptionValue | undefined {
  if (Object.prototype.hasOwnProperty.call(savedValues, option.name)) {
    return savedValues[option.name];
  }
  return option.defaultValue;
}
