import { useRef, useSyncExternalStore } from "react";

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  subscribe(fn: () => void): () => void;
}

/** Tiny immutable store. `set` shallow-merges. Use `useStore(store)` in components. */
export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...p };
      subs.forEach((f) => f());
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get);
}

const shallowEq = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
};

/** Subscribe to a slice of a store: the component re-renders only when `sel(state)` changes (shallow compare), so a
 *  high-frequency field (e.g. the editor caret) does not re-render everything that reads the same store. */
export function useStoreSel<T extends object, R>(store: Store<T>, sel: (s: T) => R): R {
  const last = useRef<{ r: R } | null>(null);
  const get = () => {
    const r = sel(store.get());
    if (last.current && shallowEq(last.current.r, r)) return last.current.r;
    last.current = { r };
    return r;
  };
  return useSyncExternalStore(store.subscribe, get);
}

/** Subscribe-able list used by registries. */
export function createRegistry<T extends { id: string }>() {
  let items: T[] = [];
  const subs = new Set<() => void>();
  const notify = () => subs.forEach((f) => f());
  return {
    register(item: T) {
      const i = items.findIndex((x) => x.id === item.id);
      items = i >= 0 ? items.map((x, j) => (j === i ? item : x)) : [...items, item];
      notify();
    },
    unregister(id: string) {
      items = items.filter((x) => x.id !== id);
      notify();
    },
    list: () => items,
    get: (id: string) => items.find((x) => x.id === id),
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
export function useRegistry<T extends { id: string }>(r: ReturnType<typeof createRegistry<T>>): T[] {
  return useSyncExternalStore(r.subscribe, r.list);
}
