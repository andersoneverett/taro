import Image from "next/image";

export type TaroMarkVariant =
  | "primary"
  | "plum"
  | "reversed"
  | "two-color"
  | "root";

const MARK_ASSETS: Record<
  TaroMarkVariant,
  { src: string; width: number; height: number }
> = {
  primary: {
    src: "/brand/taro-mark-primary.svg",
    width: 120,
    height: 140,
  },
  plum: {
    src: "/brand/taro-mark-one-color-plum.svg",
    width: 120,
    height: 140,
  },
  reversed: {
    src: "/brand/taro-mark-one-color-reversed.svg",
    width: 120,
    height: 140,
  },
  "two-color": {
    src: "/brand/taro-mark-two-color.svg",
    width: 120,
    height: 140,
  },
  root: {
    src: "/brand/taro-root-mark.svg",
    width: 120,
    height: 120,
  },
};

export interface TaroMarkProps {
  variant?: TaroMarkVariant;
  height?: number;
  className?: string;
  alt?: string;
  decorative?: boolean;
}

export function TaroMark({
  variant = "primary",
  height = 32,
  className,
  alt = "Taro",
  decorative = false,
}: TaroMarkProps) {
  const asset = MARK_ASSETS[variant];
  const width = Math.round((asset.width / asset.height) * height);

  return (
    <Image
      src={asset.src}
      alt={decorative ? "" : alt}
      aria-hidden={decorative || undefined}
      width={width}
      height={height}
      unoptimized
      className={className}
    />
  );
}
