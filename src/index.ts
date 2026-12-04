import { createPlugin } from './creator/config.generated.js';
import type { Switch, SwitchContext } from './creator/config.generated.js';

class MySwitch implements Switch {
  public readonly type = 'switch';
  #on: boolean = false;

  public setup(_context: SwitchContext): void {}

  public async getOn(): Promise<boolean> {
    return this.#on;
  }

  public async setOn(value: boolean): Promise<void> {
    this.#on = value;
  }
}

export = createPlugin({ moduleLocation: __filename, accessories: { mySwitch: MySwitch } });
