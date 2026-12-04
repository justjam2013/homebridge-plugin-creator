import { createAccessory } from './creator/config.generated.js';
import type { SwitchHandlers, SwitchService } from 'homebridge-plugin-framework';
import type { AccessoryContext, AccessoryLifecycle } from './creator/config.generated.js';

class MySwitch implements AccessoryLifecycle, SwitchService {
  #on: boolean = false;

  public setup(_context: AccessoryContext): void {}

  public readonly switch: SwitchHandlers = {
    getOn: async (): Promise<boolean> => this.#on,
    setOn: async (value: boolean): Promise<void> => {
      this.#on = value;
    },
  };
}

export = createAccessory({ implementation: MySwitch, services: [{ switch: [] }] });
