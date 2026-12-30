"use client";

import { useMemo } from "react";
import { encodeQrMatrix, renderQrSvgPath } from "@/lib/qr";

interface QrCodeSvgProps {
  value: string;
  size?: number;
  label: string;
  className?: string;
}

export function QrCodeSvg({
  value,
  size = 176,
  label,
  className,
}: QrCodeSvgProps) {
  const svgData = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value);
      return renderQrSvgPath(matrix, 4);
    } catch {
      return null;
    }
  }, [value]);

  if (!svgData) {
    return null;
  }

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${svgData.viewBoxSize} ${svgData.viewBoxSize}`}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect
        width={svgData.viewBoxSize}
        height={svgData.viewBoxSize}
        fill="#FFFFFF"
      />
      <path d={svgData.pathD} fill="#1B1426" />
    </svg>
  );
}
