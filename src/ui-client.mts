import type { IHomebridgePluginUi } from '@homebridge/plugin-ui-utils/ui.interface';
import type { DeviceField } from './device-schema.js';
import type { ArchiveResponse, CreateArchiveRequest, CreatorCatalog } from './ui-contract.js';

declare const homebridge: IHomebridgePluginUi;

interface ServiceSelection {
  key: string;
  subtype?: string;
  optional: Set<string>;
}

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function label(text: string, input: HTMLElement): HTMLLabelElement {
  const wrapper = document.createElement('label');
  wrapper.append(text, input);
  return wrapper;
}

function button(text: string, click: () => void): HTMLButtonElement {
  const result = document.createElement('button');
  result.type = 'button';
  result.textContent = text;
  result.addEventListener('click', click);
  return result;
}

function checkbox(text: string, checked = false): { input: HTMLInputElement; wrapper: HTMLLabelElement } {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  const wrapper = label('', input);
  wrapper.className = 'check';
  wrapper.append(text);
  return { input, wrapper };
}

function addOptions(select: HTMLSelectElement, choices: readonly [string, string][]): void {
  select.replaceChildren(...choices.map(([key, text]) => new Option(text, key)));
}

function box(text: string): HTMLFieldSetElement {
  const result = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = text;
  result.append(legend);
  return result;
}

function textInput(maxLength: number): HTMLInputElement {
  const input = document.createElement('input');
  input.maxLength = maxLength;
  return input;
}

function display(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/^./u, first => first.toUpperCase());
}

const form = element<HTMLFormElement>('creator');
const serviceRows = element('services');
const companionSection = element('companion-services');
const companionChoices = element('companion-choices');
const companionRows = element('companion-rows');
const additionalRows = element('additional-rows');
const addService = element<HTMLSelectElement>('add-service');
const addServiceButton = element<HTMLButtonElement>('add-service-button');
const addField = element<HTMLButtonElement>('add-field');
const download = element<HTMLButtonElement>('download');
const status = element('status');
const fieldReaders = new Map<HTMLFieldSetElement, () => DeviceField>();
let catalog: CreatorCatalog;
const services: ServiceSelection[] = [];

