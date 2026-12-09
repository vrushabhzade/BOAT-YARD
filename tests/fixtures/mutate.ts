// Test helper: returns a deep copy of `value` with one field changed, so tests
// can build invalid JSON without type casts.

export const REMOVE = Symbol('remove');

export function withChange(
  value: unknown,
  path: ReadonlyArray<string | number>,
  next: unknown,
): unknown {
  const copy: unknown = structuredClone(value);
  let target: unknown = copy;
  for (const key of path.slice(0, -1)) {
    if (typeof target !== 'object' || target === null) {
      throw new Error(`path ${path.join('.')} does not exist`);
    }
    target = Reflect.get(target, key);
  }
  const last = path[path.length - 1];
  if (typeof target !== 'object' || target === null || last === undefined) {
    throw new Error(`path ${path.join('.')} does not exist`);
  }
  if (next === REMOVE) {
    Reflect.deleteProperty(target, last);
  } else {
    Reflect.set(target, last, next);
  }
  return copy;
}
