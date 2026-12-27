// Vector paths derived from Phosphor Icons (MIT License, Copyright (c) 2020 Phosphor Icons).
// Split into core (initial route) and lazy (deferred routes/overlays) so non-critical icon paths
// tree-shake cleanly out of the initial "/" entry chunk.
export type { IconProps, IconWeight } from './icons/makeIcon';
export * from './icons/core';
export * from './icons/lazy';
