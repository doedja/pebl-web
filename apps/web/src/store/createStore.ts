import { useRef, useSyncExternalStore } from 'react';

type PartialUpdater<T> = Partial<T> | ((state: T) => Partial<T> | T);
type SetState<T> = (partial: PartialUpdater<T>, replace?: boolean) => void;
type GetState<T> = () => T;
type Listener = () => void;

export interface StoreHook<T> {
  (): T;
  <U>(selector: (state: T) => U): U;
  getState: GetState<T>;
  setState: SetState<T>;
  subscribe: (listener: Listener) => () => void;
}

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(recB, key) || !Object.is(recA[key], recB[key])) {
      return false;
    }
  }
  return true;
}

export function useStoreShallow<T, U>(store: StoreHook<T>, selector: (state: T) => U): U {
  const prevRef = useRef<{ has: boolean; value: U }>({ has: false, value: undefined as U });
  const getSnapshot = () => {
    const next = selector(store.getState());
    if (prevRef.current.has && shallowEqual(prevRef.current.value, next)) {
      return prevRef.current.value;
    }
    prevRef.current = { has: true, value: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

export function create<T>(initializer: (set: SetState<T>, get: GetState<T>) => T): StoreHook<T> {
  let state: T;
  const listeners = new Set<Listener>();

  const getState: GetState<T> = () => state;

  const setState: SetState<T> = (partial, replace = false) => {
    const nextRaw = typeof partial === 'function' ? (partial as (s: T) => Partial<T> | T)(state) : partial;
    if (Object.is(nextRaw, state)) return;
    if (!replace && typeof nextRaw === 'object' && nextRaw !== null && typeof state === 'object' && state !== null) {
      const nextRec = nextRaw as Record<string, unknown>;
      const curRec = state as Record<string, unknown>;
      let changed = false;
      for (const key of Object.keys(nextRec)) {
        if (!Object.is(curRec[key], nextRec[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      state = Object.assign({}, state, nextRaw);
    } else {
      state = nextRaw as T;
    }
    for (const listener of listeners) listener();
  };

  const subscribe = (listener: Listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  state = initializer(setState, getState);

  function useStore(): T;
  function useStore<U>(selector: (state: T) => U): U;
  function useStore<U>(selector?: (state: T) => U): T | U {
    return useSyncExternalStore(
      subscribe,
      () => (selector ? selector(state) : state),
      () => (selector ? selector(state) : state),
    );
  }

  return Object.assign(useStore, { getState, setState, subscribe }) as StoreHook<T>;
}
