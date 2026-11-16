import { useSyncExternalStore } from "react";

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

/**
 * Subscribe to a slice: the component re-renders only when `sel(state)` changes (Object.is). The selector must return a value
 * that is stable while unchanged (a primitive, or an object that the store keeps by reference), never a fresh object/array.
 */
export function useStoreSel<T extends object, R>(store: Store<T>, sel: (s: T) => R): R {
  return useSyncExternalStore(store.subscribe, () => sel(store.get()));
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
