export interface AccessoryConfig {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

export interface SwitchContext<Config extends AccessoryConfig> {
  readonly config: Readonly<Config>;
}

export interface Switch<Config extends AccessoryConfig> {
  readonly type: 'switch';
  // Function properties keep implementation parameters contravariant.
  setup: (context: SwitchContext<Config>) => void | Promise<void>;
  getOn(): Promise<boolean>;
  setOn: (value: boolean) => Promise<void>;
}

export type SwitchConstructor<Config extends AccessoryConfig> = new () => Switch<Config>;

export function isSwitch(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return 'type' in value && value.type === 'switch'
    && 'setup' in value && typeof value.setup === 'function'
    && 'getOn' in value && typeof value.getOn === 'function'
    && 'setOn' in value && typeof value.setOn === 'function';
}
