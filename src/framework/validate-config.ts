import Ajv from 'ajv';
import type { AnySchemaObject, ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import addKeywords from 'ajv-keywords';

export function compileConfigValidator(schema: AnySchemaObject): ValidateFunction<unknown> {
  const ajv: Ajv = new Ajv({
    allErrors: true,
    useDefaults: true,
    coerceTypes: false,
    removeAdditional: false,
    ownProperties: true,
    // Conditional subschemas can constrain fields whose types are declared elsewhere.
    strictTypes: false,
    keywords: ['readonly', 'orderable', 'expandable', 'expanded', 'condition', 'placeholder', 'options', 'widget', 'x-inputAttributes'],
  });
  addFormats(ajv);
  addKeywords(ajv, ['uniqueItemProperties']);
  ajv.addFormat('iso-date-time', addFormats.get('iso-date-time'));
  ajv.addFormat('color', true); // Settings UI widget hint.
  if (schema.$async) {
    throw new Error('Platform configuration schemas must be synchronous');
  }
  return ajv.compile<unknown>(schema);
}

export function validateConfigCopy(config: unknown, validate: ValidateFunction<unknown>): unknown {
  const copy: unknown = structuredClone(config);
  return validate(copy) ? copy : undefined;
}
