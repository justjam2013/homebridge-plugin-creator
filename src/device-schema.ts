import { deviceIdentityProperties } from 'homebridge-plugin-framework';

export interface DeviceField {
  readonly name: string;
  readonly type: 'string' | 'boolean' | 'integer' | 'number';
  readonly description?: string;
  readonly required?: boolean;
  readonly default?: string | boolean | number;
  // Length bounds for strings, value bounds for numbers.
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface DeviceConfiguration {
  readonly mode: 'single' | 'multiple';
  readonly fields: readonly DeviceField[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function renderDeviceSchema(configuration: unknown): {
  deviceConfiguration: DeviceConfiguration['mode'];
  properties: Record<string, unknown>;
  required?: string[];
} {
  if (!isRecord(configuration) || Object.keys(configuration).some(key => key !== 'mode' && key !== 'fields')
    || (configuration.mode !== 'single' && configuration.mode !== 'multiple')
    || !Array.isArray(configuration.fields) || configuration.fields.length > 50) {
    throw new Error('Choose single or multiple devices and define up to 50 fields');
  }

  const properties: Record<string, unknown> = { ...deviceIdentityProperties };
  const required = Object.keys(deviceIdentityProperties);
  for (const field of configuration.fields as readonly unknown[]) {
    if (!isRecord(field) || Object.keys(field).some(key =>
      !['name', 'type', 'description', 'required', 'default', 'minimum', 'maximum'].includes(key))) {
      throw new Error('Invalid device field definition');
    }
    const { name, type, description, required: isRequired, minimum, maximum } = field;
    if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name)
      || Object.hasOwn(properties, name) || Object.hasOwn(Object.prototype, name)) {
      throw new Error('Device field names must be unique, start with a letter and use up to 64 letters, digits or underscores');
    }
    if (type !== 'string' && type !== 'boolean' && type !== 'number' && type !== 'integer') {
      throw new Error(`Unsupported type for ${name}`);
    }
    if ((description !== undefined && (typeof description !== 'string' || description.length > 500))
      || (isRequired !== undefined && typeof isRequired !== 'boolean')) {
      throw new Error(`Invalid description or required flag for ${name}`);
    }

    function bound(value: unknown): number | undefined {
      if (value === undefined) return undefined;
      if (typeof value !== 'number' || !Number.isFinite(value) || type === 'boolean'
        || ((type === 'string' || type === 'integer') && !Number.isSafeInteger(value))
        || (type === 'string' && value < 0)) {
        throw new Error(`Invalid bounds for ${name}`);
      }
      return value;
    }
    const min = bound(minimum);
    const max = bound(maximum);
    if (min !== undefined && max !== undefined && min > max) {
      throw new Error(`Minimum must be at most the maximum for ${name}`);
    }
    const property: Record<string, unknown> = { type };
    if (description !== undefined) property.description = description;
    if (min !== undefined) property[type === 'string' ? 'minLength' : 'minimum'] = min;
    if (max !== undefined) property[type === 'string' ? 'maxLength' : 'maximum'] = max;
    if (Object.hasOwn(field, 'default')) {
      const value = field.default;
      const matches = type === 'integer' ? typeof value === 'number' && Number.isSafeInteger(value)
        : typeof value === type && (typeof value !== 'number' || Number.isFinite(value));
      const measure = typeof value === 'string' ? [...value].length : typeof value === 'number' ? value : undefined;
      if (!matches || (measure !== undefined && ((min !== undefined && measure < min)
        || (max !== undefined && measure > max)))) {
        throw new Error(`Default for ${name} must match the field type and bounds`);
      }
      property.default = value;
    }
    if (isRequired) required.push(name);
    properties[name] = property;
  }

  const item = { type: 'object', additionalProperties: false, properties, required };
  return configuration.mode === 'single'
    ? { deviceConfiguration: 'single', properties: { device: item }, required: ['device'] }
    : { deviceConfiguration: 'multiple', properties: { accessories: { type: 'array', items: item } } };
}
