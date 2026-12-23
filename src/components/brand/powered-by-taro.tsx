import Image from "next/image";

export type PoweredByTaroVariant = "horizontal" | "stacked" | "reversed";

const BADGE_ASSETS: Record<
  PoweredByTaroVariant,
  { src: string; width: number; height: number; defaultHeight: number }
> = {
  horizontal: {
    src: "/brand/powered-by-taro-horizontal.svg",
    width: 468,
    height: 104,
    defaultHeight: 28,
  },
  stacked: {
    src: "/brand/powered-by-taro-stacked.svg",
    width: 200,
    height: 260,
    defaultHeight: 64,
  },
  reversed: {
    src: "/brand/powered-by-taro-reversed.svg",
    width: 468,
    height: 104,
    defaultHeight: 28,
  },
};

export interface PoweredByTaroProps {
  variant?: PoweredByTaroVariant;
  height?: number;
  className?: string;
  alt?: string;
}

export function PoweredByTaro({
  variant = "horizontal",
  height,
  className,
  alt = "Powered by Taro",
}: PoweredByTaroProps) {
  const asset = BADGE_ASSETS[variant];
  const resolvedHeight = height ?? asset.defaultHeight;
  const width = Math.round((asset.width / asset.height) * resolvedHeight);

  return (
    <Image
      src={asset.src}
      alt={alt}
      width={width}
      height={resolvedHeight}
      unoptimized
      className={className}
    />
  );
}
