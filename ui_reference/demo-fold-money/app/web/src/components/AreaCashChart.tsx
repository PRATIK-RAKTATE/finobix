'use client';

import React, { useId, useState } from 'react';
import { formatINR } from '@/lib/api/mockData';
import type { BalanceSeriesPoint } from '@/lib/api/types';

interface AreaCashChartProps {
  points: BalanceSeriesPoint[];
  height?: number;
  showXAxis?: boolean;
  interactive?: boolean;
}

export function AreaCashChart({
  points,
  height = 178,
  showXAxis = true,
  interactive = true,
}: AreaCashChartProps) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div
        className="w-full flex items-center justify-center text-[14px] text-[#979DB5]"
        style={{ height }}
      >
        Select a bank account to view cumulative balance
      </div>
    );
  }

  const width = 416;
  const padTop = 10;
  const padBottom = showXAxis ? 24 : 2;
  const plotH = height - padTop - padBottom;

  const vals = points.map((p) => p.balance);
  const minVal = Math.min(...vals) * 0.65;
  const maxVal = Math.max(...vals, 1) * 1.08;
  const span = Math.max(maxVal - minVal, 1);

  const coords = points.map((pt, i) => {
    const x = (i / Math.max(points.length - 1, 1)) * width;
    const y = padTop + plotH - ((pt.balance - minVal) / span) * plotH;
    return { x, y, pt };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(2)},${c.y.toFixed(2)}`)
    .join(' ');
  const areaPath = `${linePath} L${width},${padTop + plotH} L0,${padTop + plotH} Z`;

  const ticks = coords.filter((c) => Boolean(c.pt.label));
  const hovered = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <div
      className="relative w-full select-none chart"
      style={{ height }}
      onMouseLeave={() => setHoverIdx(null)}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="w-full h-full overflow-visible"
        onMouseMove={(e) => {
          if (!interactive) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const idx = Math.round(relX * (coords.length - 1));
          setHoverIdx(idx);
        }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#42c251" stopOpacity={0.9} />
            <stop offset="97%" stopColor="#ffffff" stopOpacity={0.1} />
            <stop offset="100%" stopColor="#ffffff" stopOpacity={0} />
          </linearGradient>
        </defs>

        <path d={areaPath} fill={`url(#${gradId})`} stroke="none" />
        <path
          d={linePath}
          fill="none"
          stroke="#42c251"
          strokeWidth={2.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />

        {showXAxis && (
          <line
            x1={0}
            y1={padTop + plotH}
            x2={width}
            y2={padTop + plotH}
            stroke="#979DB5"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}

        {hovered && (
          <>
            <line
              x1={hovered.x}
              y1={padTop}
              x2={hovered.x}
              y2={padTop + plotH}
              stroke="#676B89"
              strokeDasharray="3 3"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <circle
              cx={hovered.x}
              cy={hovered.y}
              r={4.5}
              fill="#42c251"
              stroke="#ffffff"
              strokeWidth={2}
            />
          </>
        )}
      </svg>

      {showXAxis && (
        <div className="relative w-full h-[20px] -mt-[20px] pointer-events-none">
          {ticks.map((t) => (
            <span
              key={t.pt.date}
              className="absolute bottom-0 -translate-x-1/2 text-[10px] leading-[15px] text-[#676B89] tracking-[0.2px] whitespace-nowrap"
              style={{ left: `${(t.x / width) * 100}%` }}
            >
              {t.pt.label}
            </span>
          ))}
        </div>
      )}

      {hovered && (
        <div
          className="pointer-events-none absolute top-1 z-20 rounded-[8px] border border-[#DDDFE9] bg-white px-[10px] py-[6px] shadow-popover text-[13px] leading-[18px]"
          style={{
            left: `${Math.min(78, Math.max(8, (hovered.x / width) * 100))}%`,
            transform: 'translateX(-50%)',
          }}
        >
          <div className="text-[#676B89] text-[11px] font-semibold uppercase">
            {hovered.pt.date}
          </div>
          <div className="font-num font-semibold text-[#20294C]">
            ₹{formatINR(hovered.pt.balance)}
          </div>
        </div>
      )}
    </div>
  );
}
