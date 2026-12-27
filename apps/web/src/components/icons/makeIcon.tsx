// Vector paths derived from Phosphor Icons (MIT License, Copyright (c) 2020 Phosphor Icons).
import type { CSSProperties, JSX } from 'react';

export type IconWeight = 'regular' | 'fill' | 'bold' | 'duotone';

export interface IconProps {
  size?: number | string;
  weight?: IconWeight;
  className?: string;
  style?: CSSProperties;
  'aria-hidden'?: boolean;
}

export type PathEntry =
  | string
  | { d: string; o?: string | number }
  | { tag: string; props: Record<string, string | number> };

export type IconDefs = Partial<Record<IconWeight, PathEntry[]>> & { regular: PathEntry[] };

export function makeIcon(defs: IconDefs) {
  return function Icon({
    size = 16,
    weight = 'regular',
    className,
    style,
    'aria-hidden': ariaHidden = true,
  }: IconProps) {
    const entries = defs[weight] ?? defs.regular;
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 256 256"
        fill="currentColor"
        className={className}
        style={style}
        aria-hidden={ariaHidden}
      >
        {entries.map((entry, idx) => {
          if (typeof entry === 'string') {
            return <path key={idx} d={entry} />;
          }
          if ('d' in entry) {
            return <path key={idx} d={entry.d} opacity={entry.o} />;
          }
          const Tag = entry.tag as keyof JSX.IntrinsicElements;
          return <Tag key={idx} {...(entry.props as Record<string, unknown>)} />;
        })}
      </svg>
    );
  };
}