function announce(message: string, error = false): void {
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

function selection(key: string): ServiceSelection {
  return { key, subtype: Object.keys(catalog[key].subtypes ?? {})[0], optional: new Set() };
}

function companionParent(key: string): number {
  return services.findIndex(service => catalog[service.key].companions.includes(key));
}

function wouldLinkRepeatedServices(key: string, selected: readonly ServiceSelection[]): boolean {
  return catalog[key].companions.some(companion =>
    selected.filter(service => service.key === companion).length > 1);
}

function renderServices(): void {
  serviceRows.replaceChildren();
  companionRows.replaceChildren();
  additionalRows.replaceChildren();
  for (const [index, service] of services.entries()) {
    const spec = catalog[service.key];
    const parent = companionParent(service.key);
    const group = box(index === 0 ? 'Primary service' : `Service ${index + 1} · ${spec.label}`);
    if (index === 0) {
      const primary = document.createElement('select');
      addOptions(primary, Object.entries(catalog)
        .filter(([key]) => services.slice(1).every(extra => !catalog[extra.key].companions.includes(key))
          && !catalog[key].companions.includes(key)
          && !wouldLinkRepeatedServices(key, services.slice(1)))
        .map(([key, entry]) => [key, entry.label]));
      primary.value = service.key;
      primary.addEventListener('change', () => {
        services[0] = selection(primary.value);
        renderServices();
        serviceRows.querySelector('select')?.focus();
      });
      group.append(label('Service type', primary));
    }

    const required = document.createElement('p');
    const refreshRequired = (): void => {
      const extra = service.subtype === undefined ? [] : spec.subtypes?.[service.subtype] ?? [];
      required.textContent = `Required: ${[...spec.required, ...extra].map(display).join(', ')}`;
    };
    if (spec.subtypes) {
      const subtype = document.createElement('select');
      addOptions(subtype, Object.keys(spec.subtypes).map(key => [key, display(key)]));
      subtype.value = service.subtype ?? '';
      subtype.addEventListener('change', () => {
        service.subtype = subtype.value;
        refreshRequired();
      });
      group.append(label('Subtype', subtype));
    }
    refreshRequired();
    group.append(required);

    if (spec.optional.length) {
      const options = box('Optional characteristics');
      for (const key of spec.optional) {
        const { input, wrapper } = checkbox(display(key), service.optional.has(key));
        input.addEventListener('change', () => {
          if (input.checked) service.optional.add(key);
          else service.optional.delete(key);
        });
        options.append(wrapper);
      }
      group.append(options);
    }
    if (index > 0) {
      const relationship = document.createElement('p');
      relationship.textContent = parent < 0 ? 'Independent service'
        : `Companion to ${parent === 0 ? 'primary ' : `service ${parent + 1} · `}${catalog[services[parent].key].label}`;
      group.append(relationship, button('Remove service', () => {
        services.splice(index, 1);
        renderServices();
        if (parent < 0) addService.focus();
        else companionChoices.querySelector<HTMLButtonElement>(`[data-service="${CSS.escape(service.key)}"]`)?.focus();
      }));
    }
    const rows = index === 0 ? serviceRows : (parent < 0 ? additionalRows : companionRows);
    rows.append(group);
  }

  const atLimit = services.length >= 50;
  const eligible = Object.entries(catalog).filter(([key, entry]) =>
    !entry.companions.includes(services[0].key) && !wouldLinkRepeatedServices(key, services));
  const companions = eligible.filter(([key]) => companionParent(key) >= 0);
  companionSection.hidden = companions.length === 0 && !companionRows.childElementCount;
  companionChoices.replaceChildren(...companions.map(([key, entry]) => {
    const add = button(`Add ${entry.label}`, () => {
      services.push(selection(key));
      renderServices();
      companionRows.lastElementChild?.querySelector('button')?.focus();
    });
    add.dataset.service = key;
    add.disabled = atLimit || services.some(service => service.key === key);
    return add;
  }));

  const previous = addService.value;
  const independent = eligible.filter(([key]) => companionParent(key) < 0);
  addOptions(addService, independent.map(([key, entry]) => [key, entry.label]));
  if (independent.some(([key]) => key === previous)) addService.value = previous;
  addService.disabled = addServiceButton.disabled = atLimit || !independent.length;
}

function addDeviceField(): void {
  const group = box('Device field');
  const fields = document.createElement('div');
  fields.className = 'fields';
  const name = textInput(64);
  name.required = true;
  name.pattern = '[A-Za-z][A-Za-z0-9_]*';
  const type = document.createElement('select');
  addOptions(type, [['string', 'Text'], ['integer', 'Whole number'], ['number', 'Number'], ['boolean', 'Yes / No']]);
  const description = textInput(500);
  const defaultValue = textInput(500);
  const booleanDefault = document.createElement('select');
  addOptions(booleanDefault, [['', 'No default'], ['true', 'Yes'], ['false', 'No']]);
  const hasDefault = checkbox('Set a default');
  const required = checkbox('Required');
  const minimum = document.createElement('input');
  const maximum = document.createElement('input');
  minimum.type = maximum.type = 'number';
  const defaultLabel = label('Default value', defaultValue);
  const booleanLabel = label('Default value', booleanDefault);
  const minLabel = label('', minimum);
  const maxLabel = label('', maximum);

  function syncType(): void {
    const isText = type.value === 'string';
    const isBoolean = type.value === 'boolean';
    defaultValue.type = isText ? 'text' : 'number';
    defaultValue.step = minimum.step = maximum.step = type.value === 'number' ? 'any' : '1';
    minimum.min = maximum.min = isText ? '0' : '';
    minLabel.firstChild!.textContent = isText ? 'Minimum length' : 'Minimum value';
    maxLabel.firstChild!.textContent = isText ? 'Maximum length' : 'Maximum value';
    booleanLabel.hidden = !isBoolean;
    hasDefault.wrapper.hidden = isBoolean;
    defaultLabel.hidden = defaultValue.disabled = isBoolean || !hasDefault.input.checked;
    defaultValue.required = !isText;
    minLabel.hidden = maxLabel.hidden = minimum.disabled = maximum.disabled = isBoolean;
  }

  type.addEventListener('change', () => {
    minimum.value = maximum.value = defaultValue.value = booleanDefault.value = '';
    hasDefault.input.checked = false;
    syncType();
  });
  hasDefault.input.addEventListener('change', syncType);
  fields.append(label('Field name', name), label('Type', type), label('Description', description),
    required.wrapper, hasDefault.wrapper, defaultLabel, booleanLabel, minLabel, maxLabel);
  group.append(fields, button('Remove field', () => {
    fieldReaders.delete(group);
    group.remove();
    addField.disabled = false;
    addField.focus();
  }));
  fieldReaders.set(group, (): DeviceField => {
    const valueType = type.value as DeviceField['type'];
    const value = valueType === 'boolean'
      ? (booleanDefault.value === '' ? undefined : booleanDefault.value === 'true')
      : (hasDefault.input.checked ? (valueType === 'string' ? defaultValue.value : defaultValue.valueAsNumber) : undefined);
    return {
      name: name.value,
      type: valueType,
      description: description.value.trim() || undefined,
      required: required.input.checked,
      ...(value !== undefined && { default: value }),
      minimum: minimum.disabled || minimum.value === '' ? undefined : minimum.valueAsNumber,
      maximum: maximum.disabled || maximum.value === '' ? undefined : maximum.valueAsNumber,
    };
  });
  element('device-fields').append(group);
  addField.disabled = fieldReaders.size >= 50;
  syncType();
  name.focus();
}

function saveArchive(archive: ArchiveResponse): void {
  const bytes = Uint8Array.from(atob(archive.base64), character => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = archive.filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return 'The Homebridge UI request failed. Close and reopen settings to try again.';
}

form.addEventListener('invalid', event => {
  if (event.target instanceof HTMLElement) {
    const section = event.target.closest('details');
    if (section) section.open = true;
  }
}, true);

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (download.disabled) return;
  download.disabled = true;
  announce('Creating ZIP…');
  const request: CreateArchiveRequest = {
    packageName: element<HTMLInputElement>('package-name').value,
    displayName: element<HTMLInputElement>('display-name').value,
    platformAlias: element<HTMLInputElement>('platform-alias').value,
    services: services.map(({ key, subtype, optional }) => ({
      [key]: subtype === undefined ? [...optional] : { [subtype]: [...optional] },
    })),
    devices: {
      mode: element<HTMLSelectElement>('device-mode').value === 'single' ? 'single' : 'multiple',
      fields: [...fieldReaders.values()].map(read => read()),
    },
  };
  try {
    const archive: ArchiveResponse = await homebridge.request('/create', request);
    saveArchive(archive);
    announce(`Download started for ${archive.filename}.`);
  } catch (error: unknown) {
    announce(errorMessage(error), true);
  } finally {
    download.disabled = false;
  }
});

addField.addEventListener('click', addDeviceField);
addServiceButton.addEventListener('click', () => {
  services.push(selection(addService.value));
  renderServices();
});

async function loadCatalog(): Promise<void> {
  try {
    homebridge.disableSaveButton();
    catalog = await homebridge.request('/catalog');
    services.push(selection(Object.keys(catalog)[0]));
    renderServices();
    download.disabled = false;
    announce('');
  } catch (error: unknown) {
    announce(errorMessage(error), true);
  }
}

void loadCatalog();
