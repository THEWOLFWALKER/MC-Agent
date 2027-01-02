import { types } from 'node:util';

// Local mirror entries, not a protocol baseline. An empty dictionary cannot
// establish absence or removal. Never inspect the contents of an effect.
export function mirrorEffectCount(entity: object): number | undefined {
  try {
    if (types.isProxy(entity)) return;
    const entries: unknown = Object.getOwnPropertyDescriptor(entity, 'effects')?.value;
    if (!entries || typeof entries !== 'object' || types.isProxy(entries) || Array.isArray(entries)) return;
    const prototype = Object.getPrototypeOf(entries);
    if (prototype !== null && prototype !== Object.prototype) return;
    const keys = Reflect.ownKeys(entries);
    if (!keys.length || keys.length > 64) return;
    for (const key of keys) {
      if (typeof key !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(key)) return;
      const entry = Object.getOwnPropertyDescriptor(entries, key);
      if (!entry?.enumerable || !entry.value || typeof entry.value !== 'object' ||
          types.isProxy(entry.value) || Array.isArray(entry.value)) return;
    }
    return keys.length;
  } catch { return; }
}
